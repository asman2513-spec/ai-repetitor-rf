import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { mockReply } from "./mock.mjs";
import { demoMessage, providerLabel } from "./prompt.mjs";

export const VERSION = JSON.parse(readFileSync(new URL("./package.json", import.meta.url))).version;
export const DEFAULT_OPENAI_BASE_URL = "https://api.deepseek.com";
const value = x => String(x ?? "").trim();
function selection(env,key,choices,fallback) {
  const name = env[key] ?? fallback;
  if (!choices.includes(name) || (name==="mock" && env.NODE_ENV==="production"))
    throw new Error("Проверьте "+key+". Mock запрещён в production.");
  return name;
}

export function speechProvider(env,kind) {
  return selection(env,kind+"_PROVIDER",["mock","local","yandex"],"yandex");
}

export function providerName(env) {
  if (env.LLM_PROVIDER !== undefined) return selection(env,"LLM_PROVIDER",["mock","deepseek"]);
  const name = value(env.MODEL_PROVIDER ?? "deepseek").toLowerCase();
  if (!["deepseek", "gigachat", "yandexgpt"].includes(name)) throw new Error("Проверьте MODEL_PROVIDER.");
  return name;
}

export function openAiConfig(env) {
  const baseUrl = value(env.DEEPSEEK_BASE_URL).replace(/\/$/, "") || DEFAULT_OPENAI_BASE_URL;
  if (![DEFAULT_OPENAI_BASE_URL, DEFAULT_OPENAI_BASE_URL + "/v1"].includes(baseUrl) || value(env.DEEPSEEK_BASE_URL) === "/")
    throw new Error("Допустим только официальный HTTPS API DeepSeek.");
  const key = value(env.DEEPSEEK_API_KEY);
  const model = value(env.DEEPSEEK_MODEL);
  const visionModel = value(env.VISION_MODEL);
  const homeworkModel = value(env.DEEPSEEK_HOMEWORK_MODEL) || model;
  if ([model, visionModel, homeworkModel].some(id => id && !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(id)))
    throw new Error("Недопустимый идентификатор модели DeepSeek.");
  if (key && !model) throw new Error("Укажите DEEPSEEK_MODEL.");
  return { key, baseUrl, model, visionModel, homeworkModel };
}

export function modelReady(env) {
  switch (providerName(env)) {
    case "mock": return true;
    case "deepseek": return !!openAiConfig(env).key;
    case "gigachat": return !!value(env.GIGACHAT_AUTH_KEY) && !!value(env.GIGACHAT_MODEL ?? "GigaChat");
    default: return !!(value(env.YANDEX_API_KEY) && value(env.YANDEX_FOLDER_ID) && value(env.YANDEX_GPT_MODEL ?? "yandexgpt-lite"));
  }
}

export function speechAuth(env) {
  return {
    key: value(env.YANDEX_SPEECH_API_KEY) || value(env.YANDEX_API_KEY),
    folder: value(env.YANDEX_SPEECH_FOLDER_ID) || value(env.YANDEX_FOLDER_ID),
    voice: value(env.YANDEX_VOICE) || value(env.YANDEX_TTS_VOICE),
  };
}
export function speechReady(env) {
  const { key, folder } = speechAuth(env);
  return !!(key && folder);
}

export function healthBody(env, billingEnabled) {
  const provider = providerName(env);
  const enabled = env.PROVIDERS_ENABLED === undefined || env.PROVIDERS_ENABLED === "true";
  const stt = speechProvider(env,"STT"), tts = speechProvider(env,"TTS");
  const ready = enabled && modelReady(env);
  const visionReady = ready && (provider === "mock" || (provider === "deepseek" && !!openAiConfig(env).visionModel));
  return { ok: true, service: "ai-repetitor-rf", version: VERSION, provider,
    modelReady: ready, speechReady: enabled && (speechReady(env) || stt!=="yandex" || tts!=="yandex"), visionReady, billingEnabled,
    message: !enabled ? "Провайдеры выключены оператором." : ready ? "Настроена модель " + providerLabel(provider) + "." : demoMessage(provider) };
}

const failure = kind => Object.assign(new Error("Модель не завершила ответ."), { kind });
function timed(signal, ms) {
  return signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms);
}

async function post(fetchImpl, url, headers, body, signal) {
  signal.throwIfAborted();
  const response = await fetchImpl(url, { method: "POST", redirect: "error", signal, headers, body });
  if (!response.ok || response.redirected) {
    await response.body?.cancel();
    throw failure(response.status === 429 ? "quota" : response.status === 400 ? "unsupported" : "transport");
  }
  return response;
}

async function read(response, signal, max = 1_000_000) {
  const reader = response.body?.getReader();
  if (!reader) throw failure("empty");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let text = "", size = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      let timer, abort;
      try {
        const deadline = new Promise((_, reject) => {
          abort = () => reject(signal.reason);
          signal.addEventListener("abort", abort, { once: true });
          timer = setTimeout(() => reject(failure("idle")), 30_000);
        });
        const chunk = await Promise.race([reader.read(), deadline]);
        if (chunk.done) return text + decoder.decode();
        size += chunk.value.byteLength;
        if (size > max) throw failure("size");
        text += decoder.decode(chunk.value, { stream: true });
      } finally {
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
      }
    }
  } finally {
    reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function usage(info, report) {
  if (!report || !info) return;
  const input = Number(info.prompt_tokens ?? info.inputTextTokens);
  const output = Number(info.completion_tokens ?? info.completionTokens);
  if ([input, output].every(n => Number.isSafeInteger(n) && n >= 0)) report({ input, output });
}

function frame(raw) {
  try { return JSON.parse(raw); } catch { throw failure("truncated"); }
}

function decode(raw, stream, report) {
  let text = "", stopped = false, ended = false;
  for (const line of stream ? raw.split(/\r?\n/) : [raw]) {
    if (!line.trim() || (stream && line.startsWith(":"))) continue;
    if (ended || (stream && !line.startsWith("data:"))) throw failure("protocol");
    const payload = (stream ? line.slice(5) : line).trim();
    if (payload === "[DONE]") { ended = true; continue; }
    const data = frame(payload);
    if (!data || data.error || !Array.isArray(data.choices)) throw failure("provider");
    usage(data.usage, report);
    if (!data.choices.length && data.usage) continue;
    if (stopped || data.choices.length !== 1) throw failure("protocol");
    const choice = data.choices[0];
    const fields = stream ? choice.delta : choice.message;
    if (fields?.refusal || fields?.tool_calls) throw failure("refusal");
    if (choice.finish_reason === "length") throw failure("length");
    if (choice.finish_reason != null && choice.finish_reason !== "stop") throw failure("refusal");
    if (fields?.content != null) {
      if (typeof fields.content !== "string") throw failure("protocol");
      text += fields.content;
    }
    stopped = choice.finish_reason === "stop";
  }
  if (!stopped || (stream && !ended)) throw failure("truncated");
  if (!text.trim() || text.length > 32_000) throw failure("empty");
  return text;
}

const cache = new Map();
export function resetProviderCache() { cache.clear(); }
async function gigaToken(env, fetchImpl, signal) {
  const scope = value(env.GIGACHAT_SCOPE ?? "GIGACHAT_API_PERS");
  const key = value(env.GIGACHAT_AUTH_KEY);
  const id = createHash("sha256").update(JSON.stringify([scope,key])).digest("hex");
  let item = cache.get(id);
  if (!item || item.until < Date.now()) {
    item = { until: Infinity };
    item.promise = (async () => {
      const deadline = timed(signal, 30_000);
      const response = await post(fetchImpl, "https://ngw.devices.sberbank.ru:9443/api/v2/oauth",
        { Authorization: "Basic " + key, RqUID: crypto.randomUUID(), "Content-Type": "application/x-www-form-urlencoded" },
        "scope=" + encodeURIComponent(scope), deadline);
      const result = frame(await read(response, deadline, 64000));
      if (!result.access_token || !Number.isFinite(result.expires_at)) throw failure("auth");
      item.until = result.expires_at - 60_000;
      return result.access_token;
    })().catch(error => { cache.delete(id); throw error; });
    cache.set(id, item);
  }
  return item.promise;
}

// The only model transport. Return visible content only. Never forward provider envelopes.
export async function streamCompletion(env, messages, fetchImpl, signal, task = "lesson", report, turn = 0) {
  const provider = providerName(env);
  let measured;
  const capture = info => { measured = info; };
  function complete(content) {
    report?.(measured ?? { input:Math.ceil(JSON.stringify(messages).length/3),
      output:Math.ceil(content.length/3), estimated:true });
    return content;
  }
  if (provider==="mock") return complete(mockReply(task,turn));
  const photo = task === "photo", homework = task === "homework";
  const deadline = timed(signal, photo ? 30_000 : 90_000);
  if (!modelReady(env) || (photo && provider !== "deepseek")) throw failure("configuration");
  const headers = { "Content-Type": "application/json" };
  if (provider === "yandexgpt") {
    const folder = value(env.YANDEX_FOLDER_ID);
    const response = await post(fetchImpl, "https://llm.api.cloud.yandex.net/foundationModels/v1/completion",
      { ...headers, Authorization: "Api-Key " + value(env.YANDEX_API_KEY), "x-folder-id": folder },
      JSON.stringify({ modelUri: "gpt://" + folder + "/" + value(env.YANDEX_GPT_MODEL ?? "yandexgpt-lite") + "/latest",
        completionOptions: { stream: false, temperature: 0.4, maxTokens: 800 },
        messages: messages.map(({ role, content }) => ({ role, text: content })) }), deadline);
    const result = frame(await read(response, deadline)).result;
    usage(result?.usage, capture);
    const alt = result?.alternatives?.[0];
    if (alt?.status !== "ALTERNATIVE_STATUS_FINAL" || typeof alt.message?.text !== "string") throw failure("truncated");
    return complete(alt.message.text);
  }
  const stream = !photo && !homework;
  const body = { messages, stream, max_tokens: homework ? 4096 : photo ? 1200 : 800 };
  let url;
  if (provider === "gigachat") {
    url = "https://gigachat.devices.sberbank.ru/api/v1/chat/completions";
    headers.Authorization = "Bearer " + await gigaToken(env, fetchImpl, deadline);
    body.model = value(env.GIGACHAT_MODEL ?? "GigaChat");
    body.stream = true;
  } else {
    const config = openAiConfig(env);
    url = config.baseUrl + "/chat/completions";
    headers.Authorization = "Bearer " + config.key;
    body.model = photo ? config.visionModel : homework ? config.homeworkModel : config.model;
    if (!body.model) throw failure("configuration");
    body.thinking = { type: homework ? "enabled" : "disabled" };
    if (!photo) body.response_format = { type: "json_object" };
    if (stream) body.stream_options = { include_usage: true };
  }
  const response = await post(fetchImpl, url, headers, JSON.stringify(body), deadline);
  return complete(decode(await read(response, deadline), body.stream, capture));
}
