import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { runAdmin } from "./admin.mjs";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { duplexPair, Readable } from "node:stream";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createLedger } from "./billing.mjs";
import { createLimits } from "./limits.mjs";
import { createApp } from "./app.mjs";
import { createAccounts, cleanLogin, DAY } from "./accounts.mjs";
import { openDatabase, migrations } from "./database.mjs";
import { validModule } from "./module-schema.mjs";
import { moduleFromOutline } from "./outline.mjs";
import { fetchProgram, programText } from "./program-file.mjs";
import { buildMessages, parseTutorJson, topicCard } from "./prompt.mjs";
import { resetProviderCache } from "./providers.mjs";

function envOf(extra = {}) {
  return {
    BILLING_ENABLED: "false",
    MODEL_PROVIDER: "deepseek", DEEPSEEK_MODEL: "test-model", VISION_MODEL: "test-vision",
    SERVER_SALT: "test-salt",
    RATE_MIN_GAP_MS: "0",
    RATE_PER_MIN: "5",
    DATA_DIR: mkdtempSync(path.join(tmpdir(), "airf-")),
    ...extra,
  };
}

// The normal Node HTTP parser and response writer can run over a duplex pair.
// This keeps the tests independent of firewall rules and available network ports.
function requestInMemory(server, url, options = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const req = http.request({
      path: target.pathname + target.search,
      method: options.method,
      headers: options.headers,
      signal: options.signal,
      createConnection() {
        const [client, peer] = duplexPair();
        Object.defineProperty(peer, "remoteAddress", { value: "127.0.0.1" });
        client.once("close", () => peer.destroy());
        server.emit("connection", peer);
        return client;
      },
    }, (res) => {
      const body = res.statusCode === 204 ? null : Readable.toWeb(res);
      resolve(new Response(body, { status: res.statusCode, headers: res.headers }));
    });
    req.once("error", reject);
    req.end(options.body);
  });
}

async function withApp(extra, fn, hooks = {}) {
  resetProviderCache();
  const env = envOf(extra);
  const dataFile = hooks.persist ? path.join(env.DATA_DIR, "ledger.sqlite") : ":memory:";
  const profilesFile = path.join(env.DATA_DIR, "profiles.json");
  if (hooks.legacy) {
    const ledger = createLedger(":memory:", env.SERVER_SALT);
    writeFileSync(profilesFile, JSON.stringify({ devices: { [ledger.deviceId(hooks.legacy)]: [{ id: "legacy", name: "Старый профиль" }] } }));
    ledger.close();
  }
  const start = () => createApp({
    env,
    dataFile,
    profilesFile,
    salt: env.SERVER_SALT,
    paymentTransport: hooks.paymentTransport, programText: hooks.programText, log:hooks.log,
    mailReset: hooks.mailReset, mailContact: hooks.noMailer ? undefined : mailContact,
    fetchImpl: hooks.fetchImpl ?? (() => { throw new Error("Внешний запрос в тесте"); }),
    now: hooks.now,
  });
  let server = start();
  const rawFetch = (url, options) => requestInMemory(server, url, options);
  const students = new Map();
  const protectedRoutes = new Set(["lesson", "stt", "tts", "homework/turn", "homework/photo"]);
  const fetch = async (url, options) => {
    const route = new URL(url).pathname.split("/api/")[1];
    if (hooks.raw || !protectedRoutes.has(route)) return rawFetch(url, options);
    const headers = new Headers(options?.headers);
    const hwid = headers.get("X-Hwid") || JSON.parse(options.body).hwid;
    if (!students.has(hwid)) {
      const pending = (async () => {
        const login = `${hwid.toLowerCase()}@example.test`;
        const parent = await register("http://test.local", rawFetch, login);
        return issueStudent("http://test.local", rawFetch, parent);
      })();
      students.set(hwid, pending);
    }
    const identity = await students.get(hwid);
    const now = (hooks.now ?? Date.now)();
    if (identity.tokens.expiresAt <= now) {
      const login = `${hwid.toLowerCase()}@example.test`;
      const parent = await loginAs("http://test.local", rawFetch, login);
      identity.tokens = await (await post(rawFetch, "http://test.local", "account/student/session", { id: identity.id },
        auth(parent.accessToken))).json();
    }
    headers.set("Authorization", `Bearer ${identity.tokens.accessToken}`);
    return rawFetch(url, { ...options, headers: Object.fromEntries(headers) });
  };
  const close = async () => { server.close(); await server.drained; };
  const restart = async () => {
    await close();
    server = start();
  };
  try {
    await fn("http://test.local", fetch, restart, { env, dataFile, rawFetch });
  } finally {
    await close();
    rmSync(env.DATA_DIR, { recursive: true, force: true });
  }
}

function post(fetch, base, route, body, headers = {}) {
  return fetch(`${base}/api/${route}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(route === "lesson" && body?.study ? { turnId: randomUUID(), ...body } : body),
  });
}

const auth = (token) => ({ Authorization: `Bearer ${token}` });
const password = "тестовый-пароль";

const contacts = new Map();
const mailContact = Object.assign(async (login, code) => contacts.set(login,code), {phone:true});

async function verifyContact(base, fetch, login, pair) {
  const headers = auth(pair.accessToken);
  const target = login.startsWith("8 ") ? "+79121234567" : login.toLowerCase();
  await expectStatus(await post(fetch,base,"account/contact/request",{},headers),200);
  await expectStatus(await post(fetch,base,"account/contact/confirm",{ code:contacts.get(target) },headers),200);
  return pair;
}
async function register(base, fetch, login) {
  const response = await post(fetch, base, "account/register", { login, password });
  assert.equal(response.status, 201);
  return verifyContact(base, fetch, login, await response.json());
}

async function loginAs(base, fetch, login) {
  const response = await post(fetch, base, "account/login", { login, password });
  assert.equal(response.status, 200);
  return response.json();
}

async function issueStudent(base, fetch, parent, name = "Маша") {
  const created = await post(fetch, base, "account/students", { name, profileId: "middle", grade: "7" }, auth(parent.accessToken));
  assert.equal(created.status, 201);
  const { student } = await created.json();
  const issued = await post(fetch, base, "account/student/session", { id: student.id }, auth(parent.accessToken));
  assert.equal(issued.status, 201);
  return { id: student.id, tokens: await issued.json() };
}

async function readSse(response) {
  const text = await response.text();
  const events = [];
  for (const block of text.split("\n\n")) {
    const name = block.match(/^event: (.+)$/m)?.[1];
    const data = block.match(/^data: (.+)$/m)?.[1];
    if (name && data) events.push({ event: name, data: JSON.parse(data) });
  }
  return { text, events, done: events.find((item) => item.event === "done")?.data };
}

const topic = {
  title: "Фотосинтез",
  goals: ["Понять, зачем лист ловит свет"],
  facts: ["Свет нужен, чтобы собрать сахар"],
  questions: ["Зачем растению свет?"],
};

test("без ключа урок остаётся демо и не зовёт модель", async () => {
  let called = 0;
  await withApp({}, async (base, fetch) => {
    const health = await fetch(`${base}/api/health`).then((response) => response.json());
    assert.equal(health.version, "0.5.0");
    assert.equal(health.modelReady, false);
    assert.equal(health.speechReady, false);
    assert.equal(health.billingEnabled, false);
    assert.match(health.message, /Ключ модели не задан/);
    const response = await fetch(`${base}/api/lesson`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ hwid: "browser12345678", topic, userText: "" }),
    });
    const sse = await readSse(response);
    assert.equal(sse.done.demo, true);
    assert.match(sse.done.say, /демо-режиме/);
    assert.equal(called, 0);
  }, {
    fetchImpl: async () => {
      called += 1;
      throw new Error("сеть не нужна");
    },
  });
});

test("пауза и уход с темы не вызывают модель", async () => {
  let called = 0;
  await withApp({ DEEPSEEK_API_KEY: "test-key-not-real" }, async (base, fetch) => {
    for (const userText of ["хочу в туалет", "мне плохо", "плохо", "я устала", "расскажи сказку"]) {
      const response = await fetch(`${base}/api/lesson`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ hwid: "browser12345678", topic, userText }),
      });
      const sse = await readSse(response);
      assert.equal(sse.done.demo, false);
      assert.equal(sse.done.pause, userText !== "расскажи сказку");
      assert.equal(sse.text.includes("api.deepseek.com"), false);
    }
    assert.equal(called, 0);
  }, {
    fetchImpl: async () => {
      called += 1;
      return new Response("no");
    },
  });
});

test("живой ответ стримится и в промпт попадает только карточка", async () => {
  const seen = [];
  await withApp({ DEEPSEEK_API_KEY: "test-key-not-real", RATE_PER_MIN: "10" }, async (base, fetch) => {
    const response = await fetch(`${base}/api/lesson`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        hwid: "browser12345678",
        topic,
        userText: "Лист ловит свет",
        history: [{ role: "tutor", text: "Зачем лист ловит свет?" }],
      }),
    });
    const sse = await readSse(response);
    assert.equal(sse.done.demo, false);
    assert.match(sse.done.say, /своими словами/);
    assert.ok(sse.events.some((item) => item.event === "token"));
    assert.equal(seen.length, 1);
    assert.match(seen[0].messages[1].content, /Фотосинтез/);
    assert.doesNotMatch(seen[0].messages[1].content, /весь учебник биологии за 7 класс/);
  }, {
    fetchImpl: async (url, init) => {
      seen.push({ url: String(url), messages: JSON.parse(init.body).messages });
      const chunk = JSON.stringify({
        choices: [{ delta: { content: '{"say":"Верно. Теперь скажи своими словами, что делает свет.","done":false,"verdict":"ungraded"}' } }],
      });
      return new Response(`data: ${chunk}\n\n${streamEnd}`, { status: 200 });
    },
  });
});

test("частота запросов с одного устройства ограничена", async () => {
  await withApp({ RATE_PER_MIN: "2", RATE_MIN_GAP_MS: "0" }, async (base, fetch) => {
    const send = () =>
      fetch(`${base}/api/lesson`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ hwid: "browser12345678", topic, userText: "" }),
      });
    assert.equal((await send()).status, 200);
    assert.equal((await send()).status, 200);
    assert.equal((await send()).status, 429);
  });
});

test("учёт минут есть, а при выключенном биллинге лимит не закрывает урок", async () => {
  let clock = 1_000_000;
  const ledger = createLedger(":memory:", "salt-a", { billingEnabled: false, freeMs: 1_000, now: () => clock });
  ledger.touch("device-12345678");
  clock += 60_000;
  const state = ledger.touch("device-12345678");
  assert.ok(state.usedMs >= 60_000);
  assert.equal(state.locked, false);
  assert.equal(state.enabled, false);
  const other = createLedger(":memory:", "salt-b", { billingEnabled: false, now: () => clock });
  assert.notEqual(ledger.deviceId("device-12345678"), other.deviceId("device-12345678"));
});

test("включённый биллинг закрывает урок по серверным часам", async () => {
  let clock = 5_000_000;
  const ledger = createLedger(":memory:", "salt-a", { billingEnabled: true, freeMs: 30_000, now: () => clock });
  ledger.touch("device-12345678");
  clock += 40_000;
  const state = ledger.touch("device-12345678");
  assert.equal(state.locked, true);
  const peek = ledger.peek("device-12345678");
  assert.equal(peek.locked, true);
});

test("повтор не зовёт модель, подсказка зовёт", async () => {
  let called = 0;
  const seen = [];
  await withApp({ DEEPSEEK_API_KEY: "test-key-not-real", RATE_PER_MIN: "10" }, async (base, fetch) => {
    const repeat = await fetch(`${base}/api/lesson`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        hwid: "browserrepeat1",
        topic,
        userText: "повтори",
        history: [{ role: "tutor", text: "Зачем листу свет?" }],
      }),
    });
    const repeated = await readSse(repeat);
    assert.equal(repeated.done.repeat, true);
    assert.match(repeated.done.say, /Зачем листу свет/);
    assert.equal(called, 0);
    const hint = await fetch(`${base}/api/lesson`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        hwid: "browserrepeat1",
        topic: { ...topic, facts: ["Свет нужен, чтобы собрать сахар", "Вода идёт из почвы", "Наружу выходит кислород"] },
        userText: "не знаю, подскажи",
        step: 1,
      }),
    });
    const helped = await readSse(hint);
    assert.equal(helped.done.demo, false);
    assert.equal(called, 1);
    assert.match(seen[0].messages[1].content, /подсказк/);
    const steps = helped.done.board.find((block) => block.type === "steps");
    assert.equal(steps.items[0].state, "done");
    assert.equal(steps.items[1].state, "now");
  }, {
    fetchImpl: async (_url, init) => {
      called += 1;
      seen.push({ messages: JSON.parse(init.body).messages });
      const chunk = JSON.stringify({
        choices: [{ delta: { content: '{"say":"Смотри на второй факт и ответь своими словами.","done":false,"verdict":"ungraded"}' } }],
      });
      return new Response(`data: ${chunk}\n\n${streamEnd}`, { status: 200 });
    },
  });
});

test("короткий ответ доходит до модели", async () => {
  const seen = [];
  await withApp({ DEEPSEEK_API_KEY: "test-key-not-real", RATE_PER_MIN: "10" }, async (base, fetch) => {
    const response = await fetch(`${base}/api/lesson`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ hwid: "browsershort01", topic, userText: "5" }),
    });
    await readSse(response);
    assert.match(seen[0], /Новая реплика ученика: 5/);
  }, {
    fetchImpl: async (_url, init) => {
      seen.push(JSON.parse(init.body).messages[1].content);
      const chunk = JSON.stringify({ choices: [{ delta: { content: '{"say":"Пятёрка принята.","done":false,"verdict":"ungraded"}' } }] });
      return new Response(`data: ${chunk}\n\n${streamEnd}`, { status: 200 });
    },
  });
});

test("в карточку не попадает посторонний учебник", () => {
  const card = topicCard({ title: "Клетка", facts: ["Есть ядро"], questions: ["Что внутри?"], textbook: "весь учебник биологии за 7 класс" });
  assert.equal(card.textbook, undefined);
  const messages = buildMessages({ address: "ты", level: "starter", topic: card, history: [], userText: "" });
  assert.match(messages[0].content, /коротко/);
  assert.doesNotMatch(JSON.stringify(messages), /весь учебник/);
});

test("разбор программы оставляет темы и не копирует текст в факты", () => {
  const text = "Раздел 1. Растения\nТема 1. Фотосинтез листа\n" + "абзац программы ".repeat(30) + "\nТема 2. Корень и вода\n";
  const module = moduleFromOutline(
    { id: "bio", title: "Биология", level: "5 класс", subject: "Биология", sourceNote: "edsoo", sourceUrl: "https://edsoo.ru/a.pdf" },
    text,
  );
  assert.ok(module);
  assert.match(module.chapters[0].title, /Раздел 1/);
  const topics = module.chapters.flatMap((chapter) => chapter.paragraphs.flatMap((paragraph) => paragraph.topics));
  assert.equal(topics.length, 2);
  assert.match(topics[0].title, /Фотосинтез/);
  assert.equal(topics[0].facts.length, 0);
});

test("токен после ПИН защищает чтение, запись и удаление профиля", async () => {
  let clock = 1_000_000;
  await withApp({}, async (base, fetch, restart) => {
    const hwid = "deviceprofile1";
    const device = { "X-Hwid": hwid };
    const profile = {
      id: "masha",
      name: "Маша",
      profileId: "primary",
      grade: "3",
      modules: ["src-1"],
      place: { moduleId: "src-1", topicId: "tema", step: 2, phase: "вопросы" },
      history: [{ topicId: "tema", title: "Фотосинтез", status: "current", note: "путает воду и свет", at: 1 }],
      reports: [],
    };
    const preflight = await fetch(`${base}/api/profiles`, { method: "OPTIONS" });
    assert.equal(preflight.status, 204);
    assert.match(preflight.headers.get("access-control-allow-headers"), /Authorization.*X-Hwid/i);
    assert.equal((await fetch(`${base}/api/profiles?hwid=${hwid}`)).status, 401);
    assert.equal((await fetch(`${base}/api/profiles`, { headers: device })).status, 401);
    assert.equal((await post(fetch, base, "profiles", { profile }, device)).status, 401);
    assert.equal((await post(fetch, base, "profiles/delete", { id: "masha" }, device)).status, 401);

    const login = (pin, setup = false) => post(fetch, base, "parent/session", { pin, setup }, device);
    assert.equal((await login("8941")).status, 409);
    const issued = await login("8941", true);
    assert.equal(issued.status, 200);
    const { token } = await issued.json();
    const headers = { ...device, Authorization: `Bearer ${token}` };
    assert.equal((await login("1234", true)).status, 403);
    const saved = await post(fetch, base, "profiles", { profile }, headers).then((response) => response.json());
    assert.equal(saved.profile.name, "Маша");
    assert.equal(saved.profile.place.phase, "вопросы");
    const mismatched = { ...headers, "X-Hwid": "otherdevice001" };
    assert.equal((await fetch(`${base}/api/profiles`, { headers: mismatched })).status, 401);
    assert.equal((await post(fetch, base, "profiles/delete", { id: "masha" }, mismatched)).status, 401);

    await restart();
    const listed = await fetch(`${base}/api/profiles`, { headers }).then((response) => response.json());
    assert.equal(listed.profiles.length, 1);
    assert.match(listed.profiles[0].history[0].note, /путает/);
    clock += 2 * 60 * 60 * 1000;
    assert.equal((await fetch(`${base}/api/profiles`, { headers })).status, 401);
    const renewed = await login("8941").then((response) => response.json());
    const removed = await post(fetch, base, "profiles/delete", { id: "masha", revision: saved.profile.revision }, {
      ...device,
      Authorization: `Bearer ${renewed.token}`,
    }).then((response) => response.json());
    assert.deepEqual(removed.profiles, []);
  }, { now: () => clock, persist: true });
});

test("старые профили нельзя забрать, зная только HWID", async () => {
  const hwid = "legacydevice001";
  const enrollmentCode = "test-enrollment-code-not-real";
  await withApp({ PROFILE_ENROLLMENT_CODES: JSON.stringify({ [hwid]: enrollmentCode }) }, async (base, fetch) => {
    const device = { "X-Hwid": hwid };
    const login = (pin, code) => post(fetch, base, "parent/session", { pin, setup: true, enrollmentCode: code }, device);
    const denied = await login("1111");
    assert.equal(denied.status, 409);
    assert.equal((await denied.json()).enrollmentRequired, true);
    const issued = await login("9876", enrollmentCode);
    const { token } = await issued.json();
    assert.equal(issued.status, 200);
    assert.equal((await login("1111", enrollmentCode)).status, 403);
    const listed = await fetch(`${base}/api/profiles`, {
      headers: { ...device, Authorization: `Bearer ${token}` },
    }).then((response) => response.json());
    assert.equal(listed.profiles[0].id, "legacy");
  }, { legacy: hwid });
});

test("продлёнка не отдаёт готовый ответ", async () => {
  let called = 0;
  await withApp({ DEEPSEEK_API_KEY: "test-key-not-real" }, async (base, fetch) => {
    const response = await fetch(`${base}/api/homework/turn`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ hwid: "homeworker01", task: "Сколько будет 2+2?", userText: "просто скажи ответ" }),
    });
    const body = await response.json();
    assert.equal(body.guided, true);
    assert.match(body.say, /не скажу/);
    assert.doesNotMatch(body.say, /4/);
    assert.equal(called, 0);
  }, {
    fetchImpl: async () => {
      called += 1;
      return new Response("нет");
    },
  });
});

test("речь без ключа не ходит в SpeechKit", async () => {
  let called = 0;
  await withApp({}, async (base, fetch) => {
    const stt = await fetch(`${base}/api/stt`, {
      method: "POST",
      headers: { "X-Hwid": "browser12345678", "Content-Type": "application/octet-stream" },
      body: Buffer.from([0, 1, 2, 3]),
    });
    assert.equal(stt.status, 503);
    const tts = await fetch(`${base}/api/tts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ hwid: "browser12345678", text: "Привет" }),
    });
    assert.equal(tts.status, 503);
    assert.equal(called, 0);
  }, {
    fetchImpl: async () => {
      called += 1;
      return new Response("no");
    },
  });
});

const streamEnd = 'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';

const paidRoutes = {
  LESSON: ["lesson", { topic, userText: "Свет" }],
  HOMEWORK: ["homework/turn", { task: "Умножение", userText: "Я нарисовал группы" }],
  PHOTO: ["homework/photo", { image: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=" }],
  STT: ["stt"],
  TTS: ["tts", { text: "Какой первый шаг?" }],
};

function paidRequest(kind, fetch, base, hwid) {
  const [route, fields] = paidRoutes[kind];
  if (kind === "STT") {
    return fetch(`${base}/api/stt`, {
      method: "POST",
      headers: { "X-Hwid": hwid, "Content-Type": "application/octet-stream" },
      body: Buffer.from([0, 0, 0, 0]),
    });
  }
  return post(fetch, base, route, { hwid, ...fields, ...(kind === "HOMEWORK" ? { attemptId: randomUUID() } : {}) });
}

function paidResponse(url, init) {
  const target = String(url);
  if (target.includes("stt.api.cloud")) return Response.json({ result: "Пять" });
  if (target.includes("tts.api.cloud")) return Response.json({ result: { audioChunk: { data: "YXVkaW8=" } } });
  if (JSON.parse(init.body).model === "test-vision") return Response.json({ choices: [{ finish_reason: "stop", message: { content: "Задание" } }] });
  if (JSON.parse(init.body).stream) {
    return new Response(`data: ${JSON.stringify({
      choices: [{ delta: { content: '{"say":"Дальше?","done":false,"verdict":"ungraded"}' } }],
    })}\n\n${streamEnd}`);
  }
  return Response.json({ choices: [{ finish_reason: "stop", message: { content: '{"say":"Дальше?","done":false,"verdict":"ungraded"}' } }] });
}

const keys = {
  DEEPSEEK_API_KEY: "test-model-key",
  YANDEX_SPEECH_API_KEY: "test-speech-key",
  YANDEX_SPEECH_FOLDER_ID: "test-speech-folder",
};

async function expectStatus(response, status) {
  assert.equal(response.status, status);
  await response.arrayBuffer();
}

test("дневные бюджеты всех платных маршрутов сохраняются без биллинга и переживают рестарт", async () => {
  const daily = Object.fromEntries(Object.keys(paidRoutes).map((kind) => [`${kind}_DAILY_REQUESTS`, "1"]));
  let clock = 2 * 86_400_000;
  let calls = 0;
  await withApp({ ...keys, ...daily }, async (base, fetch, restart) => {
    for (const kind of Object.keys(paidRoutes)) {
      await expectStatus(await paidRequest(kind, fetch, base, "budget-device-1"), 200);
      if (kind === "TTS") {
        await expectStatus(await paidRequest(kind, fetch, base, "budget-device-1"), 200);
        await expectStatus(await post(fetch,base,"tts",{hwid:"budget-device-1",text:"Другая фраза"}),429);
      } else await expectStatus(await paidRequest(kind, fetch, base, "budget-device-1"), 429);
    }
    assert.equal(calls, 5);
    await restart();
    await expectStatus(await paidRequest("LESSON", fetch, base, "budget-device-1"), 429);
    const paused = await post(fetch, base, "lesson", { hwid: "budget-device-1", topic, userText: "я устал" });
    assert.equal((await readSse(paused)).done.pause, true);
    assert.equal(calls, 5);
    clock += 86_400_000;
    await expectStatus(await paidRequest("TTS", fetch, base, "budget-device-1"), 200);
    assert.equal(calls, 6);
  }, { persist: true, now: () => clock, fetchImpl: (url, init) => {
    calls += 1;
    return paidResponse(url, init);
  } });
});

test("агрегатные минутные и дневные лимиты работают при смене HWID", async () => {
  let calls = 0;
  await withApp({
    ...keys,
    STT_IP_RATE_PER_MIN: "1",
    PHOTO_TOTAL_RATE_PER_MIN: "1",
    HOMEWORK_TOTAL_DAILY_REQUESTS: "1",
    PROVIDER_TOTAL_DAILY_REQUESTS: "4",
  }, async (base, fetch) => {
    for (const kind of ["STT", "PHOTO", "HOMEWORK"]) {
      await expectStatus(await paidRequest(kind, fetch, base, "budget-device-1"), 200);
      await expectStatus(await paidRequest(kind, fetch, base, "budget-device-2"), 429);
    }
    await expectStatus(await paidRequest("LESSON", fetch, base, "budget-device-2"), 200);
    await expectStatus(await paidRequest("TTS", fetch, base, "budget-device-3"), 429);
    assert.equal(calls, 4);
  }, { fetchImpl: (url, init) => {
    calls += 1;
    return paidResponse(url, init);
  } });
});

test("отмена урока прерывает запрос модели и освобождает общее место", async () => {
  const started = Promise.withResolvers();
  const aborted = Promise.withResolvers();
  let calls = 0;
  await withApp({ ...keys, PROVIDER_MAX_IN_FLIGHT: "1" }, async (base, fetch) => {
    const controller = new AbortController();
    const pending = fetch(`${base}/api/lesson`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ hwid: "lesson-device1", topic, userText: "Свет" }),
      signal: controller.signal,
    });
    const rejected = assert.rejects(pending, { name: "AbortError" });
    await started.promise;
    await expectStatus(await paidRequest("PHOTO", fetch, base, "other-device1"), 429);
    controller.abort();
    await rejected;
    await aborted.promise;
    await expectStatus(await paidRequest("PHOTO", fetch, base, "other-device1"), 200);
    assert.equal(calls, 2);
  }, { fetchImpl: (url, init) => {
    calls += 1;
    if (calls > 1) return paidResponse(url, init);
    started.resolve();
    return new Promise((resolve, reject) => {
      init.signal.addEventListener("abort", () => {
        reject(init.signal.reason);
        aborted.resolve();
      }, { once: true });
    });
  } });
});

const programFixtures = new URL("./fixtures/programs/", import.meta.url);
const catalog = JSON.parse(readFileSync(new URL("../public/modules/program-catalog.json", import.meta.url)));

test("тест 11 · один PDF для двух классов, длинная тема, серия загрузок и TTL", async () => {
  let at = Date.now(), downloads = 0, parses = 0;
  const row = catalog.find(r => r.id === "src-70");
  const other = { ...row, level: "6 класс", id: "src-71" };
  const text = `ТЕМАТИЧЕСКОЕ ПЛАНИРОВАНИЕ
5 КЛАСС
5.1 ${"Литература ".repeat(24)}  2
5.2 Поэзия  2
6 КЛАСС
6.1 Проза  3
6.2 Драма  3`;
  await withApp({ PROGRAM_MAX_IN_FLIGHT: "1" }, async (base, fetch) => {
    async function parse(card) {
      const response = await post(fetch, base, "modules/parse", card);
      assert.equal(response.status, 200);
      const { module } = await response.json();
      assert.ok(validModule(module));
      assert.equal(module.id, card.id);
      return module.chapters[0].paragraphs[0].topics[0];
    }
    const [first, second] = await Promise.all([parse(row), parse(other)]);
    assert.equal(first.title.length, 240);
    assert.equal(first.boardTitle, first.title);
    assert.equal(second.title, "6.1 Проза");
    await parse(row);
    assert.deepEqual([downloads, parses], [1, 1]);
    for (let i = 0; i < 10; i++) await parse({ ...row, url: row.url + "?" + i });
    at += 31 * 60_000;
    await parse(row);
    assert.deepEqual([downloads, parses], [12, 12]);
  }, {
    now: () => at,
    fetchImpl: async () => {
      downloads++;
      await new Promise(resolve => setImmediate(resolve));
      return new Response("%PDF-1.4", { headers: { "Content-Type": "application/pdf" } });
    },
    programText: async () => { parses++; return text; },
  });
});

test("публичный разбор ограничивает загрузки и чтение и освобождает место при отключении", { timeout: 5_000 }, async () => {
  const entered = [Promise.withResolvers(), Promise.withResolvers()];
  const cancelled = [Promise.withResolvers(), Promise.withResolvers()];
  const blocked = (stage, signal) => {
    entered[stage].resolve();
    return new Promise((_, reject) => signal.addEventListener("abort", () => {
      reject(signal.reason);
      cancelled[stage].resolve();
    }, { once: true }));
  };
  const row = catalog.find(({ id }) => id === "src-1");
  const text = "Раздел 1. Растения\nТема 1. Фотосинтез листа\n" + "абзац программы ".repeat(30) + "\nТема 2. Корень и вода\n";
  let downloads = 0;
  let parses = 0;
  await withApp({ PROGRAM_MAX_IN_FLIGHT: "1", PROGRAM_RATE_PER_MIN: "5" }, async (base, fetch) => {
    for (const stage of [0, 1]) {
      const controller = new AbortController();
      const pending = fetch(`${base}/api/modules/parse`, {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal, body: JSON.stringify(row),
      });
      const rejected = assert.rejects(pending, { name: "AbortError" });
      await entered[stage].promise;
      await expectStatus(await post(fetch, base, "modules/parse", { ...row, url: row.url + "?other" }), 503);
      assert.equal(downloads, stage + 1);
      controller.abort();
      await rejected;
      await cancelled[stage].promise;
    }
    await expectStatus(await post(fetch, base, "modules/parse", row), 200);
    await expectStatus(await post(fetch, base, "modules/parse", row), 429);
    assert.equal(downloads, 3);
    assert.equal(parses, 2);
  }, {
    fetchImpl: async (_url, { signal }) => ++downloads === 1 ? blocked(0, signal) :
      new Response("%PDF-1.4", { headers: { "Content-Type": "application/pdf" } }),
    programText: async (_file, signal) => ++parses === 1 ? blocked(1, signal) : text,
  });
});

test("отмена чтения PDF дожидается завершения дочернего процесса", { timeout: 5_000 }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "airf-parser-"));
  const { execFile } = await import("node:child_process");
  const pidFile = path.join(dir, "pid");
  writeFileSync(path.join(dir, "pdftotext"), `#!/bin/sh\nprintf '%s' "$$" > '${pidFile}'\nexec /bin/sleep 30\n`, { mode: 0o700 });
  const controller = new AbortController();
  try {
    const reading = programText({ bytes: Buffer.from("%PDF-1.4"), pdf: true }, controller.signal, (_cmd, _args, options, done) => {
      assert.deepEqual(options.env, { LANG: "C.UTF-8" });
      return execFile(path.join(dir, "pdftotext"), [], options, done);
    });
    const rejected = assert.rejects(reading, { name: "AbortError" });
    let child;
    for (let retries = 0; retries < 100 && !child; retries++) {
      try { child = Number(readFileSync(pidFile, "utf8")); } catch { /* child is starting */ }
      if (!child) await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.ok(child);
    controller.abort();
    await rejected;
    assert.throws(() => process.kill(child, 0), { code: "ESRCH" });
  } finally {
    controller.abort();
    rmSync(dir, { recursive: true, force: true });
  }
});

for (const [id, count, first, last] of [
  ["src-1", 12, "1.1 Слово и предложение", "2.8 Орфоэпия"],
  ["src-5", 11, "1.1 Развитие речи", "2.8 Библиографическая культура (работа с детской книгой)"],
  ["src-65", 17, "1.1 Богатство и выразительность русского языка. Лингвистика как наука о языке", "7.4 Глагол"],
  ["src-70", 24, "1.1 Мифы народов России и мира", "7.5 Зарубежная проза о животных (одно-два произведения по выбору)"],
  ["src-327", 17, "формировать положительную самооценку, уверенность в своих силах, стремление к самостоятельности",
    "формировать представления о правилах безопасного использования электронных гаджетов, в том числе мобильных устройств, планшетов и прочее, исключая практическое использование электронных средств обучения"],
]) {
  const row = catalog.find(item => item.id === id);
  test(`Скачать · ${row.level} · ${row.subject}`, async () => {
    const bytes = readFileSync(new URL(id + ".pdf", programFixtures));
    await withApp({}, async (base, fetch) => {
      for (const origin of [base, "http://tauri.localhost"]) {
        const response = await post(fetch, base, "modules/parse", { ...row, title: row.subject }, { Origin: origin });
        assert.equal(response.status, 200);
        const { module } = await response.json();
        assert.ok(validModule(module));
        const titles = module.chapters.flatMap(chapter => chapter.paragraphs.flatMap(p => p.topics.map(t => t.title)));
        assert.equal(titles.length, count);
        assert.equal(titles[0], first);
        assert.equal(titles.at(-1), last);
        if (id === "src-327") assert.match(module.sourceNote, /Задачи из документа по ФОП ДО, п. 18\.5/);
      }
    }, { fetchImpl(url, init) {
      assert.equal(url, row.url);
      assert.ok(init.headers["User-Agent"]);
      return new Response(bytes, { headers: { "Content-Type": "application/pdf" } });
    } });
  });
}

test("DOCX ФОП ДО выбирает задачи нужной области и возраста", async () => {
  const bytes = readFileSync(new URL("fop.docx", programFixtures));
  const file = await fetchProgram("https://edsoo.ru/program", async () => new Response(bytes, {
    headers: { "Content-Type": "application/octet-stream" },
  }));
  const text = await programText(file);
  const module = moduleFromOutline({ ...catalog.find(r => r.id === "src-327"), preschool: true }, text);
  assert.match(module.sourceNote, /Задачи из документа по ФОП ДО, п. 18\.5/);
  const titles = module.chapters[0].paragraphs[0].topics.map(t => t.title);
  assert.ok(titles.length > 5);
  assert.match(titles[0], /положительную самооценку/);
});

test("загрузка документа проверяет редиректы, формат и размер", async () => {
  const url = "https://edsoo.ru/program";
  const urls = [];
  const response = await fetchProgram(url, async (address, init) => {
    urls.push(address);
    assert.equal(init.redirect, "manual");
    return urls.length === 1 ? new Response(null, { status: 302, headers: { Location: "/file" } }) :
      new Response(Buffer.from("%PDF-1.4"), { headers: { "Content-Type": "application/octet-stream" } });
  });
  assert.deepEqual(urls, [url, "https://edsoo.ru/file"]);
  assert.equal(response.pdf, true);
  for (const type of ["text/html", "application/pdf", "application/octet-stream"]) {
    await assert.rejects(fetchProgram(url, async () => new Response("<html>captcha", {
      headers: { "Content-Type": type },
    })), { status: 502 });
  }
  await assert.rejects(fetchProgram(url, async () => new Response(null, {
    status: 307, headers: { Location: "https://example.org/private" },
  })), { status: 400 });
  await assert.rejects(fetchProgram(url, async () => new Response(Buffer.alloc(20_000_001))), { status: 413 });
});

test("ФОП ДО сохраняет темы по возрасту и области при недоступности файла", async () => {
  const row = catalog.find(r => r.id === "src-328");
  await withApp({}, async (base, fetch) => {
    const response = await post(fetch, base, "modules/parse", row);
    assert.equal(response.status, 200);
    const { module } = await response.json();
    assert.match(module.sourceNote, /Использован встроенный перечень тем по ФОП ДО, п. 19\.5, приказ Минпросвещения России от 25\.11\.2022 № 1028 \(внешний файл источника не загружен\)\./);
    assert.match(module.sourceNote, /Страница источника: https:\/\/docs\.edu\.gov\.ru\/document\/0e6ad380fc69dd72b6065672830540ac\/$/);
    assert.match(module.sourceNote, /без прикреплённого учебника/);
    assert.doesNotMatch(module.sourceNote, /недоступен|Файл с /);
    assert.match(module.chapters[0].paragraphs[0].topics[0].title, /органами чувств/);
    assert.ok(module.chapters.every(c => c.paragraphs.every(p => p.topics.every(t => t.facts.length === 0))));
  }, { fetchImpl: async () => new Response(null, { status: 503 }) });
});

test("Содержание обучения без таблицы ограничено выбранным классом", () => {
  const text = "СОДЕРЖАНИЕ ОБУЧЕНИЯ\n5 КЛАСС\nМифология\nФольклор\n6 КЛАСС\nАнтичная литература\n";
  const module = moduleFromOutline({ id: "lit", level: "5 класс" }, text);
  assert.deepEqual(module.chapters[0].paragraphs[0].topics.map(t => t.title), ["Мифология", "Фольклор"]);
});

test("Скан ФОП ДО без текста даёт восемь тем средней группы с источником", async () => {
  const row = catalog.find(r => r.id === "src-327");
  const bytes = readFileSync(new URL("fop-scan.pdf", programFixtures));
  assert.equal((await programText({ pdf: true, bytes })).trim(), "");
  await withApp({}, async (base, fetch) => {
    const response = await post(fetch, base, "modules/parse", row);
    assert.equal(response.status, 200);
    const { module } = await response.json();
    assert.match(module.sourceNote, /Использован встроенный перечень тем по ФОП ДО, п. 18\.5, .* \(файл с ds70-makeevka-r897\.gosweb\.gosuslugi\.ru получен, но задачи в нём не распознаны\)\./);
    assert.doesNotMatch(module.sourceNote, /недоступен|Файл с /);
    assert.equal(module.chapters[0].paragraphs[0].topics.length, 8);
  }, { fetchImpl: async () => new Response(bytes, { headers: { "Content-Type": "application/pdf" } }) });
});

for (const required of [false, true]) {
  test("тест 11 · кабинет и ученики " + (required ? "с SMTP" : "без SMTP"), async () => {
    await withApp({ SMTP_HOST: required ? "smtp.example.test" : "" }, async (base, fetch) => {
      const login = "guardian@example.test";
      const response = await post(fetch, base, "account/register", { login, password });
      if (!required) return expectStatus(response,503);
      assert.equal(response.headers.has("set-cookie"), false);
      const parent = await response.json();
      const headers = auth(parent.accessToken);
      const cabinet = () => fetch(base + "/api/account/cabinet", { headers }).then(r => r.json());
      const view = await cabinet();
      assert.equal(view.verified, false);
      assert.equal(view.contactRequired, required);
      if (required) {
        await expectStatus(await post(fetch, base, "account/students", { name:"Аня", profileId:"middle" }, headers), 403);
        await verifyContact(base, fetch, login, parent);
      } else {
        await expectStatus(await post(fetch, base, "account/checkout", {}, headers), 403);
      }
      const child = await issueStudent(base, fetch, parent);
      assert.equal((await cabinet()).students[0].id, child.id);
      await expectStatus(await fetch(base + "/api/student/cabinet", { headers:auth(child.tokens.accessToken) }), 200);
    }, { noMailer: !required });
  });
}

test("тест 11 · вход до подтверждения после миграций 007–012 и предел 30 минут", async t => {
  const { DatabaseSync } = await import("node:sqlite");
  const { scryptSync } = await import("node:crypto");
  const dir = mkdtempSync(path.join(tmpdir(), "airf-legacy-"));
  const file = path.join(dir, "accounts.sqlite");
  t.after(() => rmSync(dir, { recursive:true, force:true }));
  const legacy = new DatabaseSync(file);
  legacy.exec("CREATE TABLE schema_migrations (version TEXT PRIMARY KEY)");
  for (const version of migrations.slice(0,6)) {
    legacy.exec(readFileSync(new URL("./migrations/" + version, import.meta.url), "utf8"));
    legacy.prepare("INSERT INTO schema_migrations VALUES (?)").run(version);
  }
  const salt = Buffer.alloc(16, 5);
  const hash = scryptSync(password, salt, 64, { N:32768, r:8, p:2, maxmem:64*1024*1024 });
  legacy.prepare("INSERT INTO users VALUES (?,?,?,?,?)").run("family","legacy@example.test",salt.toString("hex"),hash.toString("hex"),1);
  legacy.close();
  const db = openDatabase(file);
  t.after(() => db.close());
  let at = Date.now();
  const accounts = createAccounts(db, "test", {}, () => at, false);
  const pair = await accounts.signIn("login", { password }, cleanLogin("  Legacy@Example.TEST "), "local");
  assert.equal(accounts.verified("family"), false);
  for (let i = 0; i < 3; i++) {
    at += 9 * 60_000;
    const tokens = accounts.refresh(auth(pair.refreshToken).Authorization, "local");
    Object.assign(pair, tokens);
    assert.equal(accounts.verify(auth(pair.accessToken).Authorization, "local").user_id, "family");
  }
  at += 4 * 60_000;
  assert.throws(() => accounts.refresh(auth(pair.refreshToken).Authorization, "local"), { status:401 });
});

test("родительский аккаунт, изоляция профилей, ротация и отзыв токенов", async () => {
  let clock = 1_800_000_000_000;
  await withApp({ ACCOUNT_ACCESS_SECONDS: "30", AUTH_RATE_PER_MIN: "20" }, async (base, fetch, restart, { dataFile }) => {
    const parent = await register(base, fetch, "Parent@Example.Test");
    await expectStatus(await post(fetch,base,"account/register",{login:"89121234567",password}),400);
    const second = await register(base, fetch, "secondlogin@example.test");
    await loginAs(base, fetch, "secondlogin@example.test");
    await loginAs(base, fetch, "parent@example.test");
    await expectStatus(await post(fetch, base, "account/register", { login: "parent@example.test", password }), 409);
    await expectStatus(await post(fetch, base, "account/register", { login: "invalid", password: "weak" }), 400);
    for (let index = 0; index < 5; index++) {
      await expectStatus(await post(fetch, base, "account/login", { login: "parent@example.test", password: "wrong" }), 401);
    }
    const student = await issueStudent(base, fetch, parent);
    const bearer = auth(student.tokens.accessToken);
    await expectStatus(await fetch(`${base}/api/student/cabinet`, { headers: bearer }), 200);
    await expectStatus(await fetch(`${base}/api/account/cabinet`, { headers: bearer }), 403);
    await expectStatus(await post(fetch, base, "account/students", { name: "Петя", profileId: "high" }, bearer), 403);
    await expectStatus(await fetch(`${base}/api/account/student?id=${student.id}`, { headers: auth(second.accessToken) }), 404);
    await expectStatus(await post(fetch, base, "account/student/session", { id: student.id }, auth(second.accessToken)), 404);
    await expectStatus(await fetch(`${base}/api/student/cabinet`, { headers: auth(student.tokens.accessToken.slice(0, -1) + "!") }), 401);
    await restart();
    await expectStatus(await fetch(`${base}/api/student/cabinet`, { headers: bearer }), 200);
    clock += 30_000;
    await expectStatus(await fetch(`${base}/api/student/cabinet`, { headers: bearer }), 401);
    const refreshed = await post(fetch, base, "account/refresh", {}, auth(student.tokens.refreshToken));
    assert.equal(refreshed.status, 200);
    const newTokens = await refreshed.json();
    await expectStatus(await post(fetch, base, "account/refresh", {}, auth(student.tokens.refreshToken)), 401);
    await expectStatus(await post(fetch, base, "account/logout", {}, auth(newTokens.refreshToken)), 200);
    await expectStatus(await fetch(`${base}/api/student/cabinet`, { headers: auth(newTokens.accessToken) }), 401);
    const db = openDatabase(dataFile);
    try {
      const user = db.prepare("SELECT * FROM users WHERE login = ?").get("parent@example.test");
      assert.equal(user.password_salt.length, 32);
      assert.match(user.password_hash, /^[a-f0-9]{128}$/);
      assert.equal(db.prepare("SELECT count FROM security_events WHERE kind = 'login_failure'").get().count, 5);
      assert.ok(db.prepare("SELECT SUM(count) AS n FROM security_events WHERE kind = 'invalid_token'").get().n >= 2);
    } finally {
      db.close();
    }
  }, { persist: true, raw: true, now: () => clock });
});

test("вход ограничен по логину, в том числе при смене HWID", async () => {
  await withApp({ AUTH_RATE_PER_MIN: "2" }, async (base, fetch) => {
    for (const [index, status] of [401, 401, 429].entries()) {
      await expectStatus(await post(fetch, base, "account/login", { login: "missing@example.test", password, hwid: `wrong-device-${index}` }), status);
    }
  }, { raw: true });
});

test("доступ всех провайдеров проверяется на каждом запросе, промокоды имеют квоты и срок", async () => {
  let clock = Date.now();
  let calls = 0;
  await withApp({ ...keys, TRIAL_MINUTES: "0", BILLING_ENABLED: "true" }, async (base, fetch, _restart, { env, dataFile }) => {
    const cli = (...args) => runAdmin(args, env);
    const first = await register(base, fetch, "first@example.test");
    const second = await register(base, fetch, "second@example.test");
    const a = await issueStudent(base, fetch, first);
    const b = await issueStudent(base, fetch, second);
    const request = (kind, token, hwid = "arbitrary-device") =>
      paidRequest(kind, (url, options) => fetch(url, { ...options, headers: { ...options.headers, ...auth(token) } }), base, hwid);
    for (const kind of Object.keys(paidRoutes)) {
      await expectStatus(await paidRequest(kind, fetch, base, "arbitrary-device"), 401);
      await expectStatus(await request(kind, first.accessToken), 403);
      await expectStatus(await request(kind, a.tokens.accessToken), 403);
    }
    const temporary = cli("promo", "create", "2", "1", "1");
    const redeem = (tokens, code) => post(fetch, base, "account/promo", { code }, auth(tokens.accessToken));
    const activated = await redeem(first, temporary.code.toLowerCase());
    assert.equal(activated.status, 200);
    assert.equal((await activated.json()).promoUntil, clock + 2 * DAY);
    await expectStatus(await redeem(first, temporary.code), 409);
    await expectStatus(await redeem(second, temporary.code), 422);
    for (const kind of Object.keys(paidRoutes)) {
      await expectStatus(await request(kind, a.tokens.accessToken), 200);
    }
    assert.equal(calls, 5);
    const concurrent = cli("promo", "create", "1", "1", "1");
    const uses = await Promise.all([redeem(first, concurrent.code), redeem(second, concurrent.code)]);
    assert.deepEqual(uses.map((response) => response.status).sort(), [200, 422]);
    await Promise.all(uses.map((response) => response.json()));
    const forever = cli("promo", "create", "forever", "1", "2");
    const foreverActivated = await redeem(second, forever.code);
    assert.equal(foreverActivated.status, 200);
    assert.equal((await foreverActivated.json()).promoUntil, null);
    clock += 2 * DAY;
    const firstAgain = await loginAs(base, fetch, "first@example.test");
    const secondAgain = await loginAs(base, fetch, "second@example.test");
    const renew = (parent, id) => post(fetch, base, "account/student/session", { id }, auth(parent.accessToken)).then((response) => response.json());
    const aAgain = await renew(firstAgain, a.id);
    const bAgain = await renew(secondAgain, b.id);
    await expectStatus(await request("TTS", aAgain.accessToken), 403);
    await expectStatus(await request("TTS", bAgain.accessToken), 200);
    await expectStatus(await redeem(firstAgain, forever.code), 422);
    const db = openDatabase(dataFile);
    try {
      const { id } = db.prepare("SELECT id FROM users WHERE login = ?").get("first@example.test");
      const insertSubscription = db.prepare("INSERT INTO subscriptions (user_id, status, starts_at, ends_at, paid_at) VALUES (?, ?, ?, ?, ?)");
      insertSubscription.run(id, "paid", clock + DAY, clock + 2 * DAY, clock);
      insertSubscription.run(id, "paid", clock - DAY, clock, clock - DAY);
      insertSubscription.run(id, "paid", clock, clock + DAY, clock + 5000);
      insertSubscription.run(id, "cancelled", clock, clock + DAY, clock);
      await expectStatus(await request("TTS", aAgain.accessToken), 403);
      insertSubscription.run(id, "paid", clock, clock + DAY, clock);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM promo_activations").get().n, 3);
      assert.ok(!db.prepare("SELECT code_hash FROM promo_codes").all().some((row) => row.code_hash === forever.code));
    } finally {
      db.close();
    }
    await expectStatus(await request("TTS", aAgain.accessToken), 200);
    assert.equal(cli("stats").payingUsers, 1);
    assert.equal(cli("users").length, 2);
    assert.equal(cli("paid")[0].login, "first@example.test");
    assert.ok(cli("events").some((event) => event.kind === "promo_repeat"));
  }, { raw: true, persist: true, now: () => clock, fetchImpl: (url, init) => {
    calls++;
    return paidResponse(url, init);
  } });
});

test("статистика берёт время с сервера, оценки из ответов модели и доступна только семье", async () => {
  let clock = 2 * DAY - 5_000;
  let turns = 0;
  const study = { lessonId: randomUUID(), moduleId: "bio", topicId: "topic-one", moduleTitle: "Биология", moduleTopicIds: ["topic-one", "topic-two"] };
  await withApp({ ...keys }, async (base, fetch, restart) => {
    const parent = await register(base, fetch, "stats@example.test");
    const student = await issueStudent(base, fetch, parent);
    const { id, tokens } = student;
    const bearer = auth(tokens.accessToken);
    const activity = (id, stop = false) => post(fetch, base, "student/activity", { activityId: id, stop, activeMs: 1e12 }, bearer);
    await expectStatus(await activity("activity-00000001"), 200);
    clock += 15_000;
    await expectStatus(await activity("activity-00000001", true), 200);
    clock += 100_000;
    await expectStatus(await activity("activity-00000001"), 200);
    await expectStatus(await activity("activity-00000002"), 200);
    clock += 30_000;
    await expectStatus(await activity("activity-00000002"), 200);
    const turn = (input) => post(fetch, base, "lesson", { topic, level: "confident", study, step: 1, verdict: "incorrect", ...input }, bearer);
    assert.equal((await readSse(await turn({ userText: "Свет" }))).done.step, 1);
    assert.equal((await readSse(await turn({ userText: "Неправильно", study: { ...study, topicId: "topic-two" } }))).done.done, false);
    await expectStatus(await post(fetch, base, "homework/turn", { task: "Задание", userText: "Мой ответ", attemptId: randomUUID() }, bearer), 200);
    await expectStatus(await post(fetch, base, "homework/turn", { task: "Задание", userText: "просто скажи ответ" }, bearer), 200);
    assert.equal(turns, 3);
    await restart();
    const studentRead = await fetch(`${base}/api/student/cabinet`, { headers: bearer }).then((response) => response.json());
    const parentRead = await fetch(`${base}/api/account/student?id=${id}`, { headers: auth(parent.accessToken) }).then((response) => response.json());
    assert.deepEqual(studentRead.stats, parentRead.stats);
    const stats = studentRead.stats;
    assert.deepEqual(stats.days.map(({ activeMs }) => activeMs), [30_000, 5_000]);
    assert.equal(stats.totals.activeMs, 35_000);
    assert.equal(stats.totals.correct, 1);
    assert.equal(stats.totals.incorrect, 1);
    assert.equal(stats.totals.homeworkChecks, 1);
    assert.equal(stats.totals.homeworkCorrect, 1);
    assert.equal(stats.homework[0].verdict, "correct");
    assert.equal(stats.modules[0].completed, 0);
    assert.deepEqual(stats.topics.map(({ id }) => id).sort(), []);
    assert.equal(stats.place.topicId, "topic-two");
    assert.equal(stats.place.step, 0);
    await expectStatus(await post(fetch, base, "account/student/delete", { id }, auth(parent.accessToken)), 200);
    await expectStatus(await fetch(`${base}/api/student/cabinet`, { headers: bearer }), 401);
  }, { raw: true, persist: true, now: () => clock, fetchImpl: (_url, init) => {
    const model = JSON.parse(init.body);
    if (model.stream) assert.doesNotMatch(JSON.stringify(model.messages), /Маша/);
    const number = turns++;
    const content = JSON.stringify({ say: "Ответ проверен", verdict: number === 1 ? "incorrect" : "correct", done: true });
    return model.stream ? new Response(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n${streamEnd}`)
      : Response.json({ choices: [{ finish_reason: "stop", message: { content } }] });
  } });
});

test("повтор проверки продлёнки после отключения и перезапуска тратит бюджет один раз", { timeout: 5_000 }, async () => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  let calls = 0;
  await withApp({ ...keys, HOMEWORK_DAILY_REQUESTS: "1" }, async (base, fetch, restart, { dataFile }) => {
    const parent = await register(base, fetch, "homework-repeat@example.test");
    const student = await issueStudent(base, fetch, parent);
    const headers = { "Content-Type": "application/json", ...auth(student.tokens.accessToken) };
    const body = { task: "Задание", userText: "Мой ответ", attemptId: randomUUID() };
    const turn = (input = body, signal) => fetch(`${base}/api/homework/turn`, { method: "POST", headers, body: JSON.stringify(input), signal });
    const controller = new AbortController();
    const disconnected = assert.rejects(turn(body, controller.signal), { name: "AbortError" });
    await entered.promise;
    await expectStatus(await turn(), 409);
    assert.equal(calls, 1);
    controller.abort();
    await disconnected;
    release.resolve();

    let result;
    for (let retry = 0; retry < 20; retry++) {
      const response = await turn();
      const payload = await response.json();
      if (response.status === 200) {
        result = payload;
        break;
      }
      assert.equal(response.status, 409);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(result?.say, "Ответ проверен");
    await restart();
    assert.deepEqual(await turn().then((res) => res.json()), result);
    await expectStatus(await turn({ ...body, userText: "Другой ответ" }), 409);
    await expectStatus(await turn({ ...body, attemptId: randomUUID() }), 429);
    const { stats } = await fetch(`${base}/api/student/cabinet`, { headers }).then((res) => res.json());
    assert.equal(stats.totals.homeworkChecks, 1);
    assert.equal(stats.totals.homeworkCorrect, 1);
    assert.equal(calls, 1);
    const db = openDatabase(dataFile);
    try {
      assert.equal(db.prepare("SELECT used FROM provider_daily WHERE bucket = 'HOMEWORK'").get().used, 1);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM homework_attempts").get().n, 1);
    } finally {
      db.close();
    }
  }, { raw: true, persist: true, fetchImpl: async (_url, { signal }) => {
    calls++;
    entered.resolve();
    await release.promise;
    assert.equal(signal.aborted, false);
    const content = JSON.stringify({ say: "Ответ проверен", verdict: "correct", done: true });
    return Response.json({ choices: [{ finish_reason: "stop", message: { content } }] });
  } });
});

test("параллельные устройства объединяют интервалы и сохраняют место актуального урока", { timeout: 5_000 }, async () => {
  let clock = 10 * DAY;
  let calls = 0;
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  await withApp({ ...keys, UNLIMITED_EMAILS:"parallel@example.test" }, async (base, fetch) => {
    const parent = await register(base, fetch, "parallel@example.test");
    const first = await issueStudent(base, fetch, parent);
    const other = await post(fetch, base, "account/student/session", { id: first.id }, auth(parent.accessToken)).then((res) => res.json());
    const devices = [auth(first.tokens.accessToken), auth(other.accessToken)];
    const heartbeat = (device, offset, stop = false) => {
      clock = 10 * DAY + offset;
      return post(fetch, base, "student/activity", { activityId: `activity-0000000${device}`, stop }, devices[device]);
    };
    for (const [device, offset, stop] of [[0, 0], [1, 5_000], [0, 15_000], [1, 20_000], [0, 25_000, true], [1, 28_000, true], [0, 31_000]]) {
      await expectStatus(await heartbeat(device, offset, stop), 200);
    }

    const lessonIds = [randomUUID(), randomUUID()];
    const turn = (device, userText = "") => post(fetch, base, "lesson", {
      topic, level: "confident", userText, study: { lessonId: lessonIds[device], moduleId: "m", topicId: `topic-${device}` },
    }, devices[device]);
    const old = turn(0).then(readSse);
    await started.promise;
    assert.equal((await readSse(await turn(1))).done.say, "Ответ 2");
    release.resolve();
    assert.equal((await old).done, undefined);
    assert.equal((await turn(0, "Свет")).status, 409);
    const { stats } = await fetch(`${base}/api/student/cabinet`, { headers: devices[0] }).then((res) => res.json());
    assert.equal(stats.totals.activeMs, 28_000);
    assert.equal(stats.totals.correct, 0);
    assert.equal(stats.place.topicId, "topic-1");
    assert.equal(stats.place.note, "Ответ 2");
  }, { raw: true, now: () => clock, fetchImpl: async () => {
    const call = ++calls;
    if (call === 1) {
      started.resolve();
      await release.promise;
    }
    const content = JSON.stringify({ say: `Ответ ${call}`, done: false, verdict: "correct" });
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n${streamEnd}`);
  } });
});

test("повторный запуск с тем же DATA_DIR сохраняет соль, вход, профиль и промодоступ", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "airf-volume-"));
  const env = { DATA_DIR: dir };
  const base = "http://test.local";
  let server = createApp({ env, mailContact });
  const fetch = (url, init) => requestInMemory(server, url, init);
  const close = async () => { server.close(); await server.drained; };
  try {
    const parent = await register(base, fetch, "volume@example.test");
    const { id } = await issueStudent(base, fetch, parent);
    const salt = readFileSync(path.join(dir, "salt"), "utf8").trim();
    const db = openDatabase(path.join(dir, "ledger.sqlite"));
    let code;
    try {
      ({ code } = createAccounts(db, salt, env).createPromo(30, 30, 1));
    } finally {
      db.close();
    }
    await expectStatus(await post(fetch, base, "account/promo", { code }, auth(parent.accessToken)), 200);
    await close();
    server = createApp({ env, mailContact });
    const existing = await loginAs(base, fetch, "volume@example.test");
    const { students, access } = await fetch(`${base}/api/account/cabinet`, { headers: auth(existing.accessToken) }).then((res) => res.json());
    assert.deepEqual(students.map((student) => student.id), [id]);
    assert.equal(access.promoActive, true);
    assert.equal(readFileSync(path.join(dir, "salt"), "utf8").trim(), salt);
  } finally {
    await close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("миграции сохраняют старые профили и импортируют место урока один раз", async () => {
  const hwid = "legacy-accounts-device";
  const enrollmentCode = "legacy-accounts-registration-secret";
  await withApp({ PROFILE_ENROLLMENT_CODES: JSON.stringify({ [hwid]: enrollmentCode }) }, async (base, fetch, restart, { dataFile }) => {
    const db = openDatabase(dataFile);
    try {
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM schema_migrations").get().n, migrations.length);
      assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE name = 'devices'").get());
    } finally {
      db.close();
    }
    const parent = await register(base, fetch, "migration@example.test");
    const device = { "X-Hwid": hwid };
    const legacy = await post(fetch, base, "parent/session", { pin: "6789", setup: true, enrollmentCode }, device).then((response) => response.json());
    const update = { id: "legacy", revision: 1, name: "Маша", profileId: "primary", grade: "2",
      place: { moduleId: "math", topicId: "count", step: 2 }, history: [{ topicId: "count", title: "Счёт", note: "Считаем" }] };
    await expectStatus(await post(fetch, base, "profiles", { profile: update }, { ...device, ...auth(legacy.token) }), 200);
    const headers = { ...device, ...auth(parent.accessToken) };
    await expectStatus(await post(fetch, base, "account/import", {}, headers), 403);
    const input = { legacyAuthorization: `Bearer ${legacy.token}`, students: [], ids: ["legacy"] };
    const first = await post(fetch, base, "account/import", input, headers).then((response) => response.json());
    await restart();
    const again = await post(fetch, base, "account/import", input, headers).then((response) => response.json());
    assert.deepEqual(again.students, first.students);
    assert.equal(first.transferred, 1);
    assert.equal(again.transferred, 0);
    assert.equal(again.skipped, 1);
    assert.equal(first.students.length, 1);
    const stats = await fetch(`${base}/api/account/student?id=${first.students[0].id}`, { headers }).then((res) => res.json());
    assert.equal(stats.stats.place.title, "Счёт");
    assert.equal(stats.stats.place.step, 2);
    assert.equal(stats.stats.totals.correct, 0);
  }, { raw: true, persist: true, legacy: hwid });
});

test("перенос учитывает удаления и дубликаты до границы 40/41, родитель выбирает профили", async () => {
  const hwid = "import-limit-desk";
  const enrollmentCode = "import-limit-test-enrollment";
  await withApp({ PROFILE_ENROLLMENT_CODES: JSON.stringify({ [hwid]: enrollmentCode }) }, async (base, fetch, _restart, { env }) => {
    const ledger = createLedger(":memory:", env.SERVER_SALT);
    const initial = Array.from({ length: 41 }, (_, index) => ({
      id: `id-${index}`, name: `Ученик ${index}`, profileId: "primary", updatedAt: 1,
    }));
    const file = path.join(env.DATA_DIR, "profiles.json");
    writeFileSync(file, JSON.stringify({ devices: { [ledger.deviceId(hwid)]: initial } }));
    ledger.close();
    const parent = await register(base, fetch, "import-limit@example.test");
    const device = { "X-Hwid": hwid };
    const { token } = await post(fetch, base, "parent/session", { pin: "6789", setup: true, enrollmentCode }, device).then((res) => res.json());
    const headers = { ...device, ...auth(parent.accessToken) };
    const local = { id: "local", name: "Локальная запись", profileId: "primary", updatedAt: 2 };
    const input = { legacyAuthorization: `Bearer ${token}`, deletedIds: ["id-0"],
      students: [...initial, ...initial, local, { ...initial[1], name: "Обновлённое имя", updatedAt: 2 }] };
    const request = (extra = {}) => post(fetch, base, "account/import", { ...input, ...extra }, headers);
    const preview = await request({ preview: true }).then((res) => res.json());
    assert.equal(preview.candidates.length, 41);
    assert.equal(preview.available, 40);
    assert.equal(preview.candidates.some(({ id }) => id === "id-0"), false);
    assert.equal(preview.candidates.find(({ id }) => id === "id-1").name, "Обновлённое имя");
    await expectStatus(await request(), 409);
    const freshPlan = await request({ preview: true }).then((res) => res.json());
    assert.equal(freshPlan.available, 40);
    const ids = preview.candidates.filter(({ id }) => id !== "id-2").map(({ id }) => id);
    const { students, transferred, skipped } = await request({ ids }).then((res) => res.json());
    assert.equal(transferred, 40);
    assert.equal(skipped, 1);
    assert.equal(students.length, 40);
    assert.ok(students.some(({ name }) => name === local.name));
    assert.ok(!students.some(({ name }) => ["Ученик 0", "Ученик 2"].includes(name)));
    const remaining = await request({ preview: true }).then((res) => res.json());
    assert.deepEqual(remaining.candidates.map(({ id }) => id), ["id-2"]);
    assert.equal(remaining.available, 0);
    assert.equal(remaining.alreadyImported, 40);
  }, { raw: true });
});

test("копии аккаунта исчезают из старых профилей и не импортируются другой семьёй", async () => {
  const hwid = "shared-legacy-desk";
  const enrollmentCode = "shared-desk-test-enrollment";
  await withApp({ PROFILE_ENROLLMENT_CODES: JSON.stringify({ [hwid]: enrollmentCode }) }, async (base, fetch, restart, { env }) => {
    const family = await register(base, fetch, "first@example.test");
    const { id } = await issueStudent(base, fetch, family, "Ученик первой семьи");
    const device = { "X-Hwid": hwid };
    const { token } = await post(fetch, base, "parent/session", { pin: "6789", setup: true, enrollmentCode }, device).then((res) => res.json());
    const file = path.join(env.DATA_DIR, "profiles.json");
    const data = JSON.parse(readFileSync(file, "utf8"));
    const [legacy] = Object.values(data.devices);
    const leaked = { id, name: "Ученик первой семьи", place: { topicId: "private" }, history: [{ note: "Личная реплика" }] };
    legacy.push(leaked, { ...leaked, id: randomUUID() });
    writeFileSync(file, JSON.stringify(data));
    await restart();

    const second = await register(base, fetch, "second@example.test");
    const legacyHeaders = { ...device, ...auth(token) };
    const { profiles } = await fetch(`${base}/api/profiles`, { headers: legacyHeaders }).then((res) => res.json());
    assert.deepEqual(profiles.map((profile) => profile.id), ["legacy"]);
    await expectStatus(await post(fetch, base, "profiles", { profile: leaked }, legacyHeaders), 400);
    const imported = await post(fetch, base, "account/import", { legacyAuthorization: `Bearer ${token}`, students: [leaked], ids: ["legacy"] },
      { ...device, ...auth(second.accessToken) }).then((res) => res.json());
    assert.deepEqual(imported.students.map((student) => student.name), ["Старый профиль"]);
    assert.doesNotMatch(JSON.stringify(profiles), /Личная реплика/);
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")),data);
  }, { raw: true, persist: true, legacy: hwid });
});

test("CORS отдаёт заголовок только настроенным источникам", async () => {
  const site = "https://desk.example.test";
  const tauri = "http://tauri.localhost";
  const outsider = "https://outside.example.test";
  await withApp({ CORS_ORIGIN: `${site}, ${tauri}` }, async (base, fetch) => {
    for (const method of ["GET", "OPTIONS"]) {
      for (const origin of [site, tauri, outsider, null]) {
        const response = await fetch(`${base}/api/health`, { method, headers: origin ? { Origin: origin } : {} });
        assert.equal(response.headers.get("Access-Control-Allow-Origin"), [site, tauri].includes(origin) ? origin : null);
        assert.equal(response.headers.get("Vary"), "Origin");
        await response.arrayBuffer();
      }
    }
  });
});

test("неизвестный BILLING_ENABLED останавливает запуск до открытия хранилища", () => {
  for (const value of ["treu", "TRUE", "0", "", " true ", null]) {
    assert.throws(() => createApp({ env: { BILLING_ENABLED: value } }), /BILLING_ENABLED.*true.*false/);
  }
});

test("health, доступ ученика и старый учёт используют один флаг биллинга", async () => {
  for (const value of [undefined, "false", "true"]) {
    await withApp({ BILLING_ENABLED: value }, async (base, fetch) => {
      const enabled = value === "true";
      const parent = await register(base, fetch, "billing-config@example.test");
      const student = await issueStudent(base, fetch, parent);
      const health = await fetch(`${base}/api/health`).then((res) => res.json());
      const ledger = await post(fetch, base, "billing", { hwid: "billing-config-device" }).then((res) => res.json());
      const { access } = await fetch(`${base}/api/student/cabinet`, { headers: auth(student.tokens.accessToken) }).then((res) => res.json());
      assert.equal(health.billingEnabled, enabled);
      assert.equal(ledger.enabled, enabled);
      assert.equal(access.enabled, enabled);
      assert.equal(access.allowed, true);
      assert.equal(access.billing.remainingMs,300000);
    }, { raw: true });
  }
});

test("выключенный биллинг требует сессию, бюджет сохраняется при подмене HWID", async () => {
  let calls = 0;
  await withApp({ ...keys, BILLING_ENABLED: undefined, TTS_RATE_PER_MIN: "1" }, async (base, fetch) => {
    await expectStatus(await paidRequest("TTS", fetch, base, "without-session"), 401);
    const parent = await register(base, fetch, "limits@example.test");
    const student = await issueStudent(base, fetch, parent);
    const request = (hwid) => post(fetch, base, "tts", { hwid, text: "Привет" }, auth(student.tokens.accessToken));
    await expectStatus(await request("first-device"), 200);
    await expectStatus(await request("forged-device"), 429);
    assert.equal(calls, 1);
  }, { raw: true, fetchImpl: (url, init) => {
    calls++;
    return paidResponse(url, init);
  } });
});

test("владелец управляет скидкой и доступом семьи при включённом биллинге", async () => {
  const key = randomUUID(), confirm = randomUUID();
  const admins = [{id:"tester",role:"promo",token:key,confirm}];
  await withApp({ ADMIN_OPERATORS: JSON.stringify(admins), PARENT_RATE_PER_MIN: "20", TRIAL_MINUTES:"0", BILLING_ENABLED: "true" }, async (base, fetch) => {
    const family = await register(base, fetch, "family@example.test");
    const owner = (await (await post(fetch,base,"admin/session",{},auth(key))).json()).session;
    const create = (kind, options = {}, token = owner) => post(fetch, base, "admin/promos",
      { kind, confirm, operation:randomUUID(), limit: 1, validDays: 3, ...options }, auth(token));
    const redeem = (code) => post(fetch, base, "account/promo", { code }, auth(family.accessToken));
    assert.equal((await create("free", {}, family.accessToken)).status, 403);
    assert.equal((await create("days")).status, 400);
    assert.equal((await create("discount", { percent: 110 })).status, 400);
    const operation = randomUUID();
    const coupon = await (await create("discount", { percent: 25, operation })).json();
    await expectStatus(await create("discount", { percent: 25, operation }),409);
    const access = await (await redeem(coupon.code)).json();
    assert.equal(access.allowed, false);
    assert.equal(access.discountPercent, 25);
    const disabled = await (await create("days", { days: 2 })).json();
    await expectStatus(await post(fetch, base, "admin/promos/disable", { id: disabled.id, operation:randomUUID(), confirm }, auth(owner)), 200);
    assert.equal((await redeem(disabled.code)).status, 422);
    const gift = await (await create("free")).json();
    assert.equal((await (await redeem(gift.code)).json()).allowed, true);
    const list = await (await fetch(base + "/api/admin/promos", { headers: auth(owner) })).json();
    assert.equal(list.activations.length, 2);
    assert.equal(list.codes.length, 3);
    assert.ok(!JSON.stringify(list).includes(gift.code));
  }, { raw: true });
});

test("итог требует нескольких верных ответов, для дошкольника порог ниже", async () => {
  const { reviewCompletion } = await import("./prompt.mjs");
  for (const [profile, step, verdict, expected] of [
    ["middle", 2, "correct", false], ["middle", 3, "correct", true],
    ["middle", 4, "incorrect", false], ["preschool", 2, "correct", true],
  ]) {
    const reply = { done: true, verdict, say: "Итог" };
    reviewCompletion(reply, { student: { profile_id: profile }, step, intent: "answer", userText: "Пример", topic });
    assert.equal(reply.done, expected);
  }
});

test("обновление T3 сохраняет старый бессрочный промокод и его активацию", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const dir = mkdtempSync(path.join(tmpdir(), "tutor-upgrade-"));
  const file = path.join(dir, "ledger.sqlite");
  let db = new DatabaseSync(file);
  try {
    db.exec("CREATE TABLE schema_migrations (version TEXT PRIMARY KEY)");
    for (const version of ["001-accounts.sql", "002-learning.sql", "003-study-concurrency.sql", "004-homework-attempts.sql"]) {
      db.exec(readFileSync(new URL("./migrations/" + version, import.meta.url), "utf8"));
      db.prepare("INSERT INTO schema_migrations VALUES (?)").run(version);
    }
    db.exec(`INSERT INTO users VALUES ('family','legacy@example.test','test','test',1);
      INSERT INTO promo_codes VALUES ('old','hash',1,2,1,NULL);
      INSERT INTO promo_activations VALUES ('old','family',1,NULL)`);
    db.close();
    db = openDatabase(file);
    const access = createAccounts(db, "test", {}, Date.now, true).entitlement("family");
    assert.equal(access.allowed, true);
    assert.equal(access.promoUntil, null);
    assert.equal(access.discountPercent, 0);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("семья продолжает практику на другом устройстве без зачёта непроверенного курса", async () => {
  let now = Date.now();
  await withApp({ ...keys, LESSON_RATE_PER_MIN: "6" }, async (base, fetch, restart) => {
    const family = await register(base, fetch, "continue@example.test");
    const child = await issueStudent(base, fetch, family, "Лёша");
    const headers = auth(child.tokens.accessToken);
    const study = { lessonId: randomUUID(), moduleId: "biology", topicId: "a", moduleTopicIds: ["a", "b"] };
    for (let i = 1; i <= 4; i++) {
      const answer = await readSse(await post(fetch, base, "lesson", {
        study, step: 999, level: "starter", topic, userText: "Мой пример", name: "Кто-то другой",
      }, headers));
      assert.equal(answer.done.step, i);
      assert.equal(answer.done.done, false);
    }
    const finished = await readSse(await post(fetch, base, "lesson", {
      study, plan: true, level: "starter", topic, userText: "Свет нужен для образования сахара",
    }, headers));
    assert.equal(finished.done.phase, "итог");
    assert.equal(finished.done.practiceFinished, true);
    assert.equal(finished.done.done, false);
    await restart();
    now += 15000;
    const second = await loginAs(base, fetch, "continue@example.test");
    const session = await (await post(fetch, base, "account/student/session", { id: child.id }, auth(second.accessToken))).json();
    const { stats } = await (await fetch(base + "/api/student/cabinet", { headers: auth(session.accessToken) })).json();
    assert.equal(stats.place.verified, 0);
    assert.equal(stats.place.topicId, "a");
    assert.equal(stats.modules[0].completed, 0);
    assert.equal(stats.place.phase, "итог");
    const next = await readSse(await post(fetch, base, "lesson", {
      study: { ...study, lessonId: randomUUID(), topicId: "b" }, step: 999, level: "starter", topic, userText: "",
    }, auth(session.accessToken)));
    assert.equal(next.done.step, 0);
    assert.equal(next.done.done, false);
  }, { raw: true, persist: true, now:()=>now, fetchImpl: async (_url, init) => {
    const prompt = JSON.parse(init.body).messages[0].content;
    assert.doesNotMatch(prompt, /Лёша/);
    assert.doesNotMatch(prompt, /Кто-то другой/);
    const content = JSON.stringify({ say: "Разобрали тему!", verdict: "correct", done: true });
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n${streamEnd}`);
  } });
});

test("совместимость теста 2: реплика для чата, доски и TTS очищается одинаково", async () => {
  const intro = "Верно, Роман! Отлично справился.";
  const sample = `Say "${intro}" Done: false The verdict: correct Phase: Вопрос`;
  assert.deepEqual(parseTutorJson(sample), { say: intro, done: false, verdict: "correct", phase: "вопросы" });
  const long = "Это законченное предложение. ".repeat(30).trim();
  const samples = [
    [JSON.stringify({ say: intro, done: false, verdict: "correct" }), intro],
    [JSON.stringify({ say: sample, done: false, verdict: "correct", phase: "вопросы" }), intro],
    [JSON.stringify({ say: intro + " The verdict: correct Phase: Вопрос", done: false, verdict: "ungraded" }), intro],
    [JSON.stringify({ say: long, done: false, verdict: "ungraded" }), long],
    [JSON.stringify({ done: false, verdict: "ungraded", say: "Повтори три слова: «давай играть»." }), "Повтори фразу: «давай играть»."],
  ];
  let pending;
  let spoken;
  await withApp({ DEEPSEEK_API_KEY: "test", YANDEX_API_KEY: "test", YANDEX_FOLDER_ID: "test",
    RATE_PER_MIN: "30" }, async (base, fetch) => {
    for (const [raw, expected] of samples) {
      pending = raw;
      const body = { hwid: "speech-test-2", topic, userText: "Мой ответ" };
      const sse = await readSse(await post(fetch, base, "lesson", body));
      assert.equal(sse.done.say, expected);
      assert.equal(sse.done.board.at(-1).text, expected);
      assert.deepEqual(sse.events.filter(e => e.event === "token").map(e => e.data.text), [expected]);
      assert.equal((await post(fetch, base, "tts", { ...body, text: raw })).status, 200);
      assert.equal(spoken, expected);
    }
    for (pending of ['{"say":"Верно, Ром', '{"done":false}', "The verdict: correct Phase: Вопрос"]) {
      const body = { hwid: "speech-test-2", topic, userText: "Мой ответ" };
      const sse = await readSse(await post(fetch, base, "lesson", body));
      assert.equal(sse.done.failed, true);
      assert.equal((await post(fetch, base, "tts", { ...body, text: pending })).status, 400);
    }
  }, { fetchImpl: async (url, init) => {
    if (String(url).includes("tts.api.cloud")) {
      spoken = JSON.parse(init.body).text;
      return Response.json({ result: { audioChunk: { data: "YXVkaW8=" } } });
    }
    assert.deepEqual(JSON.parse(init.body).response_format, { type: "json_object" });
    const deltas = [pending.slice(0, 3), pending.slice(3, 12), pending.slice(12)];
    return new Response(deltas.map(content => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`).join("") + streamEnd);
  } });
});

test("приглашение в игру, возражение и непонимание остаются в контексте задания", async () => {
  let calls = 0;
  await withApp({ DEEPSEEK_API_KEY: "test", RATE_PER_MIN: "30" }, async (base, fetch) => {
    const history = [{ role: "tutor", text: "Повтори за мной: «давай играть в игрушки»." }];
    const game = { title: "Договариваемся в игре", facts: ["Друга можно пригласить."], questions: ["Как пригласить друга?"] };
    const ask = async (userText, card = game) => {
      const result = await readSse(await post(fetch, base, "lesson", { hwid: "game-test-2", topic: card, history: history.slice(-8), userText }));
      history.push({ role: "user", text: userText }, { role: "tutor", text: result.done.say });
      return result.done.say;
    };
    assert.match(await ask("давай играть в игрушки"), /Верно/);
    assert.equal(calls, 1);
    for (const meta of ["ты же сама мне говоришь...", "что повторить?", "не понял"]) {
      assert.match(await ask(meta), /давай играть в игрушки/);
    }
    assert.equal(calls, 1);
    const first = await ask("Расскажи сказку", topic);
    const second = await ask("Расскажи сказку", topic);
    assert.notEqual(first, second);
    assert.match(second, /Зачем растению свет/);
    assert.equal(calls, 1);
  }, { fetchImpl: async () => {
    calls++;
    const content = JSON.stringify({ say: "Верно! Как пригласить друга?", done: false, verdict: "correct" });
    return new Response("data: " + JSON.stringify({ choices: [{ delta: { content } }] }) + "\n\n" + streamEnd);
  } });
});

test("запомненный вход в WebView2 и браузере, ротация, переход к ученику и выход", async () => {
  let now = 1000;
  await withApp({ ACCOUNT_REMEMBER_DAYS: "30", CORS_ORIGIN: "http://tauri.localhost" }, async (base, fetch, restart) => {
    const origin = "http://tauri.localhost";
    const headers = { Origin: origin, "X-Remember-Session": "new" };
    const login = "cookie@example.test";
    const short = await register(base, fetch, login);
    assert.equal(short.refreshUntil - short.issuedAt, 12 * 3600_000);
    await expectStatus(await post(fetch, base, "account/login", { login, password },
      { ...headers, Origin: "https://foreign.example" }), 403);
    const signed = await post(fetch, base, "account/login", { login, password }, headers);
    assert.equal(signed.status,403);
    assert.equal(signed.headers.has("set-cookie"),false);
    assert.equal(signed.headers.get("Access-Control-Allow-Credentials"), "true");
    const browser = (cookie, id) => ({ Origin: origin, Cookie: cookie.split(";")[0], "X-Remember-Session": id.split(".")[0] });
    const obsolete = browser("__Host-airf-refresh=" + short.refreshToken, short.accessToken);
    await expectStatus(await post(fetch,base,"account/refresh",{},obsolete),401);
    now += 2 * DAY;
    await restart();
    await expectStatus(await post(fetch, base, "account/refresh", {}, auth(short.refreshToken)), 401);
    const parent = await loginAs(base,fetch,login);
    const created = await post(fetch, base, "account/students", { name: "Роман", profileId: "primary" }, auth(parent.accessToken));
    const { student } = await created.json();
    const selected = await post(fetch, base, "account/student/session", { id: student.id }, { ...headers, ...auth(parent.accessToken) });
    assert.equal(selected.status, 201);
    const cookie = selected.headers.get("set-cookie");
    for (const attr of ["HttpOnly","Secure","SameSite=None","Partitioned","Max-Age=2592000"]) assert.ok(cookie.includes(attr));
    await expectStatus(await post(fetch, base, "account/refresh", {}, auth(parent.refreshToken)), 401);
    const child = await selected.json();
    assert.equal(child.refreshUntil, now + 30*DAY);
    await expectStatus(await fetch(base + "/api/account/cabinet", { headers: auth(child.accessToken) }), 403);
    const restored = await post(fetch, base, "account/refresh", {}, browser(selected.headers.get("set-cookie"), child.accessToken));
    assert.equal((await restored.json()).role, "student");
    const last = browser(restored.headers.get("set-cookie"), child.accessToken);
    const logout = await post(fetch, base, "account/logout", {}, last);
    assert.equal(logout.status, 200);
    assert.match(logout.headers.get("set-cookie"), /Max-Age=0/);
    await expectStatus(await post(fetch, base, "account/refresh", {}, last), 401);
  }, { raw: true, persist: true, now: () => now });
});

test("код из письма и код владельца меняют пароль и отзывают доступ семьи", async () => {
  let now = Date.now();
  let delivered, fail = false;
  const login = "restore@example.test";
  const replacement = "другой-тестовый-пароль";
  await withApp({ RESET_RATE_PER_MIN: "50", RESET_IP_RATE_PER_MIN: "50", AUTH_RATE_PER_MIN: "20",
    LOGIN_ENTRY_RATE_PER_MIN: "50", LOGIN_ENTRY_IP_RATE_PER_MIN: "50" }, async (base, fetch, restart, { env }) => {
    const parent = await register(base, fetch, login);
    const child = await issueStudent(base, fetch, parent);
    const request = login => post(fetch, base, "account/reset/request", { login });
    const confirm = (code, password = replacement) => post(fetch, base, "account/reset/confirm", { login, code, password });
    assert.deepEqual(await (await request("unknown@example.test")).json(), { ok: true });
    assert.equal(delivered, undefined);
    await expectStatus(await request("+79990001122"), 503);
    assert.deepEqual(await (await request(login)).json(), { ok: true });
    assert.equal(delivered.to, login);
    assert.match(delivered.code, /^\d{8}$/);
    await expectStatus(await confirm(delivered.code, "123"), 400);
    await expectStatus(await confirm("invalid"), 422);
    await restart();
    await expectStatus(await confirm(delivered.code), 200);
    await expectStatus(await confirm(delivered.code), 422);
    await expectStatus(await post(fetch, base, "account/login", { login, password }), 401);
    await expectStatus(await post(fetch, base, "account/login", { login, password: replacement }), 200);
    for (const tokens of [parent, child.tokens]) await expectStatus(await post(fetch, base, "account/refresh", {}, auth(tokens.refreshToken)), 401);
    fail = true;
    await expectStatus(await request(login), 200);
    await expectStatus(await confirm(delivered.code), 422);
    const admin = () => runAdmin(["reset-code", login], { ...env, RECOVERY_OPERATOR:"tester", RECOVERY_CHECK:"case-test" }).code;
    const locked = admin();
    for (let i = 0; i < 5; i++) await expectStatus(await confirm("bad"), 422);
    await expectStatus(await confirm(locked), 422);
    const code = admin();
    const tries = await Promise.all([confirm(code, password), confirm(code, password)]);
    assert.deepEqual(tries.map(r => r.status).sort(), [200, 422]);
    await expectStatus(await post(fetch, base, "account/login", { login, password }), 200);
    fail = false;
    await expectStatus(await request(login), 200);
    const expired = delivered.code;
    now += 15 * 60_000;
    await expectStatus(await confirm(expired), 422);
  }, { raw: true, persist: true, now: () => now, mailReset: async (to, code) => {
    delivered = { to, code };
    if (fail) throw new Error("mail transport unavailable");
  } });
  await withApp({}, async (base, fetch) => {
    const unavailable = await post(fetch, base, "account/reset/request", { login });
    assert.equal(unavailable.status, 503);
    assert.match((await unavailable.json()).error, /почты не настроена.*владельца/);
  }, { raw: true });
});

test("почтовый транспорт передаёт код локальной программе и обрабатывает отказ", async () => {
  const { resetMailer } = await import("./reset-mail.mjs");
  const dir = mkdtempSync(path.join(tmpdir(), "airf-mail-"));
  try {
    const tool = path.join(dir, "sendmail");
    const env = { RESET_SENDMAIL_PATH: tool, RESET_MAIL_FROM: "desk@example.test" };
    assert.equal(resetMailer({}), null);
    assert.equal(resetMailer({ ...env, RESET_MAIL_FROM: "desk@example.test\nBcc: x" }), null);
    const file = path.join(dir, "letter");
    writeFileSync(tool, `#!/bin/sh\ncat > "${file}"\n`, { mode: 0o700 });
    await resetMailer(env)("family@example.test", "12345678");
    const message = readFileSync(file, "utf8");
    assert.match(message, /^To: family@example\.test$/m);
    assert.match(message, /12345678.*15 минут/);
    writeFileSync(tool, "#!/bin/sh\nexit 1\n");
    await assert.rejects(resetMailer(env)("family@example.test", "12345678"), /не отправлено/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("режим урока задаёт профиль аккаунта, включая импортированные возрастные значения", async () => {
  const { lessonMode, classifyUtterance, adultInstruction } = await import("./dialogue.mjs");
  for (const [profile, grade, mode] of [
    ["preschool", "4-5", "play"], ["middle", "7", "school"], ["high", "11", "school"],
    ["university", "", "adult"], ["senior", "", "adult"], ["adult", "4-5", "adult"], ["primary", "32 года", "adult"],
  ]) {
    const student = { profile_id: profile, grade };
    assert.equal(lessonMode(student), mode);
    const [system, user] = buildMessages({ student, preschool: true, address: "ты", topic });
    assert.ok(system.content.includes("Режим " + mode));
    if (mode === "adult") {
      assert.match(user.content, /Обращение: вы/);
      assert.doesNotMatch(user.content, /Игровой формат|как настроение/);
      assert.match(system.content, /Исключи игры/);
    }
  }
  assert.equal(classifyUtterance("Давай играть", { title: "Игра" }, [], "adult"), "offtopic");
  assert.doesNotMatch(adultInstruction("Давайте поиграем!"), /игра/);
  assert.equal(adultInstruction("Как определяется теория игр?"), "Как определяется теория игр?");
});

test("экран сохраняет математический плюс, SpeechKit получает ударения, ё и контекст", async () => {
  const { prepareForSpeech: prep, stripStress } = await import("./speech-preprocess.mjs");
  const expected = "алфав+ит догов+ор звон+ит катал+ог кварт+ал килом+етр крас+ивее ср+едства т+орты щав+ель эксп+ерт числ+итель знамен+атель гипотен+уза перпендикул+яр прич+астие дееприч+астие";
  assert.equal(prep(stripStress(expected)), expected);
  assert.equal(prep("**Все ученики** еще раз найдут счет. Все понятно! Найдем, разберем."), "Все ученики ещё раз найдут счёт. Всё понятно! Найдём, разберём.");
  assert.equal(prep("Сколько стоит? Стоит у окна. Стоит проверить."), "Сколько ст+оит? Сто+ит у окна. Ст+оит проверить.");
  assert.equal(prep("Дверной замок. Рыцарский замок. Шёлковый атлас. Школьный атлас. Орган слуха. Музыкальный орган."),
    "Дверной зам+ок. Рыцарский з+амок. Шёлковый атл+ас. Школьный +атлас. +Орган слуха. Музыкальный орг+ан.");
  assert.equal(prep("атлас, орган, стоит, замок"), "атлас, орган, стоит, замок");
  assert.equal(prep("# №5: x², y³, 1%, 22%, 15%. т.е. т.к. и т.д. `код` [слово](https://example.test)"),
    "номер 5: x в квадрате, y в кубе, 1 процент, 22 процента, 15 процентов. то есть так как и так далее слово");
  assert.equal(prep("Факт.\n```js\nкод();\n```\nВопрос?"), "Факт. Вопрос?");
  const marked = "Алфав+ит sil<[300]> <[small]> 2 + 2";
  assert.equal(stripStress(marked), "Алфавит 2 + 2");
  assert.equal(parseTutorJson(JSON.stringify({ say: marked })).say, stripStress(marked));
});

test("H-03 · оборванный поток не публикует даже законченные фразы", async () => {
  const content = '{"done":false,"verdict":"ungraded","say":"Нашли знаменатель. Продолжим."';
  await withApp(keys, async (base, fetch) => {
    const sse = await readSse(await post(fetch, base, "lesson", { hwid: "first-phrase-device", topic, userText: "Начнём" }));
    assert.equal(sse.done.failed, true);
    assert.deepEqual(sse.events.map(e => e.event), ["done"]);
  }, { fetchImpl: () => new Response("data: " + JSON.stringify({ choices: [{ delta: { content } }] }) + "\n\n" + streamEnd) });
});

test("SpeechKit v3 собирает NDJSON, выбирает совместимую роль, LRU учитывает голос и длину", async () => {
  const { createSynthesizer } = await import("./speech.mjs");
  const synth = createSynthesizer();
  const requests = [];
  const mock = async (url, init) => {
    assert.ok(String(url).endsWith("/tts/v3/utteranceSynthesis"));
    assert.ok(init.headers.Authorization.startsWith("Api-Key "));
    assert.ok(init.headers["x-folder-id"]);
    const body = JSON.parse(init.body);
    assert.equal(body.outputAudioSpec.containerAudio.containerAudioType, "OGG_OPUS");
    requests.push(body);
    return new Response(["YQ==", "Yg=="].map(data => JSON.stringify({ result: { audioChunk: { data } } })).join("\r\n"));
  };
  for (const [mode, voice, role, speed] of [["play","marina","friendly",0.96], ["school","marina","friendly",1.02], ["adult","marina","neutral",1.07]]) {
    assert.equal((await synth(keys, "Каталог", mock, mode)).audio.toString(), "ab");
    assert.deepEqual(requests.at(-1).hints, [{ voice }, { role }, { speed }]);
    assert.equal(requests.at(-1).text, "Катал+ог");
    assert.equal((await synth(keys, "Каталог", mock, mode)).cached, true);
  }
  assert.equal(requests.length, 3);
  await synth({ ...keys, YANDEX_VOICE: "alena", YANDEX_TTS_VOICE: "jane" }, "Каталог", mock, "play");
  assert.deepEqual(requests.at(-1).hints, [{ voice: "alena" }, { speed: 0.96 }]);
  const long = "я".repeat(81);
  await synth(keys, long, mock);
  assert.equal((await synth(keys, long, mock)).cached, undefined);
  for (let i = 0; i < 300; i++) await synth(keys, "Вопрос " + i, mock);
  assert.equal((await synth(keys, "Каталог", mock)).cached, undefined);
  assert.equal((await synth(keys, "Вопрос 299", mock)).cached, true);
});

test("ошибка или обрыв NDJSON запускает v1, отмена исключает повторный синтез", async () => {
  const { createSynthesizer } = await import("./speech.mjs");
  const synth = createSynthesizer();
  for (const response of [new Response("", { status: 400 }), new Response('{"result":{"audioChunk":{"data":"!"}}}'), new Response('{"error":{}}')]) {
    const result = await synth(keys, "Начнём.", async (url, init) => {
      if (url.includes("/v3/")) return response;
      assert.ok(url.endsWith("/v1/tts:synthesize"));
      assert.equal(init.body.get("voice"), "marina");
      return new Response("v1 audio");
    }, "play");
    assert.equal(result.audio.toString(), "v1 audio");
  }
  const cancel = new AbortController();
  let calls = 0;
  await assert.rejects(synth(keys, "Отмена", async () => {
    calls++;
    cancel.abort();
    throw new Error("cancelled");
  }, "school", cancel.signal), { name: "AbortError" });
  assert.equal(calls, 1);
});

test("H-07 M-31 · только ученик остаётся в защищённой cookie после перезапуска", async () => {
  let clock = Date.now();
  await withApp({ ACCOUNT_REMEMBER_DAYS: "30" }, async (base, fetch, restart) => {
    const login = "native@example.test";
    const parent = await post(fetch, base, "account/register", { login, password, remember: true }).then(r => r.json());
    await verifyContact(base, fetch, login, parent);
    assert.equal(parent.refreshUntil, clock + 12 * 3600000);
    const { student } = await post(fetch, base, "account/students", { name: "Взрослый", profileId: "adult" }, auth(parent.accessToken)).then(r => r.json());
    const select = await post(fetch,base,"account/student/session",{id:student.id},
      {...auth(parent.accessToken),"X-Remember-Session":"new","Sec-Fetch-Site":"same-origin"});
    const child = await select.json();
    assert.equal(child.refreshUntil,clock+30*DAY);
    assert.equal(child.refreshToken,undefined);
    const marker = child.accessToken.split(".")[0];
    const headers = { Cookie: select.headers.get("set-cookie").split(";")[0],"Sec-Fetch-Site":"same-origin","X-Remember-Session":marker };
    clock += 3 * DAY;
    await restart();
    await expectStatus(await post(fetch, base, "account/refresh", {}, auth(parent.refreshToken)),401);
    const refreshed = await post(fetch, base, "account/refresh", {}, headers);
    assert.equal((await refreshed.json()).role,"student");
    const stale = await post(fetch, base, "account/logout", {}, headers);
    assert.equal(stale.status,401);
    assert.equal(stale.headers.has("set-cookie"),false);
    const signed = await post(fetch, base, "account/login", { login, password }, { "Sec-Fetch-Site": "same-origin", "X-Remember-Session": "new" });
    assert.equal(signed.status,403);
    assert.equal(signed.headers.has("set-cookie"),false);
    const cookie = select.headers.get("set-cookie");
    assert.ok(cookie.startsWith("__Host-airf-refresh=") && cookie.includes("; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age="));
    assert.ok(!cookie.includes("Partitioned"));
  }, { raw: true, persist: true, now: () => clock });
});

test("просьба подумать даёт минуту тишины без модели и оценки", async () => {
  await withApp(keys, async (base, fetch) => {
    for (const userText of ["Дайте мне подумать", "Подожди минутку", "Секунду!"]) {
      const reply = await readSse(await post(fetch, base, "lesson", { hwid: "thinking-device", topic, userText }));
      assert.equal(reply.done.pause, true);
      assert.equal(reply.done.quietMs, 60_000);
      assert.equal(reply.done.say, "Хорошо, подожду.");
    }
  });
});

test("поток на границах escape-последовательностей, служебных полей и вложенной обёртки", async () => {
  const { phraseStream } = await import("./lesson-stream.mjs");
  for (const [say, expected] of [
    ['Первая. Скажите: "Да!". reasoning_content: закрыто', 'Первая. Скажите: "Да!".'],
    ["Факт. Ещё вопрос? Done: false The verdict: correct", "Факт. Ещё вопрос?"],
    ['Say "Фраза." Done: false The verdict: correct', "Фраза."],
    ["sil<[300]> Цифра 2 + 2. Алфав+ит.", "Цифра 2 + 2. Алфавит."],
  ]) {
    const raw = JSON.stringify({ done: false, verdict: "ungraded", say }).replace("Первая", "Пе\\u0440вая");
    const phrases = [];
    const stream = phraseStream(text => phrases.push(text));
    assert.equal(phrases.length, 0);
    const final = parseTutorJson(raw).say;
    stream.finish(final);
    assert.equal(final, expected);
    assert.equal(phrases.join(" "), expected);
  }
});

test("учебный лист принимает только ограниченные блоки и исключает служебные поля из речи", () => {
  const choice = { type: "choice", prompt: "Выберите гласную", options: ["О", "К"] };
  const fill = { type: "fill", prompt: "Вставьте число", kind: "number" };
  const raw = JSON.stringify({ done: false, say: 'Выберите ответ. board: служебный текст', board: [
    { ...choice, correct: "О" }, { ...fill, reasoning: "скрыто" },
    { ...choice, options: ["А", " А "] }, { ...choice, options: Array(7).fill("А") },
    { ...fill, kind: "script" }, { ...choice, prompt: "verdict: correct" },
  ] });
  assert.deepEqual(parseTutorJson(raw), { done: false, say: "Выберите ответ.", phase: "", verdict: "ungraded", board: [choice] });
  assert.equal(parseTutorJson(JSON.stringify({ say: "Один шаг.", board: { ...choice } })).board, undefined);
});

test("задание с доски приходит только в done, модель видит букву и историю выбора", async () => {
  const choice = { type: "choice", prompt: "Какая буква гласная?", options: ["А", "Б"] };
  const fill = { type: "fill", prompt: "Вставьте пропущенную букву", kind: "letter" };
  const seen = [];
  await withApp({ DEEPSEEK_API_KEY: "test", RATE_PER_MIN: "20" }, async (base, fetch) => {
    const history = [];
    for (const answer of ["", "А", "О"]) {
      const sse = await readSse(await post(fetch, base, "lesson", { hwid: "worksheet-test", topic, history, userText: answer, plan: true }));
      assert.deepEqual(sse.events.filter(event => ["phrase", "token"].includes(event.event)).map(event => event.data.text),
        [sse.done.say, sse.done.say]);
      assert.deepEqual(sse.done.board.at(-1), answer ? fill : choice);
      if (answer) history.push({ role: "user", text: answer });
      history.push({ role: "tutor", text: sse.done.say, exercise: answer ? fill.prompt : choice.prompt });
    }
    assert.match(seen[0][0].content, /"type":"choice"/);
    assert.match(seen[1][1].content, /Задание на листе: Какая буква гласная\?/);
    assert.match(seen[1][1].content, /Новая реплика ученика: А/);
    assert.match(seen[2][1].content, /Ученик: А/);
    assert.match(seen[2][1].content, /Новая реплика ученика: О/);
  }, { fetchImpl: async (_url, init) => {
    seen.push(JSON.parse(init.body).messages);
    const content = JSON.stringify({ done: false, verdict: "ungraded", phase: "задания", say: ["Выберите букву.", "Теперь заполните пропуск.", "Проверим ответ."][seen.length - 1],
      board: [seen.length === 1 ? choice : fill] });
    const chunks = [...content].map(char => "data: " + JSON.stringify({ choices: [{ delta: { content: char } }] }) + "\n\n");
    return new Response(chunks.join("") + streamEnd);
  } });
});

test("STT проверяет контейнер, частоту, длину и передаёт LPCM и OGG/Opus без перекодирования", async () => {
  const calls = [];
  await withApp({ ...keys, STT_RATE_PER_MIN: "60" }, async (base, fetch) => {
    const request = (format, rate, body, mime = "application/octet-stream") => fetch(`${base}/api/stt`, {
      method: "POST", headers: { "X-Hwid": "format-test", "Content-Type": mime, "X-Audio-Format": format, ...(rate ? { "X-Sample-Rate": String(rate) } : {}) }, body,
    });
    for (const rate of [8000, 16000, 48000]) {
      const pcm = Buffer.alloc(rate / 5, 1);
      await expectStatus(await request("lpcm", rate, pcm), 200);
      const call = calls.at(-1);
      assert.equal(call.url.searchParams.get("format"), "lpcm");
      assert.equal(call.url.searchParams.get("sampleRateHertz"), String(rate));
      assert.deepEqual(call.body, pcm);
    }
    const opus = readFileSync(new URL("./fixtures/stt-silence.ogg", import.meta.url));
    assert.equal(opus.toString("ascii", 0, 4), "OggS");
    await expectStatus(await request("oggopus", undefined, opus, "audio/ogg;codecs=opus"), 200);
    const call = calls.at(-1);
    assert.equal(call.url.searchParams.get("format"), "oggopus");
    assert.equal(call.url.searchParams.has("sampleRateHertz"), false);
    assert.deepEqual(call.body, opus);
    const long = Buffer.from(opus);
    long.writeBigInt64LE(31n * 48000n, long.lastIndexOf("OggS") + 6);
    await expectStatus(await request("oggopus", undefined, long, "audio/ogg"), 415);
    for (const [format, mime, body] of [
      ["oggopus", "audio/ogg", "OggS"], ["wav", "audio/wav", "RIFF"], ["mp3", "audio/mpeg", "ID3 "],
      ["oggopus", "audio/webm", opus], ["lpcm", "application/octet-stream", opus], ["webm", "audio/webm", "0123"], ["lpcm", "audio/mp4", "0123"],
      ["lpcm", "application/octet-stream", "RIFF"], ["lpcm", "application/octet-stream", "0000ftyp"],
    ]) await expectStatus(await request(format, 16000, Buffer.from(body), mime), 415);
    for (const [rate, length] of [[44100, 320], [16000, 0], [16000, 1], [16000, 960002]]) {
      await expectStatus(await request("lpcm", rate, Buffer.alloc(length)), 400);
    }
    assert.equal(calls.length, 4);
    await expectStatus(await request("lpcm", 16000, Buffer.alloc(4)), 502);
  }, {
    fetchImpl: async (url, init) => {
      calls.push({ url, body: init.body });
      return calls.length <= 4 ? Response.json({ result: "" }) : new Response("", { status: 503 });
    },
  });
});

test("урок и продлёнка используют один адрес провайдера из окружения", async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url: String(url), body: JSON.parse(init.body) });
    const content = JSON.stringify({ say: "Какой первый шаг?", done: false, verdict: "ungraded" });
    if (JSON.parse(init.body).stream) {
      return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n${streamEnd}`);
    }
    return Response.json({ choices: [{ finish_reason: "stop", message: { content } }] });
  };
  await withApp({ DEEPSEEK_API_KEY: "test-key-not-real" }, async (base, fetch) => {
    await fetch(`${base}/api/lesson`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ hwid: "browser12345678", topic, userText: "Свет" }),
    });
    await post(fetch, base, "homework/turn", {
      hwid: "browser12345678", task: "Умножение", userText: "Я нарисовал группы", attemptId: randomUUID(),
    });
  }, { fetchImpl });
  assert.equal(seen.length, 2);
  assert.ok(seen.every((item) => item.url === "https://api.deepseek.com/chat/completions"));
  assert.ok(seen.every((item) => item.body.model === "test-model"));
  seen.length = 0;
  await withApp({
    DEEPSEEK_API_KEY: "test-key-not-real",
    DEEPSEEK_BASE_URL: "https://api.deepseek.com/v1/",
    DEEPSEEK_MODEL: "demo-model",
  }, async (base, fetch) => {
    await fetch(`${base}/api/lesson`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ hwid: "browser12345678", topic, userText: "Свет" }),
    });
    await post(fetch, base, "homework/turn", {
      hwid: "browser12345678", task: "Умножение", userText: "Я нарисовал группы", attemptId: randomUUID(),
    });
  }, { fetchImpl });
  assert.ok(seen.every((item) => item.url === "https://api.deepseek.com/v1/chat/completions"));
  assert.ok(seen.every((item) => item.body.model === "demo-model"));
});

test("продлёнка не подставляет ключ DeepSeek при выборе другого провайдера", async () => {
  const seen = [];
  await withApp({ MODEL_PROVIDER: "gigachat", GIGACHAT_AUTH_KEY: "test-key-not-real" }, async (base, fetch) => {
    const response = await post(fetch, base, "homework/turn", {
      hwid: "browser12345678", task: "Умножение", userText: "Я нарисовал группы", attemptId: randomUUID(),
    });
    assert.equal(response.status, 200);
  }, {
    fetchImpl: async (url, init) => {
      seen.push(String(url));
      if (String(url).includes("oauth")) return Response.json({ access_token: "token", expires_at: Date.now() + 600_000 });
      const content = JSON.stringify({ say: "Какой первый шаг?", done: false, verdict: "ungraded" });
      return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n${streamEnd}`);
    },
  });
  assert.equal(seen.some((url) => url.includes("api.deepseek.com")), false);
  assert.equal(seen.some((url) => url.includes("gigachat.devices.sberbank.ru")), true);
});

test("битый JSON и чужое фото не уходят провайдеру", async () => {
  let called = 0;
  await withApp({ DEEPSEEK_API_KEY: "test-key-not-real" }, async (base, fetch) => {
    const broken = await fetch(`${base}/api/billing`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{",
    });
    assert.equal(broken.status, 400);
    const svg = await post(fetch, base, "homework/photo", { hwid: "browser12345678", image: "data:image/svg+xml;base64,PHN2Zy8+" });
    assert.equal(svg.status, 400);
    const huge = "data:image/jpeg;base64," + "A".repeat(5_500_000);
    const oversized = await post(fetch, base, "homework/photo", { hwid: "browser12345678", image: huge });
    assert.equal(oversized.status, 413);
    assert.equal(called, 0);
  }, { fetchImpl: async () => { called += 1; return new Response("no"); } });
});

test("серверный ПИН блокируется после пяти ошибок", async () => {
  await withApp({ PARENT_RATE_PER_MIN: "30", PARENT_IP_RATE_PER_MIN: "30", PARENT_TOTAL_RATE_PER_MIN: "30" }, async (base, fetch) => {
    const device = { "X-Hwid": "pin-device-01" };
    assert.equal((await post(fetch, base, "parent/session", { pin: "1234", setup: true }, device)).status, 200);
    for (let index = 0; index < 5; index++) {
      assert.equal((await post(fetch, base, "parent/session", { pin: "0000" }, device)).status, 403);
    }
    const locked = await post(fetch, base, "parent/session", { pin: "1234" }, device);
    assert.equal(locked.status, 429);
    assert.match((await locked.json()).error, /Слишком много попыток/);
  }, { raw: true });
});

test("адрес клиента берётся из docker-прокси только для доверенного peer", () => {
  const db = openDatabase(":memory:");
  try {
    const limits = createLimits(db, { TRUST_LOCAL_PROXY: "true", TRUSTED_PROXY_IPS: "172.17.0.1" }, (value) => value);
    assert.equal(limits.clientIp({ socket: { remoteAddress: "172.17.0.1" }, headers: { "x-real-ip": "203.0.113.5" } }), "203.0.113.5");
    assert.equal(limits.clientIp({ socket: { remoteAddress: "198.51.100.8" }, headers: { "x-real-ip": "203.0.113.5" } }), "198.51.100.8");
  } finally {
    db.close();
  }
});

test("сброс пароля не чаще раза в минуту и восьми писем в сутки", async () => {
  let now = Date.now();
  let sent = 0;
  await withApp({
    RESET_RATE_PER_MIN: "30", RESET_IP_RATE_PER_MIN: "30", RESET_TOTAL_RATE_PER_MIN: "30",
    LOGIN_ENTRY_RATE_PER_MIN: "30", LOGIN_ENTRY_IP_RATE_PER_MIN: "30", LOGIN_ENTRY_TOTAL_RATE_PER_MIN: "30",
  }, async (base, fetch) => {
    const login = "limit-reset@example.test";
    await register(base, fetch, login);
    const request = () => post(fetch, base, "account/reset/request", { login });
    assert.equal((await request()).status, 200);
    assert.equal(sent, 1);
    assert.equal((await request()).status, 200);
    assert.equal(sent, 1);
    now += 61_000;
    assert.equal((await request()).status, 200);
    assert.equal(sent, 2);
    while (sent < 8) {
      now += 61_000;
      assert.equal((await request()).status, 200);
    }
    assert.equal(sent, 8);
    now += 61_000;
    assert.equal((await request()).status, 200);
    assert.equal(sent, 8);
  }, { raw: true, now: () => now, mailReset: async () => { sent += 1; } });
});

test("разбор docx ограничивает размер и отклоняет DTD", async () => {
  const { spawnSync } = await import("node:child_process");
  const script = new URL("./program-docx.py", import.meta.url).pathname;
  const { openSync, closeSync } = await import("node:fs");
  const directory = mkdtempSync(path.join(tmpdir(), "docx-stdin-"));
  const stdin = path.join(directory, "input");
  function python(args, input) {
    writeFileSync(stdin, input);
    const fd = openSync(stdin, "r");
    try {
      return spawnSync("python3", args, { stdio: [fd, "pipe", "pipe"], timeout: 10_000 });
    } finally {
      closeSync(fd);
    }
  }
  const pack = xml => python(["-c", "import io,sys,zipfile; b=io.BytesIO();\nwith zipfile.ZipFile(b,'w') as z: z.writestr('word/document.xml', sys.stdin.buffer.read())\nsys.stdout.buffer.write(b.getvalue())"], xml).stdout;
  const run = buffer => python([script], buffer);
  try {
    const ok = run(pack("<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:p><w:r><w:t>Тема один</w:t></w:r></w:p></w:document>"));
    assert.equal(ok.status, 0, ok.stderr.toString());
    assert.match(ok.stdout.toString(), /Тема один/);
    const bad = run(pack("<!DOCTYPE foo [<!ENTITY x \"y\">]><w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"/>"));
    assert.notEqual(bad.status, 0);
    assert.notEqual(run(Buffer.alloc(20_000_001, 1)).status, 0);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("пауза требует законченной просьбы, а повторение слов остаётся ответом", async () => {
  const { classifyUtterance, thinkingPause } = await import("./dialogue.mjs");
  for (const text of ["подожди", "подож", "мама подожди меня", "герой устал", "грустно ли ему", "не нужна пауза"]) {
    assert.equal(classifyUtterance(text), "answer", text);
  }
  for (const text of ["Пауза!", "Отойти", "Можно мне выйти?", "Мне плохо", "Можно в туалет?"]) {
    assert.equal(classifyUtterance(text), "pause", text);
    assert.equal(thinkingPause(text), false, text);
  }
  assert.equal(classifyUtterance("Пауза", {}, [{role: "tutor", text: "Повтори «пауза»"}]), "answer");
});

test("игровой промпт задаёт мягкий тон и выбор картинкой только дошкольнику", async () => {
  const { systemPrompt } = await import("./prompt.mjs");
  const play = systemPrompt({ profile_id: "preschool" });
  assert.match(play, /Приглашай попробовать вместе/);
  assert.match(play, /Запрещены.*слушай только меня.*скажи одно слово/);
  assert.match(play, /"icons":/);
  for (const grade of ["5", "взрослый"]) assert.doesNotMatch(systemPrompt({ grade }), /"icons":|слушай только меня/);
  assert.match(systemPrompt({ grade: "взрослый" }), /Деловой тон/);
});

test("H-06 M-24 · заказ, подмена, дубли, сверка, возврат, отмена и разграничение операторов", async () => {
  const confirm = randomUUID(), credential = randomUUID();
  const env = {
    ADMIN_OPERATORS: JSON.stringify([{id:"cashier",role:"payment",token:credential,confirm}]),
    BILLING_ENABLED:"true", YOOKASSA_ENABLED:"true", YOOKASSA_SHOP_ID:"123456",
    YOOKASSA_SECRET_KEY:"test_"+randomUUID(), YOOKASSA_RETURN_URL:"https://school.example.test/",
  };
  let payment, refund, created = 0, dropReply = false;
  const provider = async (url, init) => {
    assert.ok(url.startsWith("https://api.yookassa.ru/v3/"));
    assert.equal(init.redirect,"error");
    if (init.method === "POST") {
      const body = JSON.parse(init.body);
      if (url.endsWith("/payments")) {
        assert.equal(body.amount.currency,"RUB");
        assert.equal(body.amount.value,"990.00");
        assert.equal(init.headers["Idempotence-Key"], body.metadata.order);
        if (body.metadata.order === payment?.metadata.order) return Response.json(payment);
        created++;
        payment = { id:randomUUID(), amount:body.amount, metadata:body.metadata,
          recipient:{account_id:"123456"}, status:"pending",paid:false,test:true,
          confirmation:{confirmation_url:"https://yookassa.ru/checkout"} };
        if (dropReply) throw new Error("transport");
      } else if (url.endsWith("/refunds")) {
        refund = { id:randomUUID(),status:"succeeded",...body };
      } else if (url.endsWith("/cancel")) payment.status="canceled";
      else throw new Error();
    }
    return Response.json(url.includes("/refunds") ? refund : payment);
  };
  await withApp(env,async(base,fetch,restart,{dataFile})=>{
    const family = await register(base,fetch,"bill@example.test");
    await expectStatus(await post(fetch,base,"account/subscription-request",{},auth(family.accessToken)),403);
    const headers = auth(family.accessToken);
    const checkout = operation => post(fetch,base,"account/checkout",{plan:"standard",operation},headers);
    const operation = randomUUID();
    const res = await checkout(operation);
    await expectStatus(res,200);
    const order = payment.metadata.order;
    assert.equal((await (await checkout(operation)).json()).order,order);
    assert.equal(created,1);
    const other = await register(base,fetch,"second-payer@example.test");
    const status = (login=headers) => post(fetch,base,"account/payment/status",{order},login);
    await expectStatus(await status(auth(other.accessToken)),404);
    const webhook = (event="payment.succeeded",object=payment) => post(fetch,base,"payments/webhook",{event,object});
    const paid = async () => (await (await fetch(base+"/api/account/cabinet",{headers})).json()).access.paid;
    await expectStatus(await webhook("payment.succeeded",{...payment,status:"succeeded",paid:true}),200);
    assert.equal(await paid(),false);
    Object.assign(payment,{status:"succeeded",paid:true});
    for (const patch of [{amount:{currency:"USD",value:"990.00"}},{amount:{currency:"RUB",value:"1.00"}},
      {recipient:{account_id:"bad"}},{test:false},{metadata:{order,owner:"other"}}]) {
      const valid = payment;
      payment = {...valid,...patch};
      await expectStatus(await webhook(),502);
      payment = valid;
    }
    await Promise.all([webhook(),webhook()]);
    await restart();
    assert.equal(await paid(),true);
    const db = openDatabase(dataFile);
    try {
      assert.equal(db.prepare("SELECT count(*) n FROM subscriptions WHERE order_id=?").get(order).n,1);
    } finally { db.close(); }
    const session = (await (await post(fetch,base,"admin/session",{},auth(credential))).json()).session;
    const manage = (action,order) => post(fetch,base,"admin/payments/"+action,{confirm,operation:randomUUID(),order},auth(session));
    await expectStatus(await fetch(base+"/api/admin/promos",{headers:auth(session)}),403);
    await expectStatus(await manage("refund",order),200);
    await expectStatus(await webhook("refund.succeeded",refund),200);
    await expectStatus(await webhook(),200);
    assert.equal(await paid(),false);
    const second = await checkout(randomUUID());
    await expectStatus(second,200);
    payment.status="waiting_for_capture";
    assert.equal((await (await manage("cancel",payment.metadata.order)).json()).state,"canceled");
    await webhook();
    assert.equal(await paid(),false);
    dropReply = true;
    await expectStatus(await checkout(randomUUID()),502);
    const lost = payment.metadata.order;
    await restart();
    const resume = login => post(fetch,base,"account/checkout",{order:lost},login);
    await expectStatus(await resume(auth(other.accessToken)),404);
    assert.equal((await (await resume(headers)).json()).order,lost);
    assert.equal(created,3);
    await expectStatus(await checkout(randomUUID()),502);
    Object.assign(payment,{status:"succeeded",paid:true});
    await expectStatus(await webhook("payment.succeeded",{...payment,id:randomUUID()}),502);
    assert.equal(await paid(),false);
    await expectStatus(await webhook(),200);
    assert.equal(await paid(),true);
    assert.equal(created,4);
  },{raw:true,persist:true,paymentTransport:provider});
});

test("H-06 · по умолчанию оплата выключена, запрос провайдеру исключён",async()=>{
  let calls = 0;
  await withApp({},async(base,fetch)=>{
    const parent = await register(base,fetch,"nocharge@example.test");
    await expectStatus(await post(fetch,base,"account/checkout",{operation:randomUUID(),plan:"standard"},auth(parent.accessToken)),503);
    assert.equal(calls,0);
  },{fetchImpl:async()=>{calls++; throw new Error();}});
});

test("K-01 H-01 H-03 L-06 · прямые профили, имя и рассуждения не попадают в вывод и сохранённые результаты", async () => {
  const marker = "Неразглашаемый", secretThought = "internal-only-lesson";
  const logs = [], routes = [];
  const env = {...keys, DEEPSEEK_MODEL:"quick", DEEPSEEK_HOMEWORK_MODEL:"thorough",DEEPSEEK_BASE_URL:" "};
  const fetchImpl = async (url,init) => {
    const body = JSON.parse(init.body);
    assert.equal(init.redirect,"error");
    assert.ok(!JSON.stringify(body).includes(marker));
    assert.ok(!JSON.stringify(body).includes(secretThought));
    if (url.includes("tts.api.cloud.yandex.net")) {
      routes.push("speech");
      return new Response(JSON.stringify({result:{audioChunk:{data:"AQID"}}}));
    }
    assert.equal(url,"https://api.deepseek.com/chat/completions");
    routes.push(body.model);
    assert.equal(body.thinking.type, body.stream ? "disabled" : "enabled");
    const content = JSON.stringify({say:"Попробуем ещё.",done:false,verdict:"ungraded"});
    if (body.stream) return new Response("data: "+JSON.stringify({choices:[{delta:{reasoning_content:secretThought,content}}]})+"\n\n"+streamEnd);
    return Response.json({choices:[{message:{content,reasoning_content:secretThought},finish_reason:"stop"}]});
  };
  await withApp(env,async(base,fetch,_restart,{dataFile})=>{
    const parent = await register(base,fetch,"privacy@example.test");
    const child = await issueStudent(base,fetch,parent,marker);
    const headers = auth(child.tokens.accessToken);
    const body = { topic,level:"starter",study:{moduleId:"biology",lessonId:randomUUID(),topicId:"leaf"},userText:marker };
    const result = await readSse(await post(fetch,base,"lesson",body,headers));
    assert.ok(result.done && !result.done.failed && !result.text.includes(secretThought));
    const hw = await post(fetch,base,"homework/turn",{task:marker,userText:"Почему?",attemptId:randomUUID()},headers);
    assert.equal(hw.status,200);
    assert.ok(!(await hw.text()).includes(secretThought));
    await expectStatus(await post(fetch,base,"tts",{text:marker+" "+result.done.say},headers),200);
    await expectStatus(await post(fetch,base,"tts",{text:"reasoning_content: "+secretThought},headers),422);
    assert.deepEqual(routes,["quick","thorough","speech"]);
    const db = openDatabase(dataFile);
    try {
      for (const [table,column] of [["lesson_progress","history"],["lesson_turns","response"],["homework_attempts","result"]]) {
        const rows = db.prepare("SELECT "+column+" FROM "+table).all();
        assert.equal(rows.length,1);
        assert.ok(!JSON.stringify(rows).includes(secretThought));
      }
    } finally {db.close();}
    assert.ok(logs.length >= 3);
    assert.ok(!JSON.stringify(logs).includes(marker) && !JSON.stringify(logs).includes(secretThought));
  },{persist:true,raw:true,fetchImpl,log:(...args)=>logs.push(args)});
});

test("M-15 M-16 · ответы 400, 413, 415 и 422 доходят по HTTP, сервис отвечает после отказа", async () => {
  await withApp({},async(base,fetch)=>{
    const url = base+"/api/account/register";
    const submit = (body,type) => fetch(url,{method:"POST",body,headers:{"Content-Type":type}});
    await expectStatus(await submit("{","application/json"),400);
    await expectStatus(await submit("x".repeat(9000),"application/json"),413);
    await expectStatus(await submit("{}","text/plain"),415);
    await expectStatus(await post(fetch,base,"account/register",{x:Array(1001).fill(1)}),422);
    await expectStatus(await fetch(base+"/api/health"),200);
  },{raw:true});
});

test("M-19 · личность проверяет оператор, до подтверждения создание ученика запрещено",async()=>{
  const login = "confirm@example.test";
  await withApp({},async(base,fetch,_restart,{env})=>{
    const parent = await (await post(fetch,base,"account/register",{login,password})).json();
    const headers = auth(parent.accessToken);
    const add = () => post(fetch,base,"account/students",{name:"Аня",profileId:"middle"},headers);
    await expectStatus(await add(),403);
    const issue = extra => runAdmin(["contact-code",login],{...env,...extra});
    assert.throws(()=>issue({}),/оператор/);
    const {code} = issue({RECOVERY_OPERATOR:"mock",RECOVERY_CHECK:"verified-case"});
    await expectStatus(await post(fetch,base,"account/contact/confirm",{code},headers),200);
    await expectStatus(await add(),201);
    await expectStatus(await post(fetch,base,"account/contact/confirm",{code},headers),422);
  },{raw:true,persist:true});
});

test("M-14 · резерв каждой версии синтеза, повтор и исчерпание бюджета",async()=>{
  for (const maximum of [1,2]) {
    let calls = 0;
    await withApp({...keys,TTS_DAILY_REQUESTS:String(maximum)},async(base,fetch,restart,{dataFile})=>{
      await expectStatus(await paidRequest("TTS",fetch,base,"budget-device-1"),maximum === 1 ? 502 : 200);
      assert.equal(calls,maximum);
      await expectStatus(await paidRequest("TTS",fetch,base,"budget-device-1"),429);
      const db = openDatabase(dataFile);
      try {
        const jobs = db.prepare("SELECT state,units,calls FROM provider_jobs ORDER BY rowid").all();
        assert.equal(jobs.length,maximum);
        assert.equal(jobs[0].state,"retry_unknown");
        assert.ok(jobs.every(row=>row.calls === 1 && row.units > 0));
        if (maximum === 2) assert.equal(jobs[1].state,"measured");
      } finally { db.close(); }
    }, { persist:true,fetchImpl:async()=>{
      calls++;
      return calls === 1 ? new Response("",{status:503}) : new Response("mock-audio");
    }});
  }
});

test("H-14 M-09 M-10 M-11 M-37 · зачёт только по четырём разным заданиям сервера",async()=>{
  let modelCalls = 0;
  await withApp({LESSON_RATE_PER_MIN:"20",RATE_MIN_GAP_MS:"0"}, async(base,fetch,restart)=>{
    const study = {lessonId:randomUUID(),moduleId:"demo-math-7",topicId:"solve",moduleTitle:"Подмена"};
    const request = (userText,prev,turnId=randomUUID(),level="starter") => ({
      study,hwid:"course-device-001",topic,level,turnId,userText,expectedVersion:prev?.version,exerciseId:prev?.exerciseId,
    });
    const turn = async body=>{
      const response = await post(fetch,base,"lesson",body);
      assert.equal(response.status,200);
      const {done} = await readSse(response);
      assert.equal(done.verified,true);
      return done;
    };
    const empty = request("");
    const outline = await post(fetch,base,"lesson",{...empty,study:{...study,moduleId:"other"},topic:{title:"Тема",facts:[" "]}});
    assert.equal(outline.status,200);
    assert.notEqual((await readSse(outline)).done.verified,true);
    const start = await turn(empty);
    assert.equal(start.step,0);
    const first = request("6",start);
    const next = await turn(first);
    assert.equal(next.step,1);
    assert.notEqual(start.exerciseId,next.exerciseId);
    await restart();
    assert.equal((await turn(first)).exerciseId,next.exerciseId);
    await expectStatus(await post(fetch,base,"lesson",request("6",start)),409);
    const hint = await turn(request("Подскажи",next));
    assert.equal(hint.step,1);
    const partial = await turn(request("8 или 9",hint));
    assert.equal(partial.step,1);
    const answer = await turn(request("8",partial));
    assert.equal(answer.step,2);
    const x = await turn(request("4",answer));
    assert.equal(x.done,false);
    const last = await turn(request("14",x));
    assert.equal(last.done,true);
    assert.equal(last.step,4);
    assert.equal((await turn(request("",undefined,randomUUID(),"advanced"))).step,0);
    assert.equal(modelCalls,0);
  }, {persist:true,fetchImpl:async()=>{modelCalls++; throw new Error("unexpected model");}});
});

const outlineContext = { subject: "Речевое развитие", level: "ДО, 4–5 лет", chapter: "Раздел", section: "Темы",
  module: "Речевое развитие" };
const outlineTopic = { title: "Названия предметов и их свойств", goals: ["Названия предметов и их свойств"],
  facts: [], questions: ["Какую мысль темы «Названия предметов и их свойств» можешь сказать своими словами?"] };

async function lessonPrompt(topic, context, reply = '{"done":false,"verdict":"correct","phase":"объяснение","say":"Посмотри на мяч. Какой он?"}') {
  const seen = [];
  let done;
  await withApp({ DEEPSEEK_API_KEY: "test-key-not-real", LESSON_RATE_PER_MIN: "20" }, async (base, fetch) => {
    const response = await post(fetch, base, "lesson", {
      hwid: "outlinedevice01", level: "starter", topic, context, userText: "Мяч круглый", plan: true,
      study: { lessonId: randomUUID(), moduleId: "src-329", topicId: "abc123", moduleTitle: "Речевое развитие" },
    });
    assert.equal(response.status, 200);
    done = (await readSse(response)).done;
  }, {
    fetchImpl: async (url, init) => {
      assert.match(url, /deepseek/);
      seen.push(JSON.parse(init.body).messages);
      const chunk = JSON.stringify({ choices: [{ delta: { content: reply } }] });
      return new Response(`data: ${chunk}\n\n${streamEnd}`, { status: 200 });
    },
  });
  assert.equal(seen.length, 1);
  return { system: seen[0][0].content, user: seen[0][1].content, done };
}

test("тест 12 · тема оглавления без фактов открывает урок без прикреплённого учебника", async () => {
  const { system, user, done } = await lessonPrompt(outlineTopic, outlineContext);
  assert.equal(done.demo, false);
  assert.equal(done.failed, undefined);
  assert.equal(done.step, 0, "без материала ответ не засчитывается");
  assert.equal(done.stepLabel, "Практика без зачёта");
  assert.match(done.say, /мяч/i);
  assert.match(system, /по одной теме программы из карточки/);
  assert.doesNotMatch(system, /укажи на один факт карточки/);
  assert.match(user, /Режим: урок по теме программы без прикреплённого учебника\./);
  assert.match(user, /Не отказывай в уроке/);
  assert.match(user, /Не ссылайся на страницы, параграфы, номера упражнений/);
  assert.match(user, /предмет или область «Речевое развитие», класс или возраст «ДО, 4–5 лет»/);
  assert.doesNotMatch(user, /раздел «Раздел»|подраздел «Темы»/);
  assert.doesNotMatch(user, /Режим: карточка с прикреплённым материалом/);
  assert.match(user, /"facts":\[\]/);
});

test("тест 12 · с фактами урок строго опирается на прикреплённый материал", async () => {
  const card = { ...outlineTopic, facts: ["Предметы называют словами: мяч, кукла, чашка.", "У предмета есть свойства: цвет, форма, размер."] };
  const { system, user, done } = await lessonPrompt(card, outlineContext);
  assert.equal(done.step, 1, "ответ по материалу засчитывается в практике");
  assert.match(system, /Веди урок только по переданной карточке одной темы/);
  assert.match(user, /Режим: карточка с прикреплённым материалом\./);
  assert.match(user, /Опирайся только на факты карточки/);
  assert.doesNotMatch(user, /без прикреплённого учебника|Место темы в программе/);
  assert.match(user, /мяч, кукла, чашка/);
});

test("тест 12 · контекст урока проверяется по схеме", async () => {
  await withApp({}, async (base, fetch) => {
    for (const context of [[], { subject: 1 }, { extra: "x" }, { subject: "x".repeat(241) }]) {
      await expectStatus(await post(fetch, base, "lesson", { hwid: "outlinedevice02", topic: outlineTopic, context, userText: "" }), 422);
    }
    const response = await post(fetch, base, "lesson", { hwid: "outlinedevice02", topic: outlineTopic, context: outlineContext, userText: "" });
    assert.equal(response.status, 200);
    assert.equal((await readSse(response)).done.demo, true);
  });
});

function topicsOf(module) {
  return module.chapters.flatMap(chapter => chapter.paragraphs.flatMap(paragraph => paragraph.topics));
}

function withinLimits(module) {
  assert.ok(validModule(module));
  for (const topic of topicsOf(module)) {
    assert.ok(topic.facts.length <= 6 && topic.goals.length <= 4);
    for (const line of [...topic.facts, ...topic.goals]) assert.ok(line.length <= 240 && line.trim() === line && line, line);
  }
}

for (const [id, title, fact, task] of [
  ["src-1", "1.2 Фонетика", "Звуки речи.", "Игра-соревнование «Кто запомнит больше слов с заданным звуком при прослушивании стихотворения»."],
  ["src-70", "1.1 Мифы народов России и мира", "Понятие о мифе.", "Определять и формулировать тему и основную мысль прочитанных мифов."],
  ["src-65", "1.1 Богатство и выразительность русского языка. Лингвистика как наука о языке", "Язык как знаковая система.", ""],
]) {
  test(`тест 12 · содержание темы из PDF ${id} без выхода за лимиты`, async () => {
    const row = catalog.find(item => item.id === id);
    const bytes = readFileSync(new URL(id + ".pdf", programFixtures));
    await withApp({}, async (base, fetch) => {
      const response = await post(fetch, base, "modules/parse", { ...row, title: row.subject });
      assert.equal(response.status, 200);
      const { module } = await response.json();
      withinLimits(module);
      const topics = topicsOf(module);
      const filled = topics.filter(topic => topic.facts.length);
      assert.ok(filled.length >= topics.length - 1, `${filled.length} из ${topics.length}`);
      assert.match(module.sourceNote, new RegExp(`Содержание из файла добавлено к темам: ${filled.length} из ${topics.length}`));
      assert.match(module.sourceNote, /Файл с edsoo\.ru\./);
      const topic = topics.find(item => item.title === title);
      assert.ok(topic.facts.includes(fact), JSON.stringify(topic.facts));
      if (task) assert.ok(topic.goals.includes(task), JSON.stringify(topic.goals));
      for (const goal of topic.goals.slice(1)) assert.match(goal, /^[А-ЯЁ«].*[.!?»)]$/);
    }, { fetchImpl: async () => new Response(bytes, { headers: { "Content-Type": "application/pdf" } }) });
  });
}

test("тест 12 · DOCX ФОП ДО: содержание образовательной деятельности берётся только из файла", async () => {
  const bytes = readFileSync(new URL("fop.docx", programFixtures));
  const text = await programText({ bytes, pdf: false });
  const source = text.replace(/\s+/g, " ");
  for (const id of ["src-327", "src-328", "src-329"]) {
    const module = moduleFromOutline({ ...catalog.find(r => r.id === id), preschool: true }, text);
    withinLimits(module);
    assert.match(module.sourceNote, /Задачи из документа по ФОП ДО/);
    const topics = topicsOf(module);
    assert.ok(topics.filter(topic => topic.facts.length).length >= topics.length / 2);
    for (const fact of topics.flatMap(topic => topic.facts)) {
      assert.ok(source.includes(fact.replace(/…$/, "").replace(/\.$/, "").slice(0, 120)), fact);
    }
  }
  const speech = topicsOf(moduleFromOutline({ ...catalog.find(r => r.id === "src-329"), preschool: true }, text));
  const sounds = speech.find(topic => /различать на слух и называть слова с определенным звуком/.test(topic.title));
  assert.ok(sounds.facts.some(fact => /звук/.test(fact)), JSON.stringify(sounds.facts));
});

test("тест 12 · самостоятельный текст без таблицы не превращается в факты", () => {
  const module = moduleFromOutline({ id: "x", level: "5 класс", subject: "Биология" },
    "Тема 1. Фотосинтез листа\nЛист ловит свет и делает сахар.\nТема 2. Корень и вода\n");
  assert.ok(topicsOf(module).every(topic => topic.facts.length === 0 && topic.goals.length === 1));
  assert.match(module.sourceNote, /^Темы программы без прикреплённого учебника\. Практика без зачёта\./);
});

test("t14 · метки омографов доходят до SpeechKit отдельно от текста урока", async () => {
  const { createSynthesizer } = await import("./speech.mjs");
  const { prepareForSpeech, stripStress } = await import("./speech-preprocess.mjs");
  const marked = "З+амок, зам+ок, +атлас, атл+ас, 2+3";
  const parsed = parseTutorJson(JSON.stringify({ say: marked, done: false, verdict: "ungraded" }), true);
  assert.equal(parsed.say, "Замок, замок, атлас, атлас, 2+3");
  assert.equal(parsed.spoken, marked);
  let body;
  await createSynthesizer()(keys, parsed.spoken, async (_, init) => {
    body = JSON.parse(init.body);
    return new Response(JSON.stringify({ result: { audioChunk: { data: "YQ==" } } }));
  });
  assert.equal(body.text, "З+амок, зам+ок, +атлас, атл+ас, 2 плюс 3");
  const sentence = "Алгебра, периметр, теорема, звонят, чертеж, объем";
  const speech = prepareForSpeech(sentence);
  assert.equal(speech, "+Алгебра, пер+иметр, теор+ема, звон+ят, чертёж, объём");
  assert.equal(stripStress(speech), "Алгебра, периметр, теорема, звонят, чертёж, объём");
});

test("t14 · при ошибке v3 голос без поддержки v1 не заменяется другим", async () => {
  const { createSynthesizer } = await import("./speech.mjs");
  const calls = [];
  const result = await createSynthesizer()({ ...keys, YANDEX_VOICE: "dasha" }, "Вопрос", async url => {
    calls.push(url);
    return new Response("", { status: 502 });
  });
  assert.equal(calls.length, 1);
  assert.match(result.error, /голос/);
});

test("t15 · dev-код по явному флагу, подтверждённый владелец, лимит контакта и защита production", async () => {
  const login = "owner@example.test";
  let delivered;
  const hooks = {noMailer:true, raw:true, log:(event,value)=>{
    if (event === "dev_contact_code") delivered = value;
  }};
  await withApp({NODE_ENV:"production",CORS_ORIGIN:"https://example.test",DEV_LOG_MAIL_CODES:"true",
    SERVER_SALT:randomUUID()},async(base,fetch)=>{
    await expectStatus(await post(fetch,base,"account/register",{login,password}),503);
    assert.ok(!delivered);
  },hooks);
  await withApp({DEV_LOG_MAIL_CODES:"true",UNLIMITED_EMAILS:login,TRIAL_MINUTES:"0",CONTACT_RATE_PER_MIN:"2"},
    async(base,fetch)=>{
      const parent = await post(fetch,base,"account/register",{login,password}).then(r=>r.json());
      const headers = auth(parent.accessToken);
      const view = ()=>fetch(base+"/api/account/cabinet",{headers}).then(r=>r.json());
      assert.equal((await view()).access.allowed,false);
      await expectStatus(await post(fetch,base,"account/contact/request",{},headers),200);
      assert.ok(/^\d{8}$/.test(delivered));
      await expectStatus(await post(fetch,base,"account/contact/confirm",{code:delivered},headers),200);
      assert.equal((await view()).access.owner,true);
      assert.equal((await view()).access.allowed,true);
      await expectStatus(await post(fetch,base,"account/contact/request",{},headers),429);
    },hooks);
});

test("t15 · предел регистрации и входа по email и по IP",async()=>{
  await withApp({AUTH_RATE_PER_MIN:"1",AUTH_IP_RATE_PER_MIN:"2"},async(base,fetch)=>{
    const attempt = (route,login)=>post(fetch,base,"account/"+route,{login,password});
    await expectStatus(await attempt("register","one@example.test"),201);
    await expectStatus(await attempt("login","ONE@example.test"),429);
    await expectStatus(await attempt("register","two@example.test"),201);
    await expectStatus(await attempt("register","three@example.test"),429);
  });
});

test("t15 · локальный синтез, таймаут, сохранение голоса и откат распознавания", async t=>{
  const log = [];
  t.mock.method(console,"warn",(event,info)=>log.push([event,info]));
  const hosts = [], voices = [], local = [];
  await withApp({...keys,TTS_PROVIDER:"local",STT_PROVIDER:"local",YANDEX_VOICE:"marina"},async(base,fetch)=>{
    const hwid = "test-local-speech";
    for (const text of ["З+амок и счет","Первый","Второй"]) {
      const result = await post(fetch,base,"tts",{hwid,text});
      assert.equal(result.status,200);
      assert.equal(result.headers.get("content-type"),local.length===1?"audio/wav":"audio/ogg");
    }
    const r = await fetch(base+"/api/stt",{method:"POST",headers:{"X-Hwid":hwid,"Content-Type":"application/octet-stream"},body:Buffer.alloc(3200)});
    assert.equal((await r.json()).text,"да");
  },{fetchImpl:async(url,init)=>{
    const host = new URL(url).host;
    hosts.push(host);
    if (host==="127.0.0.1:8792") {
      local.push(JSON.parse(init.body).text);
      if (local.length===1) return new Response("RIFF0000WAVE"+"0".repeat(50));
      throw new DOMException("ignored","TimeoutError");
    }
    if (host==="127.0.0.1:8791") return new Response(null,{status:503});
    if (host.startsWith("stt.")) return Response.json({result:"да"});
    voices.push(JSON.parse(init.body).hints[0].voice);
    return Response.json({result:{audioChunk:{data:"YQ=="}}});
  }});
  assert.equal(local.length,2);
  assert.match(local[0],/Замок и счёт/);
  assert.deepEqual(voices,["marina","marina"]);
  assert.deepEqual(hosts.slice(-2),["127.0.0.1:8791","stt.api.cloud.yandex.net"]);
  assert.deepEqual(log.filter(([name])=>name==="speech_fallback").map(([,row])=>row.reason),["timeout","invalid_response"]);
});

test("t15 · оценка токенов без usage, кэш синтеза и сводка после перезапуска", async () => {
  const token = randomUUID();
  await withApp({...keys,LESSON_UNIT_PRICE:"2",ADMIN_OPERATORS:JSON.stringify([{role:"reader",id:"reader",token}])},
    async(base,fetch,restart)=>{
      const hwid = "test-estimates";
      await expectStatus(await post(fetch,base,"lesson",{hwid,topic,userText:"Свет"}),200);
      for (let i=0;i<2;i++) await expectStatus(await post(fetch,base,"tts",{hwid,text:"Свет"}),200);
      await restart();
      const session = await post(fetch,base,"admin/session",{},auth(token)).then(r=>r.json());
      const {costs} = await fetch(base+"/api/admin/promos",{headers:auth(session.session)}).then(r=>r.json());
      const model = costs.find(row=>row.engine==="deepseek");
      assert.ok(model.input>0 && model.output>0);
      assert.equal(model.estimated,1);
      assert.equal(model.units,2*(model.input+model.output));
      assert.equal(costs.find(row=>row.engine==="yandex").requests,1);
    },{persist:true,fetchImpl:async url=>{
      if (String(url).includes("tts.api.")) return Response.json({result:{audioChunk:{data:"YQ=="}}});
      const content = JSON.stringify({say:"Верно, это свет.",done:false,verdict:"correct"});
      return new Response(`data: ${JSON.stringify({choices:[{delta:{content}}]})}\n\n${streamEnd}`);
    }});
});

test("t15 · полностью автономный урок, карточки, распознавание и PCM WAV",async()=>{
  let calls = 0;
  const mock = {LLM_PROVIDER:"mock",STT_PROVIDER:"mock",TTS_PROVIDER:"mock",
    DAILY_MAX_LLM_TOKENS:"1",DAILY_MAX_STT_SECONDS:"1",DAILY_MAX_TTS_REQUESTS:"1"};
  await withApp(mock,async(base,fetch)=>{
    const health = await fetch(base+"/api/health").then(r=>r.json());
    assert.ok(health.modelReady && health.speechReady && health.provider==="mock");
    const hwid = "mock-student";
    const study = {moduleId:"math",topicId:"sum",lessonId:randomUUID()};
    let exerciseId;
    for (const [i,userText] of ["","Два","3","5","3"].entries()) {
      const result = await readSse(await post(fetch,base,"lesson",{
        topic,hwid,study,exerciseId,userText,level:"confident",plan:true,
      }));
      assert.equal(result.done.phase,["объяснение","вопросы","задания","проверка","итог"][i]);
      if (i===1 || i===2) assert.ok(result.done.board.some(b=>b.type===(i===1?"choice":"fill")));
      if (i===4) assert.equal(result.done.practiceFinished,true);
      exerciseId = result.done.exerciseId;
    }
    for (let i=0;i<2;i++) {
      const stt = await paidRequest("STT",fetch,base,hwid).then(r=>r.json());
      assert.equal(stt.text,"Мой ответ — три.");
      const tts = await paidRequest("TTS",fetch,base,hwid);
      assert.equal(tts.headers.get("content-type"),"audio/wav");
      const wav = Buffer.from(await tts.arrayBuffer());
      assert.equal(wav.toString("ascii",0,4),"RIFF");
      assert.equal(wav.toString("ascii",8,12),"WAVE");
      assert.equal(wav.readUInt32LE(40),wav.length-44);
      assert.equal(wav.readUInt32LE(24),16000);
    }
    await expectStatus(await paidRequest("HOMEWORK",fetch,base,hwid),200);
    await expectStatus(await paidRequest("PHOTO",fetch,base,hwid),200);
    assert.equal(calls,0);
  },{fetchImpl:()=>{calls++; throw new Error("network");}});
  for (const key of ["LLM_PROVIDER","STT_PROVIDER","TTS_PROVIDER"])
    assert.throws(()=>createApp({env:{NODE_ENV:"production",[key]:"mock"}}),/Mock/);
});

test("t15 · глобальный лимит LLM, параллельный резерв, перезапуск, сброс в UTC и отчёт",async()=>{
  let now=Date.UTC(2026,1,1,23,59,58), calls=0;
  const token=randomUUID(), started=Promise.withResolvers(), proceed=Promise.withResolvers();
  const logs=[];
  await withApp({...keys,DAILY_MAX_LLM_TOKENS:"10",ADMIN_OPERATORS:JSON.stringify([{role:"reader",id:"reader",token}])},
    async(base,fetch,restart)=>{
      const first=paidRequest("LESSON",fetch,base,"first-llm");
      await started.promise;
      try {
        await expectStatus(await paidRequest("LESSON",fetch,base,"other-llm"),503);
      } finally { proceed.resolve(); }
      await expectStatus(await first,200);
      await restart();
      for (const kind of ["LESSON","HOMEWORK","PHOTO"]) {
        const response=await paidRequest(kind,fetch,base,"other-llm");
        assert.equal(response.status,503);
        assert.match((await response.json()).error,/лимит токенов/);
      }
      assert.equal(calls,1);
      const {session}=await post(fetch,base,"admin/session",{},auth(token)).then(r=>r.json());
      const daily=async()=> (await fetch(base+"/api/admin/promos",{headers:auth(session)}).then(r=>r.json())).daily;
      assert.deepEqual((await daily()).counters[0],{kind:"LLM",used:12,max:10,paused:true,held:0});
      assert.ok(logs.some(([event,row])=>event==="daily_spend_guard" && row.kind==="LLM"));
      now+=2000;
      assert.equal((await daily()).counters[0].used,0);
      await expectStatus(await paidRequest("LESSON",fetch,base,"first-llm"),200);
      assert.equal(calls,2);
    },{now:()=>now,persist:true,log:(...args)=>logs.push(args),fetchImpl:async()=>{
      calls++;
      started.resolve();
      await proceed.promise;
      const frame={usage:{prompt_tokens:7,completion_tokens:5},choices:[{delta:{
        content:JSON.stringify({say:"Продолжим?",verdict:"ungraded",done:false})}}]};
      return new Response("data: "+JSON.stringify(frame)+"\n\n"+streamEnd);
    }});
});

test("t15 · общие пределы речи, локальный резерв, отказ резерва без возврата к Yandex",async()=>{
  const routes=[], logs=[];
  let down=false;
  await withApp({...keys,DAILY_MAX_STT_SECONDS:"1",DAILY_MAX_TTS_REQUESTS:"1",
    LOCAL_STT_URL:"http://127.0.0.1:8791",LOCAL_TTS_URL:"http://127.0.0.1:8792"},async(base,fetch)=>{
    const stt=(hwid,bytes)=>fetch(base+"/api/stt",{method:"POST",
      headers:{"X-Hwid":hwid,"Content-Type":"application/octet-stream"},body:Buffer.alloc(bytes)});
    const tts=(hwid,text)=>post(fetch,base,"tts",{hwid,text});
    await expectStatus(await tts("one-speech","Первая"),200);
    assert.equal((await stt("one-speech",24000).then(r=>r.json())).text,"Пять");
    const localAudio = await tts("two-speech","Вторая");
    assert.equal(localAudio.headers.get("content-type"),"audio/wav");
    assert.equal(localAudio.headers.get("x-voice-fallback"),"local");
    assert.equal((await stt("two-speech",16000).then(r=>r.json())).text,"Локально");
    assert.equal((await stt("two-speech",8000).then(r=>r.json())).text,"Пять");
    down=true;
    for (const r of [await tts("one-speech","Третья"),await stt("one-speech",8000)]) {
      assert.equal(r.status,503);
      assert.match((await r.json()).message,/Используйте текст/);
    }
    assert.equal(routes.filter(host=>host.startsWith("tts.")).length,1);
    assert.equal(routes.filter(host=>host.startsWith("stt.")).length,2);
    assert.equal(logs.filter(([event])=>event==="daily_spend_guard").length,4);
  },{log:(...args)=>logs.push(args),fetchImpl:async(url,init)=>{
    const host=new URL(url).host;
    routes.push(host);
    if (!host.startsWith("127.")) return paidResponse(url,init);
    assert.equal(init.headers.Authorization,undefined);
    if (down) return new Response(null,{status:503});
    return host.endsWith("8791") ? Response.json({text:"Локально"}) : new Response("RIFF0000WAVE"+"0".repeat(50));
  }});
});

test("t15 · повтор v1 не выходит за предел TTS даже при ошибке v3",async()=>{
  let calls=0;
  await withApp({...keys,DAILY_MAX_TTS_REQUESTS:"1"},async(base,fetch)=>{
    await expectStatus(await paidRequest("TTS",fetch,base,"tts-limit"),503);
    assert.equal(calls,1);
  },{fetchImpl:async()=>{calls++; return new Response(null,{status:502});}});
});

test("Спрос: подтверждение, согласие, один бонус, события, CSV и независимая доставка", async()=>{
  const token=randomUUID(), email="family@example.test";
  const dir=mkdtempSync(path.join(tmpdir(),"demand-"));
  const transport=path.join(dir,"sendmail");
  writeFileSync(transport,`#!/bin/sh
cat >> "$0.out"
if [ -f "$0.sent" ]; then exit 1; fi
touch "$0.sent"
`,{mode:0o700});
  const messages=[];
  let at=Date.UTC(2026,0,6,23,59,55);
  await withApp({DATA_DIR:dir,BILLING_SIMULATION:"false",TRIAL_MINUTES:"5",TRIAL_PERIOD_HOURS:"0.02",REQUEST_BONUS_MINUTES:"15",
    ADMIN_OPERATORS:JSON.stringify([{id:"owner",role:"reader",token}]),
    OWNER_TG_BOT_TOKEN:randomUUID(),OWNER_TG_CHAT_ID:"123",OWNER_NOTIFY_EMAIL:"owner@example.test",
    RESET_SENDMAIL_PATH:transport,RESET_MAIL_FROM:"sender@example.test"
  },async(base,fetch,_,{dataFile})=>{
    const pair=await post(fetch,base,"account/register",{login:email,password}).then(r=>r.json());
    const headers=auth(pair.accessToken);
    const cabinet=()=>fetch(base+"/api/account/cabinet",{headers}).then(r=>r.json());
    const body={plan:"start",grade:"-7",subjects:"=1+1",frequency:"+2",contact:"@family",comment:'тест, "а"',consent:true};
    const submit=(params={})=>post(fetch,base,"account/subscription-request",{...body,...params},headers);
    await expectStatus(await submit(),403);
    await verifyContact(base,fetch,email,pair);
    const view=await cabinet();
    assert.equal(view.demand,true);
    assert.equal(view.email,email);
    assert.equal(view.payments,false);
    await expectStatus(await submit({consent:false}),400);
    await expectStatus(await submit({plan:"unknown"}),400);
    for (const event of ["paywall_views","interest_clicks"])
      await expectStatus(await post(fetch,base,"account/demand-event",{event},headers),200);
    const child=await issueStudent(base,fetch,pair);
    await expectStatus(await post(fetch,base,"student/activity",{activityId:randomUUID()},auth(child.tokens.accessToken)),200);
    for (const [plan,bonus] of [["start",15],["standard",0],["standard",0]]) {
      const result=await submit({plan});
      assert.equal(result.status,200);
      assert.equal((await result.json()).bonusMinutes,bonus);
      at+=6000;
    }
    assert.equal((await cabinet()).access.billing.remainingMs,20*60000-15000);
    await expectStatus(await post(fetch,base,"student/activity",{activityId:randomUUID()},auth(child.tokens.accessToken)),200);
    at+=73000;
    assert.equal((await cabinet()).access.billing.remainingMs,5*60000);
    assert.equal(messages.length,3);
    assert.ok(messages[0].includes(email));
    const db=openDatabase(dataFile);
    assert.equal(db.prepare("SELECT sum(bonus_minutes) n FROM subscription_requests").get().n,15);
    db.close();
    const {session}=await post(fetch,base,"admin/session",{},auth(token)).then(r=>r.json());
    const report=(suffix="")=>fetch(base+"/api/admin/demand"+suffix,{headers:auth(session)});
    const {day,week,requests}=await report().then(r=>r.json());
    assert.equal(day.length,2);
    assert.equal(week.length,1);
    assert.equal(week[0].start,"2026-01-05");
    for (const key of ["registrations","confirmed_emails","trial_starts","paywall_views","interest_clicks","submitted_requests_start"])
      assert.equal(week[0][key],1,key);
    assert.equal(week[0].trial_minutes_used,0.5);
    assert.equal(week[0].submitted_requests_standard,2);
    assert.equal(requests.length,3);
    const csv=await report("?csv=requests").then(r=>r.text());
    for (const value of ["-7","=1+1","+2","@family"]) assert.ok(csv.includes(`"'${value}"`));
    assert.match(await report("?csv=funnel").then(r=>r.text()),/submitted_requests_standard.*\s[\s\S]*"week"/);
    for(let i=0;i<100;i++){
      await new Promise(resolve=>setTimeout(resolve,10));
      try { if(readFileSync(transport+".out","utf8").split(email).length===4) break; } catch {}
    }
    assert.equal(readFileSync(transport+".out","utf8").split(email).length,4);
  },{persist:true,now:()=>at,fetchImpl:async(_url,init)=>{
    messages.push(JSON.parse(init.body).text);
    if(messages.length===2) throw new Error("offline");
    if(messages.length===3) return new Promise(()=>{});
    return Response.json({ok:true});
  }});
});

test("Симуляция ЮKassa оставляет checkout и отключает заявки",async()=>{
  await withApp({BILLING_SIMULATION:"true"},async(base,fetch)=>{
    const headers=auth((await register(base,fetch,"simulation@example.test")).accessToken);
    await expectStatus(await post(fetch,base,"account/subscription-request",{},headers),403);
    await expectStatus(await post(fetch,base,"account/checkout",{plan:"start",operation:randomUUID()},headers),200);
  });
});
