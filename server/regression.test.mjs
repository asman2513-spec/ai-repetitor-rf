import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, transaction } from "./database.mjs";

test("L-05 · повторное открытие, откат, контроль версии и содержимого миграций", t => {
  const dir = mkdtempSync(join(tmpdir(), "airf-db-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "test.db");
  openDatabase(file).close();
  const db = openDatabase(file);
  assert.throws(() => transaction(db, () => db.exec("CREATE TABLE tmp(n); INVALID")));
  assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE name='tmp'").get(), undefined);
  db.exec("UPDATE schema_migrations SET digest='changed'");
  db.close();
  assert.throws(() => openDatabase(file), /изменена/);
});

import { healthBody, streamCompletion, openAiConfig } from "./providers.mjs";
import { evaluate } from "./scripts/eval-models.mjs";
import { buildMessages } from "./prompt.mjs";
import { bindSalt, loadSalt } from "./billing.mjs";
import { readHomeworkPhoto } from "./homework.mjs";
const direct = { DEEPSEEK_API_KEY: "synthetic", DEEPSEEK_MODEL: "test-model", DEEPSEEK_BASE_URL: " " };
const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

test("K-01 M-12 · адрес и настройки проверяются до оценки", async () => {
  let calls = 0;
  for (const bad of [{ MODEL_PROVIDER: "typo" }, { DEEPSEEK_BASE_URL: "http://api.deepseek.com" },
    { DEEPSEEK_BASE_URL: "https://api.deepseek.com@example.test" }, { DEEPSEEK_MODEL: " " },
    { DEEPSEEK_BASE_URL: "https://api.deepseek.com/v1/other" }, { DEEPSEEK_API_KEY: " " }]) {
    await assert.rejects(evaluate({ ...direct, ...bad }, () => calls++));
  }
  assert.equal(calls, 0);
  assert.equal(healthBody(direct).visionReady, false);
  assert.equal(openAiConfig(direct).baseUrl, "https://api.deepseek.com");
});
test("H-01 · имя и контакты не передаются в трёх режимах", () => {
  for (const profile_id of ["preschool","middle","adult"]) {
    const marker = "Абвгд test@example.test +7 999 123 45 67";
    const messages = buildMessages({ student: { name: "Абвгд", profile_id, grade: marker },
      userText: marker, topic: { title: marker }, history: [{ role: "user", text: marker }] });
    assert.doesNotMatch(JSON.stringify(messages), /Абвгд|example|999/);
  }
});
test("H-11 · фото никогда не пересылается как есть", async () => {
  let calls = 0;
  const env = { ...direct, VISION_MODEL: "test-photo" };
  const fetchImpl = async (url, init) => {
    calls++;
    assert.equal(url, "https://api.deepseek.com/chat/completions");
    assert.equal(init.redirect, "error");
    assert.match(JSON.parse(init.body).messages[0].content[1].image_url.url, /^data:image\/jpeg;base64,/);
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: "Условие", reasoning_content: "private" } }] });
  };
  assert.equal((await readHomeworkPhoto(direct, png, fetchImpl)).ok, false);
  assert.equal((await readHomeworkPhoto(env, png.replace("png","webp"), fetchImpl)).ok, false);
  assert.deepEqual(await readHomeworkPhoto(env, png, fetchImpl), { ok: true, text: "Условие" });
  assert.equal(calls, 1);
});
test("M-35 · секрет связан с БД и обязателен в выпуске", () => {
  const db = openDatabase(":memory:");
  try {
    bindSalt(db, "first");
    assert.throws(() => bindSalt(db, "second"));
    assert.throws(() => loadSalt({ NODE_ENV: "production" }, "."));
  } finally { db.close(); }
});

import { createStudy } from "./study.mjs";
import { parseTutorJson } from "./prompt.mjs";
import { lessonBody, parseJson } from "./contracts.mjs";
import { gradeCourse } from "./course.mjs";

test("H-03 L-08 · обязательный stop, DONE, схема, отмена и только видимые поля", async () => {
  const part = (delta, finish_reason) => "data: " + JSON.stringify({ choices: [{ delta, finish_reason }] }) + "\n\n";
  const content = JSON.stringify({ say: "Текст", done: false, verdict: "ungraded" });
  const start = part({ reasoning_content: "private" }) + part({ content });
  const good = start + part({}, "stop") + "data: [DONE]\n\n";
  const run = text => streamCompletion(direct, [], async () => new Response(text));
  assert.equal(await run(good), content);
  for (const bad of [start, start + part({}, "stop"), start + "data: [DONE]\n\n", start + part({}, "length"),
    'data: {"error":{}}\n\n' + good, part({ refusal: "no" }, "stop") + "data: [DONE]\n\n"]) await assert.rejects(run(bad));
  for (const bad of ["null", '{"say":"ok"}', content.slice(0,-1)]) assert.equal(parseTutorJson(bad, true), null);
  let calls = 0;
  await assert.rejects(streamCompletion(direct, [], () => calls++, AbortSignal.abort()));
  assert.equal(calls,0);
});
test("H-04 M-09 M-10 M-11 · устаревшие и повторные ходы не меняют оценки", () => {
  const db = openDatabase(":memory:");
  try {
    db.exec("INSERT INTO users VALUES ('u','local','','',0); INSERT INTO students VALUES ('s','u','X','middle','7',NULL); INSERT INTO account_sessions VALUES ('a','u','s','','',1,1)");
    const api = createStudy(db);
    const session = { id:"a", student_id:"s" };
    const study = { moduleId:"m",topicId:"t",lessonId:"l" };
    const input = { study, level:"starter", userText:"1", turnId:"second" };
    const a = api.beginLessonTurn(session, { ...input, turnId:"first" });
    const b = api.beginLessonTurn(session, input);
    assert.throws(() => api.beginLessonTurn(session, input), { status: 409, turnPending: true });
    const reply = { verdict:"correct", say:"ok", done:false, board:[{type:"fill",prompt:"Число",kind:"number"}] };
    assert.throws(() => api.recordLesson("s", input, reply, true, a));
    api.recordLesson("s", input, reply, true, b);
    assert.throws(() => api.recordLesson("s", input, { ...reply, done:true }, true, a));
    assert.equal(api.beginLessonTurn(session,input).replay.step,1);
    assert.throws(() => api.beginLessonTurn(session,{ ...input, turnId:"third",exerciseId:"old" }));
    assert.equal(api.stats("s").totals.correct,1);
    assert.equal(api.stats("s").topics.length,0);
    assert.equal(api.resumeStep("s",{...study,level:"advanced"}),0);
    assert.equal(api.resumeStep("s",{...study,level:"starter"}),1);
  } finally { db.close(); }
});
test("M-15 · форма тела и вложенные поля", () => {
  for (const bad of ["null","[]","{"]) assert.throws(() => parseJson(Buffer.from(bad)), { status: 400 });
  for (const bad of [{ topic: [] },{ history: [null] }, { step: -1 }, { topic:{ title:"x", facts:[1] } }])
    assert.throws(() => lessonBody(bad), { status: 422 });
});
test("M-37 · разные задания проверяет сервер, подсказка не даёт балл", () => {
  assert.equal(gradeCourse(0,"6","hint",{}).verdict,"ungraded");
  for (const [step, answer] of ["6","8","4","14"].entries()) {
    const reply = gradeCourse(step,answer,"answer",{});
    assert.equal(reply.verdict, "correct");
    assert.equal(reply.done, step === 3);
    assert.equal(gradeCourse(step,"6 или 4","answer",{}).verdict,"incorrect");
  }
});

import { prepareForSpeech, stripStress } from "./speech-preprocess.mjs";
import { opusDurationMs } from "./opus.mjs";
test("M-06 · знаки в записи и произношение", () => {
  assert.equal(stripStress("а+а x+у 2+а алфав+ит"),"а+а x+у 2+а алфавит");
  assert.equal(prepareForSpeech("- 2 * 3 + x/а = 4"), "минус 2 умножить на 3 плюс x разделить на а равно 4");
});
test("M-07 · OpusHead, контроль страниц, отсутствие конца", () => {
  const bytes = readFileSync(new URL("./fixtures/stt-silence.ogg", import.meta.url));
  assert.equal(opusDurationMs(bytes), 120);
  for (const n of [37, 18, bytes.length - 1]) {
    const bad = Buffer.from(bytes);
    bad[n] ^= 1;
    assert.equal(opusDurationMs(bad),null);
  }
  assert.equal(opusDurationMs(bytes.subarray(0,-1)),null);
});

import { createLimits, DEFAULTS } from "./limits.mjs";
test("M-13 · все минутные ограничения 0 и 1", () => {
  const request = { socket:{ remoteAddress:"127.0.0.1" },headers:{} };
  const db = openDatabase(":memory:");
  try {
    for (const kind of Object.keys(DEFAULTS)) {
      for (const suffix of ["RATE_PER_MIN","IP_RATE_PER_MIN","TOTAL_RATE_PER_MIN"]) {
        for (const max of [0,1]) {
          db.exec("DELETE FROM request_windows");
          const make = () => createLimits(db, { [kind + "_" + suffix]:String(max), RATE_MIN_GAP_MS:"0" }, x=>x);
          assert.equal(make().allow(kind,"a",request), !!max);
          assert.equal(make().allow(kind,suffix.startsWith("TOTAL")?"b":"a",request),false);
        }
      }
    }
  } finally { db.close(); }
});
test("M-14 · резерв, сверка, неопределённое списание, кэш и выключатель", () => {
  const db = openDatabase(":memory:");
  try {
    const make = extra => createLimits(db,{ PROVIDER_FAMILY_DAILY_UNITS: "100010", ...extra },x=>x);
    const release = make().reserve("LESSON","a");
    assert.equal(make().reserve("LESSON","a"),null);
    release(1,{input:6,output:4});
    make().reserve("LESSON","a")(1);
    assert.equal(make().reserve("LESSON","a"),null);
    make().reserve("TTS","b")(0,{cached:true,input:0,output:0});
    assert.deepEqual(db.prepare("SELECT state FROM provider_jobs ORDER BY rowid").all().map(row=>row.state),["measured","unknown","cache"]);
    assert.equal(make({ PROVIDERS_ENABLED:"false" }).reserve("STT","b"),null);
  } finally { db.close(); }
});

import { writeFileSync } from "node:fs";
import { createProfiles } from "./profiles.mjs";
import { createAccounts } from "./accounts.mjs";
test("H-09 M-23 · сбой миграции не перезаписывает файл, удаление окончательно", t => {
  const dir = mkdtempSync(join(tmpdir(), "airf-old-"));
  const file = join(dir, "profiles.json");
  const db = openDatabase(":memory:");
  t.after(() => { db.close(); rmSync(dir, {recursive:true,force:true}); });
  writeFileSync(file, "{");
  assert.throws(() => createProfiles(file, String, db), /повреждены/);
  assert.equal(readFileSync(file,"utf8"),"{");
  assert.equal(readFileSync(file+".recovery","utf8"),"{");
  writeFileSync(file, JSON.stringify({devices:{d:[{id:"old",name:"N"}]}}));
  const profiles = createProfiles(file, String, db);
  const [old] = profiles.list("d");
  const next = profiles.save("d", old);
  assert.throws(() => profiles.remove("d",old.id,old.revision), {status:409});
  profiles.remove("d",old.id,next.revision);
  assert.throws(() => profiles.save("d",next), {status:409});
  assert.deepEqual(createProfiles(file,String,db).deleted("d"), ["old"]);
});
test("H-07 M-19 M-20 · подтверждение контакта, доставка, смена адреса и блокировка", async t => {
  let at = Date.now();
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const api = createAccounts(db,crypto.randomUUID(),{},()=>at,false);
  const login = "guardian@example.test";
  const pair = await api.signIn("register",{ password:crypto.randomUUID() },login,"local");
  const session = api.verify("Bearer "+pair.accessToken,"local");
  assert.throws(()=> api.requireContact(session.user_id),{status:403});
  assert.equal(api.issueReset(login),null);
  const code = api.contactCode(session.user_id,login);
  assert.throws(()=>api.confirmContact(session.user_id,"bad",session.id),{status:422});
  api.confirmContact(session.user_id,code,session.id);
  api.requireContact(session.user_id);
  const first = api.issueReset(login);
  api.issueReset(login,true).cancel();
  at += 301000;
  assert.throws(()=>api.requireFresh(session),{status:403});
  at += 300000;
  assert.throws(()=>api.refresh("Bearer "+pair.refreshToken,"local"),{status:401});
  await api.resetPassword(login,first.code,crypto.randomUUID());
  assert.equal(db.prepare("SELECT COUNT(*) n FROM account_sessions").get().n,0);
});

import { createQuota } from "./quota.mjs";
test("H-05 · единый расход семьи, два устройства, перезапуск, суточное окно и месячная подписка", async t => {
  const dir = mkdtempSync(join(tmpdir(),"airf-quota-"));
  const file = join(dir,"db");
  let db = openDatabase(file), now = 86400000;
  t.after(() => { db.close(); rmSync(dir, {recursive:true,force:true}); });
  const accounts = createAccounts(db,crypto.randomUUID(),{},()=>now,true);
  const tokens = await accounts.signIn("register",{ password:crypto.randomUUID() },"time@example.test","local");
  const session = accounts.verify("Bearer "+tokens.accessToken,"local");
  let meter = createQuota(db,{},()=>now);
  const start = () => meter.admit(session,{});
  const first = start();
  assert.ok(first.lessonId);
  assert.equal(first.lessonId,start().lessonId);
  assert.equal(meter.admit({...session,id:"other"},{}).reason,"busy");
  now += 15000;
  db.close(); db = openDatabase(file);
  meter = createQuota(db,{},()=>now);
  for (let i=1;i<20;i++,now+=15000) assert.equal(start().remainingMs,300000-i*15000);
  assert.equal(start().reason,"trial");
  meter = createQuota(db,{LESSON_DURATION_MINUTES:"1",PLAN_STANDARD_LESSONS:"2",LESSON_DAILY_LIMIT:"1"},()=>now);
  const paid = () => meter.admit(session,{paid:true,plan:"standard",starts:0});
  for (let i=0;i<4;i++,now+=15000) assert.equal(paid().remainingLessons,1);
  assert.equal(paid().reason,"day");
  now = 2*86400000;
  assert.equal(start().remainingMs,300000);
  for (let i=0;i<4;i++,now+=15000) assert.equal(paid().remainingLessons,0);
  assert.equal(paid().reason,"month");
  assert.ok(meter.admit(session,{promoActive:true}).allowed);
});

test("M-12 M-06 · отключённые провайдеры, дефисы и скрытые поля", () => {
  const status = healthBody({...direct,VISION_MODEL:"photo",PROVIDERS_ENABLED:"false"});
  assert.ok(status.ok && !status.visionReady && !status.modelReady && !status.speechReady);
  assert.equal(prepareForSpeech("Северо-запад и x-y"),"Северо-запад и x минус y");
  assert.equal(parseTutorJson(JSON.stringify({say:"текст",done:false,verdict:"ungraded",
    board:[{type:"equation", lines:["<think>скрыто"]}]}),true),null);
});

import { programText } from "./program-file.mjs";
test("M-18 · в производственной команде изолированы сеть, среда и каталог данных", async () => {
  let launched = false;
  const execute = (file,args,options,done) => {
    launched = true;
    assert.equal(file,"/usr/bin/bwrap");
    assert.ok(args.includes("--unshare-all") && args.includes("--cap-drop"));
    assert.deepEqual(options.env,{LANG:"C.UTF-8"});
    assert.ok(!args.includes("/data") && !args.includes("/home"));
    return {stdin:{on(){},end(){ done(null,"ok"); }}};
  };
  assert.equal(await programText({bytes:Buffer.alloc(1),pdf:true},undefined,execute,true),"ok");
  assert.ok(launched);
});

test("M-17 · пакетное удаление, неизвестная попытка, страницы и индекс срока хранения", () => {
  const db = openDatabase(":memory:");
  try {
    let at = 0;
    db.exec("INSERT INTO users VALUES ('u','local','','',0); INSERT INTO students VALUES ('s','u','X','middle','7',NULL)");
    const api = createStudy(db,()=>at);
    for (let i=0; i<501; i++) {
      api.claimHomework("s",String(i),"d");
      db.prepare("INSERT INTO homework_checks(student_id,checked_at,task,verdict,done) VALUES ('s',0,'text','ungraded',0)").run();
      db.prepare("INSERT INTO study_modules VALUES('s',?,'title',NULL,1)").run(String(i));
    }
    db.exec("INSERT INTO study_topics VALUES('s','0','old','legacy',1)");
    const first = api.stats("s");
    assert.equal(first.modules.length,100);
    assert.equal(first.more,true);
    assert.equal(first.topics.length,0);
    assert.equal(first.modules[0].verified,0);
    assert.equal(first.modules[0].completed,0);
    assert.equal(api.stats("s",5).more,false);
    assert.equal(first.homework.length,30);
    assert.equal(api.stats("s",5).modules.length,1);
    at = 120001;
    api.prune();
    api.prune();
    assert.equal(api.homeworkAttempt("s","1").status,"unknown");
    at = 91*86400000;
    api.prune();
    assert.equal(api.stats("s").homework.length,1);
    api.prune();
    assert.equal(api.stats("s").homework.length,0);
    assert.equal(db.prepare("SELECT count(*) n FROM homework_attempts").get().n,0);
    assert.match(db.prepare("EXPLAIN QUERY PLAN SELECT rowid FROM study_intervals WHERE end_at<1 LIMIT 500").get().detail,/intervals_expiry/);
  } finally { db.close(); }
});

import { parseEnv } from "node:util";
test("M-12 M-14 H-06 · безопасные настройки из примера и отказ при ошибке цены", () => {
  const env = parseEnv(readFileSync(new URL("./.env.example",import.meta.url),"utf8"));
  assert.equal(healthBody(env,false).modelReady,false);
  assert.equal(healthBody(env,false).visionReady,false);
  assert.equal(env.BILLING_ENABLED,"false");
  assert.equal(env.YOOKASSA_ENABLED,"false");
  assert.equal(env.YOOKASSA_LIVE,"false");
  const db = openDatabase(":memory:");
  try {
    createLimits(db,env,x=>x);
    assert.throws(()=>createLimits(db,{TTS_UNIT_PRICE:"0"},x=>x));
    assert.throws(()=>createLimits(db,{PROVIDER_FAMILY_DAILY_UNITS:"typo"},x=>x));
  } finally { db.close(); }
});

import { resetProviderCache } from "./providers.mjs";
test("H-13 · отказ TLS, отдельные профили и один запрос при обновлении OAuth", async () => {
  resetProviderCache();
  const env = { MODEL_PROVIDER:"gigachat", GIGACHAT_AUTH_KEY:crypto.randomUUID() };
  let auth = 0, chats = 0;
  const mock = async (url, init) => {
    assert.equal(init.redirect,"error");
    assert.equal(init.dispatcher,undefined);
    assert.ok(init.signal instanceof AbortSignal);
    if (url.endsWith("/oauth")) {
      auth++;
      if (auth === 1) throw new Error("untrusted CA");
      return Response.json({ access_token:crypto.randomUUID(), expires_at:Date.now()+3600000 });
    }
    chats++;
    return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  };
  try {
    await assert.rejects(streamCompletion(env,[],mock));
    assert.equal(chats,0);
    await Promise.all([streamCompletion(env,[],mock),streamCompletion(env,[],mock)]);
    assert.equal(auth,2);
    await streamCompletion({...env,GIGACHAT_AUTH_KEY:crypto.randomUUID()},[],mock);
    assert.equal(auth,3);
    assert.equal(chats,3);
  } finally { resetProviderCache(); }
});

test("K-01 H-03 H-11 · deepseek-flash из шаблона, быстрый урок, проверка ДЗ и фото", async () => {
  const env = parseEnv(readFileSync(new URL("./.env.example",import.meta.url),"utf8"));
  assert.ok(env.DEEPSEEK_API_KEY === "");
  assert.equal(env.DEEPSEEK_BASE_URL,"https://api.deepseek.com");
  for (const field of ["DEEPSEEK_MODEL","DEEPSEEK_HOMEWORK_MODEL","VISION_MODEL"])
    assert.equal(env[field],"deepseek-flash");
  const config = { ...env, DEEPSEEK_API_KEY:crypto.randomUUID() };
  const calls = [];
  const mock = async (url, init) => {
    const body = JSON.parse(init.body);
    assert.equal(url,"https://api.deepseek.com/chat/completions");
    assert.equal(init.redirect,"error");
    assert.equal(body.model,"deepseek-flash");
    const photo = Array.isArray(body.messages[0]?.content);
    if (photo) assert.match(body.messages[0].content[1].image_url.url,/^data:image\/jpeg;base64,/);
    calls.push([body.thinking.type,body.stream,photo]);
    const content = photo ? "Условие" : JSON.stringify({ say:"Дальше",done:false,verdict:"ungraded" });
    const data = {choices:[{ [body.stream ? "delta" : "message"]:{ content,reasoning_content:"hidden" },finish_reason:"stop" }]};
    return body.stream ? new Response("data: "+JSON.stringify(data)+"\n\ndata: [DONE]\n\n") : Response.json(data);
  };
  for (const task of ["lesson","homework"]) {
    const text = await streamCompletion(config,[{role:"user",content:"Задание"}],mock,undefined,task);
    assert.equal(parseTutorJson(text,true).say,"Дальше");
    assert.doesNotMatch(text,/hidden/);
  }
  assert.deepEqual(await readHomeworkPhoto(config,png,mock),{ok:true,text:"Условие"});
  assert.deepEqual(calls,[["disabled",true,false],["enabled",false,false],["disabled",false,true]]);
  const rejected = await readHomeworkPhoto(config,png,async()=>new Response(null,{status:400}));
  assert.equal(rejected.ok,false);
  assert.match(rejected.message,/Введите условие текстом/);
});

test("t13 · строгий JSON урока, ограждение и одиночный блок", () => {
  const sample = { say: "Посчитаем.", done: "false", phase: " Вопрос ", verdict: " UNGRADED ",
    board: { type: "equation", lines: "2 + 2", extra: 1 }, extra: true };
  const raw = JSON.stringify(sample);
  assert.deepEqual(parseTutorJson("```JSON\n" + raw + "\n```", true), {
    say: sample.say, done: false, phase: "вопросы", verdict: "ungraded",
    board: [{ type: "equation", lines: ["2 + 2"] }],
  });
  assert.deepEqual(parseTutorJson('{"say":"Дальше","done":false,"phase":null,"board":null}', true),
    { say: "Дальше", done: false, phase: "", verdict: "ungraded" });
  for (const bad of ["текст " + raw, "```json\n" + raw, raw + "```", raw + raw]) {
    assert.equal(parseTutorJson(bad, true), null);
  }
  for (const change of [{ done: 1 }, { done: true, verdict: null }, { verdict: "ok" }, { phase: "нет" },
    { say: " " }, { say: "я".repeat(1801) }, { board: "текст" }, { board: Array(7).fill(sample.board) },
    { board: { type: "equation", lines: "я".repeat(181) } },
    { board: { type: "choice", prompt: "Что?", options: ["да","да"] } },
    { board: { type: "equation", lines: "reasoning_content" } }]) {
    assert.equal(parseTutorJson(JSON.stringify({ ...sample, ...change }), true), null);
  }
});

import { DatabaseSync } from "node:sqlite";
import { migrations } from "./database.mjs";
import { createSpendGuard } from "./spend.mjs";

test("t15 · 014 сохраняет расходы без даты, один урок может пересекать полночь",t=>{
  const db=new DatabaseSync(":memory:");
  t.after(()=>db.close());
  for (const version of migrations) {
    if (version==="014-daily-cost.sql")
      db.exec("INSERT INTO lesson_cost VALUES ('lesson','deepseek','LESSON',1,20,10,0,30)");
    db.exec(readFileSync(new URL("./migrations/"+version,import.meta.url),"utf8"));
  }
  let now=Date.UTC(2026,1,1,23,59,59);
  const spend=createSpendGuard(db,{DAILY_MAX_LLM_TOKENS:"10",DAILY_MAX_STT_SECONDS:"0.5"},()=>now,()=>{});
  assert.equal(spend.summary().counters[0].used,0);
  spend.record(spend.today(),"lesson","deepseek","LESSON",7,3);
  assert.equal(spend.summary().counters[0].paused,true);
  assert.ok(spend.chargeSpeech("lesson","STT",0.5));
  assert.equal(spend.chargeSpeech("lesson","STT",0.1),false);
  now+=1000;
  spend.record(spend.today(),"lesson","deepseek","LESSON",2,3);
  assert.equal(spend.summary().counters[0].used,5);
  assert.equal(db.prepare("SELECT SUM(input+output) n FROM lesson_cost WHERE operation='LESSON'").get().n,45);
  assert.throws(()=>createSpendGuard(db,{DAILY_MAX_TTS_REQUESTS:"oops"},()=>now,()=>{}),/DAILY_MAX_TTS_REQUESTS/);
});
