// Kais voice, advanced: a first-run intro, a "Choose a voice" carousel with cloud orbs and spoken previews,
// and an immersive dark voice screen (cloud orb · Listening… · pill waveform · pause / end).
// Reuses the engine in views-kais.js (vmListen, vmSet, vmMeter, vmStop, VOICE).

const VOICES = [
  { id: "aria", name: "Aria", desc: "Warm and clear", c: ["#ffeee6", "#ff8a5c", "#e8431e"], pitch: 1.05, rate: 1.0, male: false, idx: 0 },
  { id: "kabir", name: "Kabir", desc: "Calm and steady", c: ["#e6fbf7", "#3cc6b4", "#0b7a72"], pitch: 0.88, rate: 0.95, male: true, idx: 0 },
  { id: "meera", name: "Meera", desc: "Bright and upbeat", c: ["#fff7de", "#ffbd3a", "#ee7400"], pitch: 1.18, rate: 1.06, male: false, idx: 1 },
  { id: "dev", name: "Dev", desc: "Crisp and confident", c: ["#eceeff", "#7d88ff", "#3a3fc4"], pitch: 0.96, rate: 1.04, male: true, idx: 1 },
  { id: "nila", name: "Nila", desc: "Soft and relaxed", c: ["#eef7ff", "#7fc2ff", "#1f6fe0"], pitch: 1.0, rate: 0.92, male: false, idx: 2 },
];
(S.kais ||= { chats: [], active: null });
S.kais.voice ||= "aria";
const curVoice = () => VOICES.find((v) => v.id === S.kais.voice) || VOICES[0];
const orbVars = (v) => `--c1:${v.c[0]};--c2:${v.c[1]};--c3:${v.c[2]}`;

// pick a distinct system voice per Kais voice (falls back to any English voice)
function sysVoice(v) {
  if (!("speechSynthesis" in window)) return null;
  const all = speechSynthesis.getVoices().filter((x) => /^en/i.test(x.lang));
  if (!all.length) return null;
  const pref = all.filter((x) => (v.male ? /male|david|mark|ravi|guy|daniel|george|james/i.test(x.name) && !/female/i.test(x.name) : /female|zira|samantha|heera|aria|jenny|susan|hazel|google/i.test(x.name)));
  const pool = pref.length ? pref : all;
  return pool[v.idx % pool.length];
}
function sayAs(v, text, done) {
  if (!("speechSynthesis" in window)) { done?.(); return; }
  const go = () => {
    const u = new SpeechSynthesisUtterance(text.replace(/\*\*/g, "").replace(/^- /gm, "").replace(/\n+/g, ". "));
    u.lang = "en-IN"; u.pitch = v.pitch; u.rate = v.rate;
    const sv = sysVoice(v); if (sv) u.voice = sv;
    let fin = false; const end = () => { if (!fin) { fin = true; clearInterval(keep); done?.(); } };
    u.onend = end; u.onerror = end;
    // Chrome stops long utterances after ~15s unless nudged; also guard against a missed onend
    const keep = setInterval(() => { if (!speechSynthesis.speaking) end(); else { speechSynthesis.pause(); speechSynthesis.resume(); } }, 10000);
    speechSynthesis.speak(u);
  };
  // speaking straight after cancel() is silently dropped in Chrome, so give it a beat
  if (speechSynthesis.speaking || speechSynthesis.pending) { speechSynthesis.cancel(); setTimeout(go, 120); } else go();
}
// iOS only allows speech that starts from a tap: prime it with a silent utterance while the user's tap is still active
function unlockSpeech() {
  try { if (!("speechSynthesis" in window) || unlockSpeech.done) return; const u = new SpeechSynthesisUtterance(" "); u.volume = 0; speechSynthesis.speak(u); unlockSpeech.done = true; } catch {}
}
const TOUCH = matchMedia("(pointer: coarse)").matches;

// ── listening, rebuilt: one microphone user at a time, clear errors, gentle retries ──
vmListen = function () {
  if (!VOICE.on || VOICE.muted) return;
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { vmSet("error", isStandaloneIOS() ? "Voice needs Safari on iPhone: open KEBS in Safari (not from the Home Screen) to talk to Kais." : "Voice mode needs speech recognition. Try Chrome, Edge or Safari."); return; }
  if (VOICE.rec) return;
  const r = new SR(); VOICE.rec = r; r.lang = "en-IN"; r.interimResults = true; r.continuous = false; r.maxAlternatives = 1;
  let finalText = "", heard = false;
  vmSet("listening", VOICE.captions ? `<span class="faint">Say something like “What’s my leave balance?”</span>` : "");
  r.onaudiostart = () => { if (!VOICE.stream) fakeLevel(true); };
  r.onspeechstart = () => { heard = true; };
  r.onresult = (e) => { finalText = [...e.results].map((x) => x[0].transcript).join(""); if (VOICE.captions) vmSet("listening", `<b>${esc(finalText)}</b>`); };
  r.onerror = (e) => {
    VOICE.lastErr = e.error;
    const msg = { "not-allowed": "Microphone access is blocked. Allow the microphone for this site, then tap the orb.", "service-not-allowed": "Microphone access is blocked. Allow the microphone for this site, then tap the orb.",
      "audio-capture": "No microphone found, or another app is using it.", network: "Voice needs an internet connection. Check your network and tap the orb." }[e.error];
    if (msg) { VOICE.fatal = true; vmSet("error", msg); }
  };
  r.onend = () => {
    VOICE.rec = null; fakeLevel(false);
    if (!VOICE.on || VOICE.muted) return;
    if (VOICE.fatal) { VOICE.fatal = false; return; }
    const q = finalText.trim();
    if (!q) {
      VOICE.empty = (VOICE.empty || 0) + 1;
      if (VOICE.empty >= 3) { VOICE.empty = 0; vmSet("idle", `<span class="faint">I didn’t catch that. Tap the orb and ask again.</span>`); return; }
      setTimeout(vmListen, 350); return;
    }
    VOICE.empty = 0;
    vmSet("thinking", VOICE.captions ? `<b>${esc(q)}</b>` : "");
    const c = kaisChat(), agent = c ? c.agent : KAIS.agent;
    const ans = (agent && agentAnswer(agent, q)) || kaisAnswer(q);
    try { kaisSend(q); } catch {} // the exchange also lands in the chat thread
    setTimeout(() => {
      if (!VOICE.on) return;
      const say = voiceText(ans);
      vmSet("speaking", VOICE.captions ? md(say) : "");
      fakeLevel(true, true);
      vmSpeak(say, () => { fakeLevel(false); if (VOICE.on && !VOICE.paused) setTimeout(vmListen, 400); });
    }, 650);
  };
  try { r.start(); } catch { VOICE.rec = null; setTimeout(vmListen, 500); }
};
// spoken answers include what the chat shows in a card (numbers would otherwise be silent)
function voiceText(ans) {
  const c = ans.card; let extra = "";
  if (c?.type === "balances") extra = leaveBalances().filter((b) => b.total).map((b) => `${b.name} ${b.available}`).join(", ") + ".";
  else if (c?.type === "donut" && c.items) extra = c.items.map((i) => `${i.l || i.label || i.name} ${i.v ?? i.value ?? ""}`).join(", ") + (c.total ? `. Total ${c.total}.` : ".");
  else if (c?.type === "holidays" && c.list?.length > 1) extra = "After that: " + c.list.slice(1, 3).map((h) => `${h.name} on ${D.nice(h.date)}`).join(", ") + ".";
  return extra ? `${ans.text} ${extra}` : ans.text;
}
const isStandaloneIOS = () => /iP(hone|ad|od)/.test(navigator.userAgent) && (navigator.standalone || matchMedia("(display-mode: standalone)").matches);
// a soft, synthetic level for the orb and pills when we don't hold a mic meter (phones: the recogniser needs the mic to itself)
let FAKE = 0;
function fakeLevel(on, speaking = false) {
  cancelAnimationFrame(FAKE); FAKE = 0;
  const el = $(".vmode"); if (!el) return;
  if (!on) { if (!VOICE.stream) el.style.setProperty("--lvl", "0"); return; }
  const t0 = performance.now();
  const tick = (t) => { if (!VOICE.on) return; const k = (t - t0) / 1000; el.style.setProperty("--lvl", (Math.abs(Math.sin(k * (speaking ? 7 : 3.2))) * (speaking ? 0.7 : 0.35) + Math.random() * 0.12).toFixed(3)); FAKE = requestAnimationFrame(tick); };
  FAKE = requestAnimationFrame(tick);
}
// desktop keeps the real mic meter; phones skip it so speech recognition can use the microphone
const _vmMeter = vmMeter;
vmMeter = function () { if (!TOUCH) return _vmMeter(); };
// Kais speaks with the chosen voice everywhere voice mode talks
vmSpeak = function (text, done) { VOICE.lastSay = text; sayAs(curVoice(), text, done); };

// ── 1. Intro (first use) ──
function voiceIntro(next) {
  const row = (ic, t, s) => `<li><span class="vo-ic">${I(ic)}</span><span><b>${t}</b><small>${s}</small></span></li>`;
  const s = openSheet({
    cls: "full vo-sheet",
    raw: `<div class="vo-page vo-intro">
      <h1>Say hello to<br>Kais voice</h1>
      <ul>
        ${row("msg", "Natural conversations", "Talk the way you speak. Interrupt any time and Kais keeps up.")}
        ${row("wave", "Five voices", "Pick the voice that suits you, and change it whenever you like.")}
        ${row("user", "Knows your work", "Answers with your leave, hours, pay and approvals.")}
        ${row("lock", "You’re in control", "Nothing is recorded. Captions stay on this device.")}
      </ul>
      <p class="vo-foot">Kais can make mistakes, so check important details.</p>
      <button class="vo-pill" data-s="go">Continue</button>
    </div>`,
    onMount(el) { onS(el, { go() { closeSheet(s); voiceChooser(next, true); } }); },
  });
}

// ── 2. Choose a voice ──
function voiceChooser(next, first = false) {
  let i = Math.max(0, VOICES.findIndex((v) => v.id === S.kais.voice));
  const s = openSheet({
    cls: "full vo-sheet",
    raw: `<div class="vo-page vo-choose">
      <div class="vo-head">${first ? "" : `<button class="vo-ib" data-s="cancel" aria-label="Close">${I("x")}</button>`}<h2>Choose a voice</h2></div>
      <div class="vo-carousel" data-car>
        <button class="vo-arrow l" data-s="prev" aria-label="Previous voice">${I("chevL")}</button>
        <button class="vo-orb lg" data-s="play" aria-label="Play a preview"><span class="vo-play">${I("play")}</span></button>
        <button class="vo-arrow r" data-s="next" aria-label="Next voice">${I("chevR")}</button>
      </div>
      <div class="vo-name"><b data-n></b><small data-d></small></div>
      <div class="vo-dots" data-dots>${VOICES.map((v, k) => `<button data-s="dot" data-i="${k}" aria-label="${v.name}"></button>`).join("")}</div>
      <p class="vo-foot">Tap the orb to hear a preview.</p>
      <button class="vo-pill" data-s="done">${first ? "Get started" : "Done"}</button>
    </div>`,
    onClose() { if ("speechSynthesis" in window) speechSynthesis.cancel(); },
    onMount(el) {
      const draw = (dir = 0) => {
        const v = VOICES[i], orb = el.querySelector(".vo-orb");
        el.querySelector(".vo-choose").setAttribute("style", orbVars(v));
        el.querySelector("[data-n]").textContent = v.name; el.querySelector("[data-d]").textContent = v.desc;
        el.querySelectorAll("[data-dots] button").forEach((b, k) => b.classList.toggle("on", k === i));
        if (dir) { orb.classList.remove("in-l", "in-r"); void orb.offsetWidth; orb.classList.add(dir > 0 ? "in-r" : "in-l"); }
      };
      const go = (d) => { i = (i + d + VOICES.length) % VOICES.length; if ("speechSynthesis" in window) speechSynthesis.cancel(); draw(d); };
      onS(el, {
        prev() { go(-1); }, next() { go(1); },
        dot(b) { const k = Number(b.dataset.i); go(k - i); },
        play() { const orb = el.querySelector(".vo-orb"); orb.classList.add("talk"); sayAs(VOICES[i], `Hi, I’m ${VOICES[i].name}. Ask me about your leave, hours or approvals.`, () => orb.classList.remove("talk")); },
        cancel() { closeSheet(s); },
        done() { S.kais.voice = VOICES[i].id; S.kais.voiceIntro = true; save(); closeSheet(s); next?.(); },
      });
      // swipe between voices
      const car = el.querySelector("[data-car]"); let x0 = null;
      car.addEventListener("pointerdown", (e) => { x0 = e.clientX; });
      car.addEventListener("pointerup", (e) => { if (x0 === null) return; const dx = e.clientX - x0; x0 = null; if (Math.abs(dx) > 40) go(dx < 0 ? 1 : -1); });
      draw();
    },
  });
}

// ── 3. Voice screen ──
const VO_CAM = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8.5A2.5 2.5 0 0 1 5.5 6h1.6l1.3-1.8h7.2L16.9 6h1.6A2.5 2.5 0 0 1 21 8.5v8A2.5 2.5 0 0 1 18.5 19h-13A2.5 2.5 0 0 1 3 16.5z"/><circle cx="12" cy="12.4" r="3.6"/></svg>`;
function openVoice() {
  const c = kaisChat(), agent = KAIS_AGENTS.find((a) => a.id === (c ? c.agent : KAIS.agent)), v = curVoice();
  VOICE.on = true; VOICE.muted = false; VOICE.paused = false; VOICE.lastSay = "";
  const s = openSheet({
    cls: "full vo-sheet",
    raw: `<div class="vmode vo vo3" data-state="idle" style="${orbVars(v)}">
      <div class="vo3-top">
        <button class="vo3-ib" data-s="end" aria-label="Back">${I("chevL")}</button>
        <span class="vo3-who">${agent ? esc(agent.name) : "Kais"}</span>
        <button class="vo3-ib" data-s="cc" aria-label="Captions" aria-pressed="true">${I("msg")}</button>
        <button class="vo3-ib" data-s="more" aria-label="More">${I("dots")}</button>
      </div>
      <div class="vo3-body">
        <div class="vm-state vo3-st" data-vm-state>Starting…</div>
        <div class="vm-cap kmd vo3-cap" data-vm-cap aria-live="polite"></div>
        <div class="vo3-acts" data-vo-acts hidden>
          <button class="vo3-ib" data-s="up" aria-label="Good answer">${I("thumb")}</button>
          <button class="vo3-ib vo3-down" data-s="down" aria-label="Bad answer">${I("thumb")}</button>
          <button class="vo3-ib" data-s="share" aria-label="Share">${I("send")}</button>
          <button class="vo3-ib" data-s="copy" aria-label="Copy">${I("copy")}</button>
        </div>
        <p class="vo3-note" data-vo-note hidden>Kais can make mistakes. Check important details.</p>
      </div>
      <div class="vo3-bar">
        <button class="vo3-b" data-s="add" aria-label="Add a receipt from your files">${I("plus")}</button>
        <button class="vo3-b" data-s="cam" aria-label="Snap a receipt">${VO_CAM}</button>
        <button class="vo3-glow" data-s="orb" aria-label="Talk to Kais"><i></i><i></i></button>
        <button class="vo3-b" data-s="mute" aria-label="Mute microphone" aria-pressed="false">${I("mic")}</button>
        <button class="vo3-b vo3-end" data-s="end" aria-label="End voice">${I("x")}</button>
      </div>
    </div>`,
    onClose() { vmStop(); },
    onMount(el) {
      const root = el.querySelector(".vmode");
      // a receipt from the camera or files goes straight into the claim review (Kais reads it there)
      const receipt = (capture) => pickReceipts({ multiple: !capture, capture, onFiles: (files) => { if (!files.length) return; closeSheet(s); startReview(files.length > 1 ? "multi" : "single", files); } });
      onS(el, {
        end() { closeSheet(s); },
        cc(b) { VOICE.captions = !VOICE.captions; b.setAttribute("aria-pressed", VOICE.captions); b.classList.toggle("off", !VOICE.captions); el.querySelector("[data-vm-cap]").innerHTML = VOICE.captions && VOICE.lastSay ? md(VOICE.lastSay) : ""; },
        more() { pickOption({ title: "Voice", options: [{ v: "voice", label: "Choose Kais’s voice", sub: curVoice().name, icon: "sliders" }, { v: "chat", label: "Continue in chat", sub: "Every reply is saved there", icon: "msg" }],
          onPick(x) { if (x === "voice") voiceChooser(() => root.setAttribute("style", orbVars(curVoice()))); else { closeSheet(s); go("#/kais"); } } }); },
        mute(b) {
          VOICE.muted = !VOICE.muted; b.setAttribute("aria-pressed", VOICE.muted); b.classList.toggle("off", VOICE.muted);
          if (VOICE.muted) { try { VOICE.rec?.abort(); } catch {} if ("speechSynthesis" in window) speechSynthesis.cancel(); vmSet("muted"); } else vmListen();
        },
        orb() { unlockSpeech(); if (VOICE.muted) return el.querySelector(".vo3-bar [data-s=mute]").click(); if (VOICE.state === "speaking") { speechSynthesis.cancel(); vmListen(); } else if (!VOICE.rec) { VOICE.empty = 0; vmListen(); } },
        add() { receipt(false); },
        cam() { receipt(true); },
        up(b) { b.classList.add("on"); el.querySelector(".vo3-down").classList.remove("on"); toast("Thanks for the feedback"); },
        down(b) { b.classList.add("on"); el.querySelector("[data-s=up]").classList.remove("on"); toast("Thanks — we’ll use this to improve Kais", "info"); },
        copy() { try { navigator.clipboard.writeText(VOICE.lastSay); toast("Copied"); } catch { toast("Couldn’t copy", "bad"); } },
        share() { const text = VOICE.lastSay; if (navigator.share) navigator.share({ text }).catch(() => {}); else { try { navigator.clipboard.writeText(text); toast("Copied to share"); } catch {} } },
      });
      unlockSpeech(); VOICE.empty = 0; VOICE.fatal = false; vmMeter(); setTimeout(vmListen, 400);
    },
  });
}
// the feedback row and note show once Kais has answered; listening keeps the last answer visible until you speak
{ const base = vmSet;
  vmSet = function (state, text) {
    const el = $(".vo3");
    if (el && state === "listening" && VOICE.lastSay && text !== undefined && /class="faint"/.test(text)) text = VOICE.captions ? md(VOICE.lastSay) : "";
    base(state, text);
    if (!el) return;
    const show = !!VOICE.lastSay && !["thinking", "listening", "error"].includes(state);
    el.querySelector("[data-vo-acts]").hidden = !show; el.querySelector("[data-vo-note]").hidden = !show;
  };
}
act("kaisVoice", () => (S.kais.voiceIntro ? openVoice() : voiceIntro(openVoice)));
act("voicePick", () => voiceChooser());

// ── natural voice: ElevenLabs through /api/tts (key on the server), the phone voice as the fallback ──
// Replies already spoken are reused for the session, so repeats don't spend credits. If the server has no key,
// or ElevenLabs is out of credits, Kais switches to the phone voice for the rest of the session.
const TTS = { off: false, cache: new Map(), audio: null, seq: 0 };
function voAudioStop() { TTS.seq++; if (TTS.audio) { TTS.audio.onended = TTS.audio.onerror = null; try { TTS.audio.pause(); } catch {} } }
// everything that stops Kais talking calls speechSynthesis.cancel(): make it stop the natural voice too
if ("speechSynthesis" in window) { const cancel = speechSynthesis.cancel.bind(speechSynthesis); speechSynthesis.cancel = () => { voAudioStop(); cancel(); }; }
const sayPhone = sayAs;
sayAs = async function (v, text, done) {
  const plain = String(text || "").replace(/\*\*/g, "").replace(/^- /gm, "").replace(/\n+/g, ". ").trim().slice(0, 600);
  if (TTS.off || !plain) return sayPhone(v, text, done);
  if ("speechSynthesis" in window) speechSynthesis.cancel(); // stops anything still playing
  const my = ++TTS.seq, key = v.id + "|" + plain;
  const fallback = () => { if (my === TTS.seq) sayPhone(v, text, done); };
  try {
    let url = TTS.cache.get(key);
    if (!url) {
      const r = await fetch("/api/tts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ voice: v.id, text: plain }) });
      if (!r.ok) { if ([403, 404, 429, 503].includes(r.status)) TTS.off = true; return fallback(); }
      url = URL.createObjectURL(await r.blob()); TTS.cache.set(key, url);
    }
    if (my !== TTS.seq) return; // interrupted while the audio was on its way
    const a = (TTS.audio ||= new Audio());
    a.src = url; a.onended = () => { if (my === TTS.seq) done?.(); }; a.onerror = fallback;
    await a.play();
  } catch { fallback(); }
};
