import assert from "node:assert/strict";
import { lessonHarness } from "./check-t13.ts";

let starts = 0;
const spoken = [];
let hooks;
const voice = {
  mode: "free",
  freeStart() { starts++; },
  stopListen() {},
  stopSpeak() {},
  speak(text, callbacks) { spoken.push(text); hooks = callbacks; hooks.onStart(); },
};
const { desk, handlers, context } = lessonHarness(voice);
context.localStorage.getItem = () => null;
const answers = ["З+амок", "Зам+ок", "Замок"];
globalThis.fetch = async url => {
  assert.equal(url, "/api/lesson");
  const reply = { say: "Замок", spoken: answers.shift(), stepLabel: "Урок", done: false, demo: false, pause: false };
  return new Response("event: done\ndata: " + JSON.stringify(reply) + "\n\n");
};
await context.pull("");
for (const expected of ["З+амок", "Зам+ок"]) {
  assert.equal(spoken.at(-1), expected);
  assert.equal(desk.reply.say, "Замок");
  assert.ok(desk.speaking && desk.listening);
  handlers.onEnd();
  hooks.onEnd();
  assert.ok(desk.listening && desk.micEnabled && !desk.speaking);
  handlers.onEnd();
  handlers.onFinal("ответ");
  await new Promise(resolve => setImmediate(resolve));
}
context.toggleFreeMic(desk);
const before = starts;
hooks.onEnd();
assert.equal(starts, before);
assert.ok(!desk.listening && !desk.micEnabled);
voice.mode = "hold";
assert.equal(lessonHarness(voice).desk.micEnabled, false);

// Browser speech is opt-in. A late voice list update must not change the tutor.
const { createVoiceEngine } = await import("../src/app/speech.ts");
let voices = ["b", "c"];
const heard = [];
Object.assign(globalThis, {
  SpeechSynthesisUtterance: class {},
  window: { setTimeout, clearTimeout, speechSynthesis: {
    cancel() {},
    getVoices: () => voices.map(voiceURI => ({ voiceURI, localService: true, lang: "ru-RU" })),
    speak(utterance) { heard.push(utterance.voice.voiceURI); utterance.onend(); },
  } },
});
const engine = createVoiceEngine();
engine.useBrowserSpeech();
let warnings = 0;
const play = () => new Promise(resolve => engine.speak("Вопрос", { onEnd: resolve, onUnavailable() { warnings++; } }));
await play();
voices = ["a", "c", "b"];
await play();
voices = ["a"];
await play();
assert.deepEqual(heard, ["b", "b"]);
assert.equal(warnings, 1);
console.log("t14 client checks ok");
