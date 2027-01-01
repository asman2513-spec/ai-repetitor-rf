import { speechText } from "./prompt.mjs";
import { createHash } from "node:crypto";
import { prepareForSpeech, stripStress } from "./speech-preprocess.mjs";
import { mockWav } from "./mock.mjs";
import { speechAuth, speechReady, speechProvider } from "./providers.mjs";

const NO_KEY = "Ключ SpeechKit не задан. Можно ответить текстом.";

export { opusDurationMs } from "./opus.mjs";

async function local(env, kind, body, fetchImpl, parse, headers = {}) {
  const stt = kind === "STT";
  const url = new URL(env["LOCAL_"+kind+"_URL"] || "http://127.0.0.1:"+(stt ? 8791 : 8792));
  if (url.protocol !== "http:" || !["127.0.0.1","localhost","[::1]"].includes(url.hostname) || url.username || url.password)
    throw new Error("local URL");
  const response = await fetchImpl(url.href, { method:"POST", body, headers, redirect:"error",
    signal:AbortSignal.timeout(Number(env["LOCAL_"+kind+"_TIMEOUT_MS"] || 8000)) });
  if (!response.ok) throw new Error("status");
  return parse(response);
}

function fallback(kind, error) {
  console.warn("speech_fallback", {kind, target:"yandex", reason:error?.name==="TimeoutError" ? "timeout" :
    error?.name==="TypeError" ? "connection" : "invalid_response"});
}

export async function recognize(env, audio, format, sampleRate, fetchImpl, allowPaid) {
  if (speechProvider(env,"STT")==="mock") return {available:true,text:"Мой ответ — три.",engine:"mock"};
  if (env.STT_PROVIDER==="local") {
    try {
      return await local(env,"STT",audio,fetchImpl,async response=>{
        const {text} = await response.json();
        if (typeof text!=="string") throw new Error();
        return {available:true,text:text.trim(),engine:"local"};
      },{"X-Audio-Format":format,"X-Sample-Rate":String(sampleRate || 16000)});
    } catch (error) {
      if (env.localOnly) return {available:false};
      fallback("STT",error);
    }
  }
  if (!speechReady(env)) return { available: false, message: NO_KEY, text: "" };
  if (allowPaid && !allowPaid()) return {blocked:true};
  const { key, folder } = speechAuth(env);
  const url = new URL("https://stt.api.cloud.yandex.net/speech/v1/stt:recognize");
  url.searchParams.set("folderId", folder);
  url.searchParams.set("lang", "ru-RU");
  url.searchParams.set("format", format);
  if (format === "lpcm") url.searchParams.set("sampleRateHertz", String(sampleRate || 16000));
  let status = null;
  let hasText = false;
  try {
    const response = await fetchImpl(url, {
      method: "POST", redirect: "error",
      headers: { Authorization: `Api-Key ${key}`, "Content-Type": "application/octet-stream" },
      body: audio,
      signal: AbortSignal.timeout(20_000),
    });
    status = response.status;
    if (!response.ok) throw new Error("stt");
    const data = await response.json();
    if (typeof data.result !== "string") throw new Error("stt response");
    const text = data.result.trim();
    hasText = Boolean(text);
    return { available: true, text };
  } catch {
    return { available: true, text: "", error: "Сервис распознавания не ответил корректно. Повторите или напишите ответ." };
  } finally {
    console.info("stt_result", { status, hasText });
  }
}

const profiles = {
  play: { voice: "marina", role: "friendly", speed: 0.96 },
  school: { voice: "marina", role: "friendly", speed: 1.02 },
  adult: { voice: "marina", role: "neutral", speed: 1.07 },
};
const friendly = new Set(["dasha", "marina", "lera", "masha", "zamira_ru", "zhanar_ru", "yulduz_ru"]);
const v1Voices = new Set(["marina", "filipp", "ermil", "jane", "omazh", "zahar", "madi_ru"]);

function readChunks(ndjson) {
  const chunks = [];
  for (const line of ndjson.split("\n")) {
    if (!line.trim()) continue;
    const frame = JSON.parse(line);
    if (frame.error || !frame.result) throw new Error("frame");
    const data = frame.result.audioChunk?.data;
    if (data === undefined || data === "") continue;
    if (typeof data !== "string" || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data)) throw new Error("audio");
    chunks.push(Buffer.from(data, "base64"));
  }
  if (!chunks.length) throw new Error("empty");
  return Buffer.concat(chunks);
}

export function createSynthesizer() {
  const cache = new Map();
  return async function synthesize(env, text, fetchImpl, mode = "school", signal, pinFallback, allowPaid) {
    if (speechProvider(env,"TTS")==="mock") return fetchImpl ?
      {available:true,audio:mockWav(),contentType:"audio/wav",characters:text.length,engine:"mock"} : null;
    if (env.TTS_PROVIDER==="local") {
      if (!fetchImpl) return null;
      const clean = stripStress(prepareForSpeech(speechText(text,true)));
      try {
        return await local(env,"TTS",JSON.stringify({text:clean,voice:env.LOCAL_TTS_VOICE}),fetchImpl,async response=>{
          const audio = Buffer.from(await response.arrayBuffer());
          if (audio.length<=44 || audio.toString("ascii",0,4)!=="RIFF" || audio.toString("ascii",8,12)!=="WAVE") throw new Error();
          return {available:true,audio,contentType:"audio/wav",characters:clean.length,engine:"local"};
        },{"Content-Type":"application/json"});
      } catch (error) {
        signal?.throwIfAborted();
        if (env.localOnly) return {available:false};
        fallback("TTS",error);
      }
    }
    if (!speechReady(env)) return { available: false, message: NO_KEY };
    const { key, folder, voice: override } = speechAuth(env);
    const profile = profiles[mode] ?? profiles.school;
    const voice = override || profile.voice;
    // For other overrides, let the provider select that voice's documented default role.
    const role = !override || voice === profile.voice || (friendly.has(voice) && profile.role === "friendly") ? profile.role : "";
    const speed = profile.speed;
    const spoken = prepareForSpeech(speechText(text, true));
    if (!spoken) return { available: true, error: "Пустая фраза." };
    const hash = text.length <= 80 ? createHash("sha256").update([voice, role, speed, spoken].join("|")).digest("hex") : "";
    if (hash && cache.has(hash)) {
      if (env.TTS_PROVIDER==="local") pinFallback?.();
      const hit = cache.get(hash);
      cache.delete(hash);
      cache.set(hash, hit);
      return { available: true, audio: hit, contentType: "audio/ogg", cached: true };
    }
    // A null transport is a cache-only lookup. No provider slot is needed.
    if (fetchImpl === null) return null;
    if (allowPaid && !allowPaid(spoken.length)) return {blocked:true};
    if (env.TTS_PROVIDER==="local") pinFallback?.();
    const headers = { Authorization: "Api-Key " + key, "x-folder-id": folder };
    let status = 0;
    try {
      const response = await fetchImpl("https://tts.api.cloud.yandex.net/tts/v3/utteranceSynthesis", {
        method: "POST", redirect: "error", headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ text: spoken, hints: [{ voice }, ...(role ? [{ role }] : []), { speed }],
          outputAudioSpec: { containerAudio: { containerAudioType: "OGG_OPUS" } } }),
        signal: AbortSignal.timeout(15_000),
      });
      status = response.status;
      if (!response.ok) { await response.body?.cancel(); throw new Error("status"); }
      const audio = readChunks(await response.text());
      if (hash) {
        cache.set(hash, audio);
        if (cache.size > 300) cache.delete(cache.keys().next().value);
      }
      return { available: true, audio, contentType: "audio/ogg", characters: spoken.length };
    } catch {
      signal?.throwIfAborted();
      console.warn("speechkit", { version: 3, status });
    }
    if (!v1Voices.has(voice)) {
      console.warn("speechkit", { reason: "same_voice_unavailable" });
      return { available: true, error: "Выбранный голос временно недоступен." };
    }
    if (allowPaid && !allowPaid(spoken.length)) return {blocked:true};
    status = 0;
    try {
      const response = await fetchImpl("https://tts.api.cloud.yandex.net/speech/v1/tts:synthesize", {
        method: "POST", redirect: "error", headers: { Authorization: headers.Authorization },
        body: new URLSearchParams({ text: spoken, voice,
          folderId: folder, lang: "ru-RU", format: "oggopus", speed: String(speed) }),
        signal: AbortSignal.timeout(15_000),
      });
      status = response.status;
      if (!response.ok) { await response.body?.cancel(); throw new Error("status"); }
      const audio = Buffer.from(await response.arrayBuffer());
      if (!audio.length) throw new Error("empty");
      return { available: true, audio, contentType: "audio/ogg", characters: spoken.length };
    } catch {
      signal?.throwIfAborted();
      console.warn("speechkit", { version: 1, status });
      return { available: true, error: "SpeechKit не озвучил фразу." };
    }
  };
}

// Standalone callers share a process-local cache. Each app instance owns its own cache.
export const synthesize = createSynthesizer();
