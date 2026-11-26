// Vercel function: Kais's spoken replies via ElevenLabs text-to-speech.
// POST /api/tts  { voice: "aria"|"kabir"|"meera"|"dev"|"nila", text }  →  audio/mpeg
// The API key stays here (Vercel env ELEVENLABS_API_KEY); the app never sees it. Nothing is stored or logged.
// Without a key, or when ElevenLabs refuses (quota, bad key), it answers 503/429 and the app uses the phone voice.
// Voices: ElevenLabs default voices; override any with ELEVENLABS_VOICE_<NAME> (e.g. an Indian voice ID from the Voice Library).
// kabir + dev: "Adam – Engaging, Friendly and Bright" (conversational), picked by the owner
const VOICES = { aria: "9BWtsMINqrJLrRacOk9x", kabir: "s3TPKV1kjDlVtZbl4Ksh", meera: "EXAVITQu4vr4xnZDxvL4", dev: "s3TPKV1kjDlVtZbl4Ksh", nila: "FGY2WhTYpPnrIDTdsKH5" };
// only the KEBS app may spend the credits (its live site, its preview deployments, local preview)
const ORIGIN_OK = /^https:\/\/kebs-mobile-app(-[a-z0-9-]+)?\.vercel\.app$|^http:\/\/(localhost|127\.0\.0\.1):\d+$/;
const MAX_CHARS = 600;

const send = (res, code, obj) => { res.statusCode = code; res.setHeader("Content-Type", "application/json"); res.setHeader("Cache-Control", "no-store"); res.end(JSON.stringify(obj)); };

module.exports = async (req, res) => {
  if (req.method !== "POST") return send(res, 405, { err: true, msg: "POST only" });
  const origin = req.headers.origin || "";
  if (!ORIGIN_OK.test(origin)) return send(res, 403, { err: true, msg: "Not allowed" });
  const key = process.env.ELEVENLABS_API_KEY;
  if (!key) return send(res, 503, { err: true, msg: "tts-off" });

  let body = req.body;
  if (!body || typeof body === "string") { try { body = JSON.parse(body || (await new Promise((ok) => { let d = ""; req.on("data", (c) => (d += c)); req.on("end", () => ok(d)); }))); } catch { body = {}; } }
  const name = String(body.voice || "").toLowerCase(), text = String(body.text || "").trim();
  const voiceId = process.env[`ELEVENLABS_VOICE_${name.toUpperCase()}`] || VOICES[name];
  if (!voiceId || !text || text.length > MAX_CHARS) return send(res, 400, { err: true, msg: "Bad request" });

  try {
    const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_64`, {
      method: "POST",
      headers: { "xi-api-key": key, "Content-Type": "application/json", Accept: "audio/mpeg" },
      body: JSON.stringify({ text, model_id: process.env.ELEVENLABS_MODEL || "eleven_flash_v2_5" }), // flash: fastest, fewest credits
    });
    if (!r.ok) {
      // pass on ElevenLabs' short reason code (e.g. quota_exceeded) so a refusal can be diagnosed; never its message or the key
      let reason = ""; try { reason = String((await r.json())?.detail?.status || "").replace(/[^a-z0-9_]/gi, "").slice(0, 40); } catch {}
      return send(res, r.status === 401 ? 503 : r.status === 429 || r.status === 402 ? 429 : 502, { err: true, msg: "tts-unavailable", status: r.status, reason });
    }
    res.statusCode = 200;
    res.setHeader("Content-Type", "audio/mpeg");
    res.setHeader("Cache-Control", "private, no-store");
    res.end(Buffer.from(await r.arrayBuffer()));
  } catch { send(res, 502, { err: true, msg: "tts-unreachable" }); }
};
