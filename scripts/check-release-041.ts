import { lessonHarness, checkRecovery } from "./check-t13.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { catalogGradeLabel, catalogGrades, initialCatalogGrade, programPage, type ProgramRow } from "../src/modules/program.ts";
import type { BoardBlock } from "../src/ai/types.ts";
import { renderBoard, validatedBoard } from "../src/app/board.ts";
import { speechPcm } from "../src/app/voice-pcm.ts";
import { createVoiceEngine } from "../src/app/speech.ts";
import { classifyLessonInput, reminderDue } from "../src/lesson/policy.ts";

for (const text of ["Можно в туалет?", "Мне плохо", "Плохо!", "Я устала"]) {
  assert.equal(classifyLessonInput(text, true), "pause");
}
assert.equal(classifyLessonInput("Нужен солнечный свет", true), null);
assert.equal(classifyLessonInput("Нужен солнечный свет", false), "answer");

assert.equal(classifyLessonInput("Дай подумать", true), "pause");
assert.equal(reminderDue(159_999, 1_000, 160_000, 60), false);
assert.equal(reminderDue(160_000, 1_000, 160_000, 1), true);

assert.equal(renderBoard([{ type: "text", text: "Катал+ог sil<[300]> 1 + 1" }]),
  '<p class="board-text">Каталог 1 + 1</p>');

const unsafe = '" onpointerover="alert(1)';
const blocks = [
  { type: "steps", items: [{ label: "1", text: "<Шаг>", state: unsafe }] },
  { type: "tokens", items: [{ label: "<Токен>", tone: unsafe }] },
];
assert.deepEqual(validatedBoard(blocks), []);
assert.doesNotMatch(renderBoard(blocks as BoardBlock[]), /onpointerover|<Шаг>|<Токен>/);
assert.deepEqual(validatedBoard([{ type: "steps", items: [{ label: "1", text: "Шаг", state: "now" }] }]).length, 1);

for (const rate of [44100, 48000]) {
  const frame = new Float32Array(rate / 100).fill(-0.07);
  const pcm = speechPcm([frame, frame], rate);
  assert.equal(pcm.byteLength, 640);
  assert.ok(new DataView(pcm).getInt16(0, true) < -16000);
}

const events: string[] = [];
const handlers = {
  onInterim: (text: string) => events.push(text),
  onFinal: (text: string) => events.push(text),
  onError: (text: string) => events.push(text),
  onBarge: () => undefined,
  onEnd: () => undefined,
};

function track() {
  return {
    readyState: "live",
    stop() { this.readyState = "ended"; },
  };
}

let vadTick: ((amplitude?: number, blocks?: number) => void) | undefined;
class CaptureContext {
  sampleRate = 48000;
  state = "running";
  createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
  createScriptProcessor() {
    const processor = {
      onaudioprocess: null as ((event: unknown) => void) | null,
      connect() {},
      disconnect() { vadTick = undefined; },
    };
    vadTick = (amplitude = 0.3, blocks = 8) => {
      const samples = new Float32Array(1024).fill(amplitude);
      for (let i = 0; i < blocks; i++) processor.onaudioprocess?.({ inputBuffer: { getChannelData: () => samples } });
    };
    return processor;
  }
}

let permission = Promise.withResolvers<{ getTracks: () => ReturnType<typeof track>[] }>();
let requestsForMic = 0;
const browser = {
  isSecureContext: true,
  setTimeout,
  clearTimeout,
};
Object.defineProperty(globalThis, "window", { value: browser });
Object.defineProperty(globalThis.navigator, "mediaDevices", {
  value: { getUserMedia(options: MediaStreamConstraints) {
    assert.deepEqual(options.audio, { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 });
    requestsForMic += 1; return permission.promise; } },
});
Object.assign(globalThis, { AudioContext: CaptureContext });

const voice = createVoiceEngine();
let inLesson = true;
voice.setActive(() => inLesson);
voice.setRoute("", true, () => "test-installation");

const first = track();
const pendingPermission = voice.freeStart(handlers);
inLesson = false;
voice.stopListen();
permission.resolve({ getTracks: () => [first] });
await pendingPermission;
assert.equal(first.readyState, "ended", "late permission must immediately release the track");

await voice.freeStart(handlers);
assert.equal(requestsForMic, 1, "inactive lessons may not request the microphone");

inLesson = true;
for (let cycle = 0; cycle < 50; cycle++) {
  const delayed = track();
  permission = Promise.withResolvers();
  const opening = voice.freeStart(handlers);
  voice.stopListen();
  permission.resolve({ getTracks: () => [delayed] });
  await opening;
  assert.equal(delayed.readyState, "ended");
  assert.equal(vadTick, undefined);
}
assert.equal(requestsForMic, 51);
const releasedEarly = track();
permission = Promise.withResolvers();
const pendingHold = voice.holdStart(handlers);
voice.holdEnd();
permission.resolve({ getTracks: () => [releasedEarly] });
await pendingHold;
assert.equal(releasedEarly.readyState, "ended");

let requests = 0;
let stt = Promise.withResolvers<AbortSignal>();
let result = Promise.withResolvers<Response>();
globalThis.fetch = async (url, options) => {
  assert.equal(url, "/api/stt");
  assert.ok(options?.signal);
  requests += 1;
  stt.resolve(options.signal);
  return result.promise;
};

const held = track();
permission = Promise.withResolvers();
permission.resolve({ getTracks: () => [held] });
const levels: number[] = [];
const capture: boolean[] = [];
const recognitionBusy: boolean[] = [];
await voice.holdStart({ ...handlers, onLevel: level => levels.push(level), onCapture: flag => capture.push(flag),
  onTranscribe: flag => recognitionBusy.push(flag) });
assert.notEqual(capture.at(-1), true, "wait for audio input before showing listening");
vadTick?.();
assert.equal(capture.at(-1), true);
assert.equal(levels.at(-1), 1, "adult meter follows samples from the recording stream");
voice.holdEnd();
assert.equal(levels.at(-1), 0);
assert.equal(capture.at(-1), false);
assert.equal(held.readyState, "ended", "releasing hold must close the physical track before STT");
const signal = await stt.promise;
assert.equal(recognitionBusy.at(-1), true);
inLesson = false;
voice.stopListen();
assert.equal(signal.aborted, true);
assert.equal(recognitionBusy.at(-1), false);
result.resolve(Response.json({ text: "запоздалый результат" }));
await new Promise((resolve) => setImmediate(resolve));
assert.deepEqual(events, []);

inLesson = true;
const left = track();
permission = Promise.withResolvers();
permission.resolve({ getTracks: () => [left] });
await voice.holdStart(handlers);
inLesson = false;
voice.stopListen();
await new Promise((resolve) => setImmediate(resolve));
assert.equal(left.readyState, "ended");
assert.equal(requests, 1, "leaving while recording must discard audio without sending STT");

inLesson = true;
const freeTrack = track();
permission = Promise.withResolvers();
permission.resolve({ getTracks: () => [freeTrack] });
await voice.freeStart(handlers);
assert.ok(vadTick);
vadTick();
assert.equal(freeTrack.readyState, "live");
inLesson = false;
voice.stopListen();
await new Promise((resolve) => setImmediate(resolve));
assert.equal(freeTrack.readyState, "ended");
assert.equal(vadTick, undefined);
assert.equal(requests, 1, "free-mode capture must also be discarded on pause");
assert.deepEqual(events.splice(0), ["Слушаю…"]);

// A moderately noisy background establishes the floor. Pauses between words
// below 1.1 seconds belong to the same recording. The retry uses identical PCM.
inLesson = true;
async function freeSession() {
  const mic = track();
  permission = Promise.withResolvers();
  permission.resolve({ getTracks: () => [mic] });
  await voice.freeStart({ ...handlers, onBarge: () => events.push("barge") });
  return mic;
}
let pcmBodies: ArrayBuffer[] = [];
globalThis.fetch = async (_url, init) => {
  pcmBodies.push(init!.body as ArrayBuffer);
  assert.equal(new Headers(init?.headers).get("X-Sample-Rate"), "16000");
  return Response.json({ text: pcmBodies.length === 1 ? "" : "ответ" });
};
const idleMic = await freeSession();
vadTick!(0.018, 450);
assert.equal(idleMic.readyState, "live", "free mode keeps the microphone while the child thinks");
assert.deepEqual(events, []);
assert.equal(pcmBodies.length, 0);

let talking = true;
voice.setSpeaking(() => talking);
const answerMic = await freeSession();
vadTick!(0.018, 500); // TTS leakage, including a long question
assert.equal(answerMic.readyState, "live");
assert.deepEqual(events, []);
vadTick!(0.18, 14);
assert.deepEqual(events.splice(0), ["barge", "Слушаю…"]);
talking = false;
vadTick!(0, 40);
assert.equal(pcmBodies.length, 0);
vadTick!(0.09, 20);
vadTick!(0, 54);
await new Promise(resolve => setImmediate(resolve));
assert.equal(answerMic.readyState, "ended");
assert.deepEqual(events.splice(0), ["ответ"]);
assert.equal(pcmBodies.length, 2);
assert.equal(pcmBodies[0], pcmBodies[1]);
const samples = new Int16Array(pcmBodies[0]);
assert.ok(samples.length > 32000 && samples.length < 48000);
assert.ok(Math.max(...samples) > 20000, "quiet input is normalized");

pcmBodies = [];
await freeSession();
vadTick!(0.15, 1500);
await new Promise(resolve => setImmediate(resolve));
assert.equal(pcmBodies[0].byteLength, 960000, "hard cap is thirty seconds");
events.splice(0);

let emptyCalls = 0;
globalThis.fetch = async () => { emptyCalls++; return Response.json({ text: "" }); };
await freeSession();
vadTick!(0, 30);
vadTick!(0.08, 16);
vadTick!(0, 55);
await new Promise(resolve => setImmediate(resolve));
assert.equal(emptyCalls, 2);
assert.deepEqual(events.splice(0), ["barge", "Слушаю…", "Не расслышал. Повторите или напишите ответ."]);
await voice.holdStart(handlers);
vadTick!(0, 12);
voice.holdEnd();
await new Promise(resolve => setImmediate(resolve));
assert.equal(emptyCalls, 3, "hold silence must not retry an empty recognition");
events.splice(0);

// t13. Drive the real VAD and both HTTP clients while the first SSE is held open.
const cycle = lessonHarness(voice);
assert.equal(cycle.desk.micEnabled, true, "t14: free mode starts with the lesson");
const transcripts = ["один", "", "", "", "два", "три"];
const sent: string[] = [];
const signals: AbortSignal[] = [];
const gate = Promise.withResolvers<void>();
const flush = () => new Promise(resolve => setImmediate(resolve));
globalThis.fetch = async (url, init) => {
  assert.equal(init?.method, "POST");
  if (url === "/api/stt") return Response.json({ text: transcripts.shift() });
  assert.equal(url, "/api/lesson");
  sent.push(JSON.parse(String(init?.body)).userText);
  signals.push(init!.signal!);
  if (sent.length === 1) await gate.promise;
  const done = { say: "Ответ " + sent.length, stepLabel: "Урок", done: false, demo: false, pause: false };
  return new Response("event: done\ndata: " + JSON.stringify(done) + "\n\n");
};
cycle.context.autoListen(cycle.desk);
await flush();
for (let i = 0; i < 4; i++) {
  if (i === 1) {
    const capture = vadTick;
    cycle.context.interruptPlayback(cycle.desk);
    assert.equal(vadTick, capture);
    assert.ok(cycle.desk.micEnabled && cycle.desk.listening);
  }
  vadTick!(0, 25);
  vadTick!(0.14, 14);
  vadTick!(0, 56);
  await flush();
  assert.deepEqual(sent, ["один"]);
  assert.equal(signals[0].aborted, false);
}
assert.equal(transcripts.length, 0);
gate.resolve();
await flush();
assert.deepEqual(sent, ["один", "два", "три"]);
assert.deepEqual(Array.from(cycle.desk.history.filter(t => t.role === "tutor"), t => t.text), ["Ответ 1", "Ответ 2", "Ответ 3"]);
assert.ok(signals.every(signal => !signal.aborted));
cycle.context.stopDesk();
await checkRecovery(voice);
events.splice(0);

const tts = Promise.withResolvers<AbortSignal>();
result = Promise.withResolvers();
globalThis.fetch = async (url, options) => {
  assert.equal(url, "/api/tts");
  assert.ok(options?.signal);
  tts.resolve(options.signal);
  return result.promise;
};
Object.assign(globalThis, { Audio: class { constructor() { events.push("late TTS"); } } });
voice.speak("Первый вопрос");
const ttsSignal = await tts.promise;
voice.stopSpeak();
assert.equal(ttsSignal.aborted, true);
result.resolve(new Response("audio"));
await new Promise((resolve) => setImmediate(resolve));
assert.deepEqual(events, []);

const catalog = JSON.parse(readFileSync(new URL("../public/modules/program-catalog.json", import.meta.url), "utf8")) as ProgramRow[];
const fromPages = catalogGrades(catalog).flatMap((grade) =>
  Array.from({ length: programPage(catalog, grade, 0).pages }, (_, page) => programPage(catalog, grade, page).rows).flat());
assert.deepEqual(fromPages.map(({ id }) => id).sort(), catalog.map(({ id }) => id).sort());
assert.equal(fromPages.filter(({ access }) => access === "download").length, 258);
assert.equal(catalog.filter(({ level, grade }) => level === "ДО, 3–4 года" && grade === "3-4").length, 5);
assert.equal(catalog.filter(({ grade }) => grade === "infant").length, 5);
assert.equal(catalogGradeLabel("3-4"), "3–4 года");
assert.equal(initialCatalogGrade("7", "middle"), "7");
assert.equal(programPage(catalog, "11", 100).rows.at(-1)?.id, catalog.filter(({ grade }) => grade === "11").at(-1)?.id);

console.log("release 0.4.1 client checks ok");

// Network completion order must not change playback order. Barge-in must also
// silence an in-flight sentence which resolves after the active player stops.
{
  const pending = new Map<string, ReturnType<typeof Promise.withResolvers<Response>>>();
  const signals: AbortSignal[] = [];
  const players: Player[] = [];
  class Player {
    onplay?: () => void;
    onended?: () => void;
    paused = false;
    constructor() { players.push(this); }
    async play() { this.onplay?.(); }
    pause() { this.paused = true; }
  }
  Object.assign(globalThis, { Audio: Player });
  globalThis.fetch = async (_url, init) => {
    const text = JSON.parse(String(init?.body)).text;
    const result = Promise.withResolvers<Response>();
    pending.set(text, result);
    signals.push(init!.signal!);
    return result.promise;
  };
  const started: string[] = [];
  const flush = () => new Promise(resolve => setImmediate(resolve));
  for (const [i, word] of ["Первая.", "Вторая.", "Третья."].entries()) {
    voice.speak(word, { onStart: () => started.push(word) }, i > 0);
  }
  await flush();
  assert.equal(pending.size, 3);
  pending.get("Вторая.")!.resolve(new Response("2"));
  await flush();
  assert.deepEqual(started, []);
  pending.get("Первая.")!.resolve(new Response("1"));
  await flush();
  assert.deepEqual(started, ["Первая."]);
  players[0]!.onended!();
  await flush();
  assert.deepEqual(started, ["Первая.", "Вторая."]);
  const interruption = lessonHarness(voice);
  interruption.context.queuedSpeech = 2;
  interruption.desk.speaking = true;
  voice.setSpeaking(() => interruption.desk.speaking);
  await voice.freeStart(interruption.handlers);
  vadTick!(0.01, 30);
  vadTick!(0.18, 7); // короткий всплеск во время озвучки
  vadTick!(0.01, 10);
  assert.equal(players[1]?.paused, false);
  vadTick!(0.18, 14);
  assert.equal(interruption.desk.speaking, false);
  const turns: string[] = [];
  globalThis.fetch = async (url, init) => {
    if (url === "/api/stt") return Response.json({ text: "четыре" });
    assert.equal(url, "/api/lesson");
    turns.push(JSON.parse(String(init?.body)).userText);
    const done = { say: "Верно", stepLabel: "Урок", done: false, demo: false, pause: false };
    return new Response("event: done\ndata: " + JSON.stringify(done) + "\n\n");
  };
  vadTick!(0, 56);
  await flush();
  assert.deepEqual(turns, ["четыре"]);
  assert.ok(interruption.desk.listening);
  interruption.context.stopDesk();
  assert.ok(players[1]?.paused);
  assert.ok(signals.every(signal => signal.aborted));
  pending.get("Третья.")!.resolve(new Response("3"));
  await flush();
  assert.equal(players.length, 2);
}

const exercises = validatedBoard([
  { type: "choice", prompt: "Чему равно выражение?", options: ["<ответ>", '"два"'] },
  { type: "fill", prompt: "Вставьте букву", kind: "letter" },
  { type: "fill", prompt: "Вставьте число", kind: "number" },
  { type: "fill", prompt: "Ошибка", kind: '" oninput="alert(1)' },
  { type: "choice", prompt: "Ошибка", options: ["Один"] },
]);
assert.equal(exercises.length, 3);
const controls = renderBoard(exercises);
assert.match(controls, /data-answer="&lt;ответ&gt;"/);
assert.match(controls, /data-answer="&quot;два&quot;"/);
assert.doesNotMatch(controls, /oninput|<ответ>/);
assert.match(controls, /maxlength="1"/);
assert.match(controls, /inputmode="decimal"/);

const pictureChoice = { type: "choice", prompt: "Кто мяукает?", options: ["Кот", "Пёс"], icons: ["🐱", "🐶"] };
const pictureBoard = validatedBoard([pictureChoice]);
assert.deepEqual(pictureBoard, [pictureChoice]);
for (const completed of [false, true]) {
  const html = renderBoard([...pictureBoard, { type: "fill", prompt: "Буква", kind: "letter" }], true, completed);
  assert.match(html, /data-answer="Кот"/);
  assert.match(html, /🐱/);
  assert.match(html, /Пёс<\/button>/);
  assert.match(html, /name="answer"/);
}
assert.doesNotMatch(renderBoard(pictureBoard), /option-picture/);
assert.doesNotMatch(renderBoard(validatedBoard([{ ...pictureChoice, icons: ["https:\/\/outside", "🐶"] }]), true), /outside/);
assert.deepEqual(validatedBoard([{ ...pictureChoice, options: ["sil<[small]>", "Кот"] }]), []);
assert.doesNotMatch(renderBoard([{ type: "choice", prompt: "Выбор", options: [" ", "Кот"] }]), /data-answer=""/);

// Native recognizers can end with an interim hypothesis, or report low confidence.
let recognize: ((event: { resultIndex: number; results: {isFinal: boolean; 0: {transcript: string; confidence: number}}[] }) => void) | undefined;
let endRecognition: (() => void) | undefined;
Object.assign(browser, { SpeechRecognition: class {
  onresult!: NonNullable<typeof recognize>;
  onend!: () => void;
  start() { recognize = this.onresult; endRecognition = this.onend; }
  abort() {}
} });
const nativeVoice = createVoiceEngine();
nativeVoice.setActive(() => true);
nativeVoice.useBrowserSpeech();
for (const [final, confidence, expected] of [[false, 0.9, false], [true, 0.2, false], [true, 0.9, true]] as const) {
  const delivered: boolean[] = [];
  await nativeVoice.holdStart({ ...handlers, onFinal(text, reliable) {
    assert.equal(text, "пауза");
    delivered.push(Boolean(reliable));
  } });
  vadTick!(0.12, 12);
  recognize!({resultIndex: 0, results: [{ isFinal: final, 0: { transcript: "пауза", confidence } }]});
  assert.deepEqual(delivered, []);
  endRecognition!();
  assert.deepEqual(delivered, [expected]);
}
