import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { VoiceTurns } from "../src/app/voice-turns.ts";
import { LessonError, streamLesson } from "../src/app/server-client.ts";
import { acceptsLessonText, classifyLessonInput, classifyUtterance, LOCAL_LINES } from "../src/lesson/policy.ts";
import { thinkingPause } from "../server/dialogue.mjs";

// Exercise the actual desk functions without booting the unrelated UI and timers.
const source = ts.createSourceFile("main.ts", readFileSync(new URL("../src/app/main.ts", import.meta.url), "utf8"), ts.ScriptTarget.Latest);
const names = new Set(["emptyDesk", "toggleFreeMic", "interruptPlayback", "speechHandlers", "autoListen", "activeDesk", "ask", "askVoice",
  "pull", "remember", "drainVoice", "stopDesk", "stopSpeaking", "speak", "finishPartial",
  "showRestriction", "finishRestriction", "connectionBox", "enterPause", "resume", "retryLink", "waitForThought"]);
const code = source.statements.filter(node => ts.isFunctionDeclaration(node) && names.has(node.name?.text ?? ""))
  .map(node => node.getText(source)).join("\n");
const js = ts.transpile(code, { target: ts.ScriptTarget.ES2022 });

export function lessonHarness(voice) {
  const noop = () => {};
  const context = {
    personal: undefined, selectable: false, PRIVATE: "own:",
    VoiceTurns, LessonError, streamLesson, acceptsLessonText, classifyLessonInput, classifyUtterance,
    LOCAL_LINES, thinkingPause, voice, crypto, AbortController, performance, console,
    document: { hidden: false, querySelector: noop }, navigator: { onLine: true }, root: null,
    localStorage: { getItem: () => "1" }, MUTE_KEY: "mute", screen: { name: "desk" },
    explicitDemo: false, holding: false, exitAsk: false, pinAsk: false, pinSettings: false,
    serverSettings: false, lessonAbort: null, queuedSpeech: 0, onlineStudent: null, health: null,
    serverBase: () => "", studentAuthorization: noop, activeStudent: noop, listTopics: () => [],
    outlineOnly: () => false, topicBoard: () => [], addressOf: () => "ты", lessonMode: () => "school",
    fetchHealth: async () => ({ ok: true, speechReady: true }), AccountRequestError: class extends Error {},
    syncVoice: noop, paint: noop, savePlace: noop, closeActivity: noop, rememberStudent: noop,
  };
  runInNewContext(js, context);
  const desk = context.screen.desk = context.emptyDesk("primary", "starter", { id: "m", title: "Счёт" },
    { id: "t", title: "Счёт", goals: [], facts: [], questions: [] });
  return { desk, context, handlers: context.speechHandlers(desk) };
}

const flush = () => new Promise(resolve => setImmediate(resolve));
const done = (fields = {}) => new Response("event: done\ndata: " + JSON.stringify({
  say: "Дальше", stepLabel: "Урок", done: false, demo: false, pause: false, ...fields,
}) + "\n\n");

export async function checkRecovery(voice) {
  for (const failure of [() => done({ pause: true, failed: true }), () => new Response("event: done\n"),
    () => Response.json({ status: "pending" }, { status: 409 }),
    () => Response.json({ error: "Подождите" }, { status: 429 }), () => { throw new TypeError("offline"); }]) {
    const { desk, context, handlers } = lessonHarness(voice);
    const calls = [];
    globalThis.fetch = async (url, init) => {
      assert.equal(url, "/api/lesson");
      calls.push(JSON.parse(String(init.body)));
      return calls.length === 1 ? failure() : done({ version: calls.length });
    };
    handlers.onFinal("один");
    handlers.onFinal("два");
    handlers.onFinal("а");
    await flush();
    assert.equal(calls.length, 1);
    assert.ok(desk.voiceTurns.hasWaiting);
    if (desk.linkDown) await context.retryLink();
    else {
      assert.equal(desk.paused, "link");
      context.resume();
    }
    await flush();
    assert.deepEqual(calls.map(c => c.userText), ["один", "один", "два", "а"]);
    assert.equal(calls[0].turnId, calls[1].turnId);
    assert.equal(new Set(calls.map(c => c.turnId)).size, 3);
    assert.equal(calls[2].expectedVersion, 2);
    assert.equal(calls[3].expectedVersion, 3);
    assert.equal(desk.voiceTurns.hasWaiting, false);
    assert.equal(desk.pending, false);
  }
  const { desk, context, handlers } = lessonHarness(voice);
  context.navigator.onLine = false;
  handlers.onFinal("снова");
  assert.ok(desk.voiceTurns.hasWaiting);
  context.navigator.onLine = true;
  const sent = [];
  globalThis.fetch = async (_, init) => {
    sent.push(JSON.parse(init.body).userText);
    return done();
  };
  context.resume();
  await flush();
  assert.deepEqual(sent, ["снова"]);
  const previous = desk.reply;
  const gate = Promise.withResolvers<Response>();
  globalThis.fetch = async () => gate.promise;
  handlers.onFinal("один");
  handlers.onFinal("два");
  await flush();
  const controller = context.lessonAbort;
  handlers.onFinal("пауза");
  assert.ok(controller.signal.aborted);
  assert.equal(desk.voiceTurns.hasWaiting, false);
  gate.resolve(done());
  await flush();
  assert.equal(desk.reply, previous);
}
