// KEBS request-provenance signer (ticket 3858, "browser" mode) — vanilla-JS port of KEBS's own
// Angular ProvenanceService, so the mobile app can satisfy the x-kebs-proof guard on the two
// timesheet write routes (saveAssocTSData / submitAssocTSData) when the server is at `enforce`.
//
// This is the SUPPORTED client protocol, not a bypass: we generate a per-session ECDSA P-256 key
// (private half non-extractable), register its public JWK against the user's token, and sign each
// protected request. No shared secret, no server change. When the server is `off`/`monitor`, or
// anything fails, we return null and the request goes out unsigned — exactly today's behaviour.
//
// kebs-live.js configures us with a transport (its own proxied, authenticated POST) and asks us to
// sign the two protected routes inside klFetch. Everything here uses only WebCrypto, IndexedDB and
// the injected transport, so it runs in the browser and the Android WebView unchanged.
(() => {
  "use strict";

  const DB_NAME = "kebs-provenance", DB_VERSION = 1, STORE = "session-keys";
  const STATUS_TTL_MS = 5 * 60 * 1000;      // trust a status answer this long
  const STATUS_RETRY_MS = 30 * 1000;        // after a failed status call, treat as "off" this long
  const PROOF_TIMEOUT_MS = 10000;           // never hang a save on proof production
  const MAX_STORED_KEYS = 4;
  // Server-side route spellings used for `htu` (what KEBS's normalizeRoutePath sees after the proxy
  // forwards /kx/<host>/timesheetv2/... → https://<host>/api/timesheetv2/...).
  const DEFAULT_ROUTES = [
    "/api/timesheetv2/Submission/saveAssocTSData",
    "/api/timesheetv2/Submission/submitAssocTSData",
  ];
  const STATUS_API = "timesheetv2/Provenance/status";    // proxy-relative (klFetch strips /api/)
  const REGISTER_API = "timesheetv2/Provenance/registerKey";

  const hasCrypto = () =>
    typeof window !== "undefined" && !!(window.crypto && window.crypto.subtle) && typeof window.indexedDB !== "undefined";

  // ── small encoders ──
  const utf8 = (s) => new TextEncoder().encode(s);
  function b64url(bytes) {
    let bin = ""; for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  const b64urlText = (s) => b64url(utf8(s));
  async function sha256b64url(s) { return b64url(new Uint8Array(await window.crypto.subtle.digest("SHA-256", utf8(s)))); }
  function randomId() { const b = new Uint8Array(18); window.crypto.getRandomValues(b); return b64url(b); }
  const delay = (ms) => new Promise((r) => setTimeout(r, ms));

  // ── IndexedDB (one key record per tokenHash) ──
  function openDb() {
    return new Promise((resolve, reject) => {
      const rq = window.indexedDB.open(DB_NAME, DB_VERSION);
      rq.onblocked = () => reject(new Error("provenance_idb_blocked"));
      rq.onupgradeneeded = () => { const db = rq.result; if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "tokenHash" }); };
      rq.onsuccess = () => resolve(rq.result);
      rq.onerror = () => reject(rq.error);
    });
  }
  async function idbGet(tokenHash) {
    const db = await openDb();
    try { return await new Promise((res, rej) => { const r = db.transaction(STORE, "readonly").objectStore(STORE).get(tokenHash); r.onsuccess = () => res(r.result || null); r.onerror = () => rej(r.error); }); }
    finally { db.close(); }
  }
  async function idbPut(rec) {
    const db = await openDb();
    try {
      await new Promise((res, rej) => {
        const tx = db.transaction(STORE, "readwrite"), st = tx.objectStore(STORE);
        st.put(rec);
        const all = st.getAll();
        all.onsuccess = () => {
          const extra = ((all.result) || []).filter((e) => e.tokenHash !== rec.tokenHash).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
          extra.slice(MAX_STORED_KEYS - 1).forEach((e) => st.delete(e.tokenHash));
        };
        tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error);
      });
    } finally { db.close(); }
  }

  // ── state ──
  let transport = null;            // async (apiPath, bodyObj, token) => { status, j }
  let unsupported = !hasCrypto();
  let status = null;               // { enabled, routes, fetchedAt, ttlMs }
  let statusInFlight = null;
  const sessions = new Map();      // tokenHash -> Promise<record|null>
  let serverOffsetMs = 0;

  function configure(opts) { transport = opts && opts.transport; unsupported = !hasCrypto(); }

  // ── status (does the server want signing, and for which routes) ──
  async function fetchStatus(token) {
    const fetchedAt = Date.now();
    try {
      const r = await Promise.race([transport(STATUS_API, {}, token), delay(4000).then(() => null)]);
      const data = r && r.status === 200 && r.j && r.j.data;
      if (data && typeof data.enabled === "boolean") {
        const routes = Array.isArray(data.routes) && data.routes.length ? data.routes : DEFAULT_ROUTES;
        return { enabled: data.enabled, routes: routes.map((x) => String(x).toLowerCase().replace(/\/+$/, "")), fetchedAt, ttlMs: STATUS_TTL_MS };
      }
    } catch (e) { /* treated as off below */ }
    return { enabled: false, routes: [], fetchedAt, ttlMs: STATUS_RETRY_MS };
  }
  function refreshStatus(token) {
    if (statusInFlight) return statusInFlight;
    statusInFlight = fetchStatus(token).then((s) => { status = s; statusInFlight = null; return s; });
    return statusInFlight;
  }
  async function wantsSigning(apiPath, token) {
    const key = ("/api/" + apiPath).toLowerCase().replace(/\/+$/, "");
    let s = status, fresh = s && Date.now() - s.fetchedAt < s.ttlMs;
    if (!s || (!fresh && !s.enabled)) s = await refreshStatus(token);
    else if (!fresh) refreshStatus(token); // stale-enabled: use now, refresh in background
    return s.enabled && s.routes.indexOf(key) !== -1;
  }

  // ── key lifecycle ──
  async function generate(tokenHash) {
    const kp = await window.crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    const pj = await window.crypto.subtle.exportKey("jwk", kp.publicKey);
    return { tokenHash, kid: null, keyPair: kp, publicJwk: { kty: pj.kty, crv: pj.crv, x: pj.x, y: pj.y }, registered: false, createdAt: Date.now(), serverOffsetMs: 0 };
  }
  async function register(publicJwk, token) {
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const r = await transport(REGISTER_API, { jwk: publicJwk }, token);
        const data = r && r.j && r.j.data ? r.j.data : null;
        if (data && typeof data.serverTimeMs === "number") serverOffsetMs = data.serverTimeMs - Date.now();
        if (r && r.status === 200 && data && data.kid) return { kid: data.kid };
        if (r && (r.status === 409 || (r.status >= 400 && r.status < 500))) return { kid: null }; // token already owns a key, or rejected
      } catch (e) { /* retry */ }
      await delay(400 * Math.pow(2, attempt));
    }
    return { kid: null };
  }
  function session(tokenHash, token) {
    const existing = sessions.get(tokenHash);
    if (existing) return existing;
    const pending = (async () => {
      const stored = await idbGet(tokenHash).catch(() => null);
      if (stored && stored.registered && stored.kid) { serverOffsetMs = stored.serverOffsetMs || 0; return stored; }
      const rec = stored || (await generate(tokenHash));
      await idbPut(rec).catch(() => {});                   // persist before registering (see KEBS notes)
      const out = await register(rec.publicJwk, token);
      if (!out.kid) return null;
      rec.kid = out.kid; rec.registered = true; rec.serverOffsetMs = serverOffsetMs;
      await idbPut(rec).catch(() => {});
      return rec;
    })().then((rec) => { if (!rec) sessions.delete(tokenHash); return rec; }, () => { sessions.delete(tokenHash); return null; });
    if (sessions.size >= MAX_STORED_KEYS) { const oldest = sessions.keys().next().value; if (oldest !== undefined) sessions.delete(oldest); }
    sessions.set(tokenHash, pending);
    return pending;
  }

  // ── build the x-kebs-proof JWS for one request ──
  async function signRequest(method, apiPath, bodyStr, token) {
    const tokenHash = await sha256b64url(token);
    const rec = await session(tokenHash, token);
    if (!rec || !rec.kid) return null;
    serverOffsetMs = rec.serverOffsetMs || serverOffsetMs;
    const header = { v: 1, m: "browser", alg: "ES256", kid: rec.kid };
    const payload = {
      htm: String(method || "POST").toUpperCase(),
      htu: "/api/" + apiPath,
      bh: bodyStr ? await sha256b64url(bodyStr) : "",
      ath: tokenHash,
      iat: Date.now() + serverOffsetMs,
      jti: randomId(),
    };
    const signingInput = `${b64urlText(JSON.stringify(header))}.${b64urlText(JSON.stringify(payload))}`;
    const sig = await window.crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, rec.keyPair.privateKey, utf8(signingInput));
    return `${signingInput}.${b64url(new Uint8Array(sig))}`;
  }

  // Public: returns the proof string to put in `x-kebs-proof`, or null to send unsigned.
  // kebs-live.js calls this only for the two protected routes.
  async function proofFor(method, apiPath, bodyStr, token) {
    if (unsupported || !token || !transport) return null;
    try {
      if (!(await wantsSigning(apiPath, token))) return null;
      return await Promise.race([signRequest(method, apiPath, bodyStr, token), delay(PROOF_TIMEOUT_MS).then(() => null)]);
    } catch (e) { return null; }
  }

  function reset() { sessions.clear(); status = null; statusInFlight = null; serverOffsetMs = 0; }

  window.KebsProv = { configure, proofFor, reset, DEFAULT_ROUTES, supported: () => !unsupported };
})();
