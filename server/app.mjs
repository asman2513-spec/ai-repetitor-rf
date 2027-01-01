import { parseJson, lessonBody } from "./contracts.mjs";
import { prepareCourse, gradeCourse } from "./course.mjs";
import { redact } from "./privacy.mjs";
import { createSpendGuard } from "./spend.mjs";
import { loadPlans } from "./quota.mjs";
import { statSync } from "node:fs";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { AccountError, createAccounts } from "./accounts.mjs";
import { createDemand } from "./demand.mjs";
import { createPayments } from "./payments.mjs";
import { createAccountRoutes } from "./account-routes.mjs";
import { resetMailer } from "./reset-mail.mjs";
import { openDatabase } from "./database.mjs";
import { createStudy } from "./study.mjs";
import { createOperators } from "./operators.mjs";
import { createLedger, cleanHwid, loadSalt, bindSalt, readBillingEnabled } from "./billing.mjs";
import { wantsReadyAnswer, GUIDE_LINE, homeworkSystem, readHomeworkPhoto } from "./homework.mjs";
import { moduleFromOutline } from "./outline.mjs";
import { programCache } from "./program-cache.mjs";
import { fopPage, isFopFile, programText, ProgramError } from "./program-file.mjs";
import { createProfiles, isAccountStudentId } from "./profiles.mjs";
import { createLimits, numberEnv } from "./limits.mjs";
import { createParentAuth } from "./parent-auth.mjs";
import {
  LOCAL_LINES,
  boardFromTopic,
  buildMessages,
  classifyUtterance,
  clarifyTask,
  lessonReminder,
  outlineOnly,
  speechText,
  demoMessage,
  parseTutorJson,
  planBoard,
  reviewCompletion,
} from "./prompt.mjs";
import { healthBody, modelReady, openAiConfig, providerName, speechReady, streamCompletion } from "./providers.mjs";
import { stripStress } from "./speech-preprocess.mjs";
import { phraseStream, adultReply } from "./lesson-stream.mjs";
import { adultInstruction, lessonMode, thinkingPause } from "./dialogue.mjs";
import { opusDurationMs, recognize, createSynthesizer } from "./speech.mjs";

function readBody(req, limit) {
  if (!req.url?.startsWith("/api/stt") && !/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) {
    req.resume();
    return Promise.reject(new AccountError(415, "Нужен Content-Type application/json."));
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let failed = false;
    const fail = (error) => {
      if (failed) return;
      failed = true;
      reject(error);
    };
    req.on("data", (chunk) => {
      if (failed) return;
      size += chunk.length;
      if (size > limit) {
        chunks.length = 0;
        if (!failed) {
          failed = true;
          reject(Object.assign(new Error("too-large"), { status: 413 }));
        }
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!failed) resolve(Buffer.concat(chunks));
    });
    req.on("error", fail);
  });
}

function sendJson(res, status, body) {
  if (res.destroyed) return;
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

function applyCors(req, res, origins) {
  const origin = req.headers.origin;
  res.setHeader("Vary", "Origin");
  if (origin && origins.has(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Access-Control-Expose-Headers", "X-Voice-Fallback");
  }
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Hwid, X-Audio-Format, X-Sample-Rate, X-Remember-Session");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
}

export function createApp(options = {}) {
  const env = options.env ?? process.env;
  const billingEnabled = readBillingEnabled(env);
  const plans = loadPlans(env);
  openAiConfig(env);
  healthBody(env, billingEnabled);
  const origins = new Set(String(env.CORS_ORIGIN ?? "http://tauri.localhost,http://127.0.0.1:43123,http://localhost:43123").split(",").map(x => x.trim()).filter(Boolean));
  if (env.NODE_ENV === "production" && !env.CORS_ORIGIN?.trim()) throw new Error("Укажите CORS_ORIGIN.");
  for (const origin of origins) {
    const url = URL.parse(origin);
    if (!url || url.origin !== origin || !(url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1", "tauri.localhost"].includes(url.hostname))))
      throw new Error("Проверьте CORS_ORIGIN.");
  }
  const synthesize = createSynthesizer();
  const timing = (stage, start, kind = "ok") => (options.log ?? console.info)("operation",
    { id: crypto.randomUUID(), stage, kind, ms: Math.round(performance.now() - start) });
  const now = options.now ?? Date.now;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const dataDir = options.dataDir ?? String(env.DATA_DIR ?? path.join(process.cwd(), "data"));
  const dataFile = options.dataFile ?? path.join(dataDir, "ledger.sqlite");
  if (dataFile !== ":memory:") mkdirSync(path.dirname(dataFile), { recursive: true, mode: 0o700 });
  const salt = options.salt ?? loadSalt(env, dataDir);
  const db = openDatabase(dataFile);
  try { bindSalt(db, salt); } catch (error) { db.close(); throw error; }
  const ledger = createLedger(dataFile, salt, {
    db,
    billingEnabled,
    freeMs: numberEnv(env.FREE_MS, 10 * 60 * 1000),
    now: options.now,
  });
  let profiles;
  try { profiles = createProfiles(
    options.profilesFile ?? path.join(dataDir, "profiles.json"),
    (hwid) => ledger.deviceId(hwid), db,
  ); } catch (error) { db.close(); throw error; }
  const limits = createLimits(db, env, ledger.deviceId, options.now);
  const parent = createParentAuth(db, salt, env, ledger.deviceId, (hwid) => profiles.list(hwid).length > 0, options.now);
  const accounts = createAccounts(db, salt, env, now, billingEnabled, plans);
  const study = createStudy(db, options.now);
  const isolated = env.NODE_ENV === "production" || env.ISOLATE_CONVERTER === "true";
  const readProgramText = options.programText ?? ((file,signal) => programText(file,signal,undefined,isolated));
  const loadProgram = programCache(fetchImpl, readProgramText, now, numberEnv(env.PROGRAM_MAX_IN_FLIGHT, 4));
  const payments = createPayments({ db, env, enabled: billingEnabled, plans, accounts, fetchImpl: options.paymentTransport, now });
  const spend = createSpendGuard(db,env,now,options.log ?? console.warn);
  const demand = createDemand({ db, env, now, plans, fetchImpl, billingEnabled });
  const operators = createOperators({ demand, db, env, accounts, payments, now, spend });
  const accountRoutes = createAccountRoutes({
    mailContact: options.mailContact ?? resetMailer(env, "подтверждения адреса") ??
      (env.NODE_ENV !== "production" && env.DEV_LOG_MAIL_CODES === "true"
        ? (_,code) => (options.log ?? console.info)("dev_contact_code",code) : null),
    demand, plans, payments,
    accounts, study, limits, profiles, legacyParent: parent, readBody,
    origins, track, trustedProxy: limits.trustedProxy, mailReset: options.mailReset ?? resetMailer(env),
    send: (res, status, body) => sendJson(res, status, body),
  });

  function rateLimited(res, message = "Слишком часто. Подождите немного и повторите.") {
    res.setHeader("Retry-After", "60");
    sendJson(res, 429, { error: message, retryAfterMs:60000 });
  }

  function accept(kind, subject, req, res, scope) {
    if (limits.allow(kind, subject, req, scope)) return true;
    rateLimited(res);
    return false;
  }

  async function speechWithBudget(kind, req, config, perform) {
    const result = await perform(config, input=>spend.chargeSpeech(req.lessonId,kind,input));
    if (!result.blocked) return result;
    // Do not retry an already failed local service or allow it to loop back to Yandex.
    if (config[kind+"_PROVIDER"]!=="local" && config["LOCAL_"+kind+"_URL"]?.trim()) {
      const local = await perform({...config,[kind+"_PROVIDER"]:"local",localOnly:true},()=>false);
      if (local.engine==="local") return local;
    }
    return {available:false,text:"",message:"Суточный лимит платной речи исчерпан. Используйте текст до 00:00 UTC."};
  }

  async function runProvider(kind, subject, req, res, perform, finishAfterDisconnect = false) {
    if (res.destroyed) return false;
    const speech = kind==="TTS" || kind==="STT";
    const paidModel = !speech && providerName(env)!=="mock";
    let day = spend.today(), denied = false;
    let release = limits.reserve(kind, subject, paidModel ? currentDay => {
      day = currentDay;
      denied = !spend.allowModel(day);
      return !denied;
    } : undefined);
    if (denied) {
      sendJson(res,503,{error:"Суточный лимит токенов модели исчерпан или зарезервирован. Повторите позже. Лимит обновляется в 00:00 UTC."});
      return false;
    }
    if (!release) {
      rateLimited(res, "Лимит сервера исчерпан или он занят. Попробуйте позже.");
      return false;
    }
    const controller = new AbortController();
    const cancel = () => controller.abort();
    let calls = 0, usage;
    const report = info => {
      if (!info.estimated) usage = info;
      if (info.cached) return;
      if (speech && !info.engine) return; // Yandex was metered before dispatch.
      const engine = info.engine ?? providerName(env).replace("yandexgpt","yandex");
      spend.record(day,req.lessonId,engine,kind,info.seconds ?? info.input,info.output,info.estimated);
    };
    const fetchProvider = (url, init = {}) => {
      controller.signal.throwIfAborted();
      if (kind === "TTS" && calls) {
        // A failed v3 synthesis may still be billed. Account for it before v1.
        release(calls, usage, true);
        calls = 0;
        usage = undefined;
        release = null;
        release = limits.reserve(kind, subject);
        if (!release) throw new Error("quota");
      }
      calls++;
      return fetchImpl(url, {
      ...init, redirect: "error",
      signal: init.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal,
      });
    };
    if (!finishAfterDisconnect) res.once("close", cancel);
    try {
      await perform(fetchProvider, controller.signal, report);
      return true;
    } finally {
      res.off("close", cancel);
      release?.(calls, usage);
    }
  }

  async function lesson(req, res) {
    const body = lessonBody(parseJson(await readBody(req, 64_000)));
    delete body.verified;
    prepareCourse(body);
    const session = accountRoutes.authorizeLesson(req);
    const account = session.user_id;
    const userText = body.userText ?? "";
    const step = body.study ? study.resumeStep(session.student_id, { ...body.study, level: body.level }) : body.step ?? 0;
    body.step = step;
    const student = accounts.student(account, session.student_id);
    const mode = lessonMode(student);
    const display = text => mode === "adult" ? adultReply(text) : text;
    const intent = body.paused === true ? "pause" : classifyUtterance(userText, body.topic, body.history, mode);

    const billing = session.billing;
    const start = () => res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    const send = (event, data) => {
      if (!res.destroyed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    const finish = (payload) => {
      if (res.destroyed) return;
      if (!res.headersSent) start();
      send("done", payload);
      res.end();
    };
    if (intent === "pause") {
      const think = body.paused === true || thinkingPause(userText);
      const say = think ? "Хорошо, подожду." : mode === "adult" ? "Хорошо. Продолжим, когда будете готовы." : LOCAL_LINES.pause;
      finish({
        say,
        quietMs: think ? 60_000 : 0,
        board: boardFromTopic(body.topic, say),
        chips: [],
        stepLabel: "Пауза",
        done: false,
        demo: false,
        pause: true,
        billing,
      });
      return;
    }
    if (!accept("LESSON", account, req, res)) return;
    if (intent === "repeat" || intent === "clarify") {
      const history = Array.isArray(body.history) ? body.history : [];
      const last = [...history].reverse().find((turn) => turn?.role === "tutor" && turn.text);
      const questions = Array.isArray(body.topic?.questions) ? body.topic.questions : [];
      const task = intent === "clarify" ? clarifyTask(body.topic, history, step) : last?.text;
      const say = display(speechText(task) || speechText(questions[step] || questions[0]) || "Какой пример можно привести?");
      finish({
        say,
        board: boardFromTopic(body.topic, say, step),
        chips: ["Не знаю, подскажи"],
        stepLabel: "Повтор",
        done: false,
        demo: false,
        pause: false,
        repeat: true,
        billing,
      });
      return;
    }
    if (intent === "injection" || intent === "offtopic") {
      const last = Array.isArray(body.history) && body.history.findLast(turn => turn?.role === "tutor")?.text;
      const say = display(intent === "injection" && last !== LOCAL_LINES.injection ? LOCAL_LINES.injection :
        speechText(lessonReminder(body.topic, body.history, step)) || "Вернёмся к заданию.");
      finish({
        say,
        board: boardFromTopic(body.topic, say),
        chips: ["Повтори вопрос"],
        stepLabel: "Урок",
        done: false,
        demo: false,
        pause: false,
        billing,
      });
      return;
    }
    if (!modelReady(env) && !body.verified) {
      const say = demoMessage(providerName(env));
      finish({
        say,
        board: boardFromTopic(body.topic, say),
        chips: [],
        stepLabel: "Демо",
        done: false,
        demo: true,
        pause: false,
        billing,
      });
      return;
    }
    const turn = study.beginLessonTurn(session, body);
    if (turn?.replay) return finish(turn.replay);
    const perform = async (fetchProvider, signal, report) => {
      const started = performance.now();
      try {
        const history = turn?.history ?? body.history;
        let parsed;
        if (body.verified) {
          parsed = gradeCourse(step, userText, intent, turn.exercise);
        } else {
          const messages = buildMessages({ ...body, student, history, intent, userText });
          parsed = parseTutorJson(await streamCompletion(env, messages, fetchProvider, signal, "lesson", report,
            Math.max(step,history?.filter(t=>t.role==="tutor").length ?? 0)), true);
          if (!parsed) throw Object.assign(new Error(), { kind: "schema" });
          const last = history?.findLast(t => t.role === "tutor")?.text;
          if (last === parsed.say && !parsed.done) {
            parsed.say = lessonReminder(body.topic, history, step);
            delete parsed.board;
          }
          reviewCompletion(parsed, { step, student, userText, intent, topic: body.topic });
          if (body.study) {
            // A reviewed practice session may end without granting course credit.
            parsed.practiceFinished = body.plan && parsed.done && !outlineOnly(body.topic);
            parsed.done = false;
            if (parsed.phase === "итог" && !parsed.practiceFinished) parsed.phase = "проверка";
          }
          if (outlineOnly(body.topic)) parsed.verdict = "ungraded";
        }
        signal?.throwIfAborted();
        if (res.destroyed) { study.failTurn(turn); return; }
        // Finish a turn admitted before expiry, while still checking session revocation.
        accountRoutes.recheckStudent(req);
        const say = display(speechText(parsed.say));
        if (!say) throw Object.assign(new Error(), { kind: "schema" });
        parsed.say = say;
        const base = body.plan && parsed.phase ? planBoard(body.topic, parsed.phase) : boardFromTopic(body.topic, say, step);
        if (!base.some(b => b.type === "text")) base.splice(2, 0, { type: "text", text: say });
        const additions = parsed.board ?? [];
        const board = base.filter(b => b.type !== "steps" || !additions.some(extra => extra.type === "steps"));
        const spoken = parsed.spoken && display(parsed.spoken);
        const result = { say, ...(parsed.practiceFinished ? { practiceFinished: true } : {}), ...(spoken && stripStress(spoken) === say ? { spoken } : {}), phase: parsed.phase, step, board: [...board, ...additions],
          chips: ["Повтори", "Не знаю, подскажи"], stepLabel: parsed.done ? "Тема пройдена" : body.verified ? "Урок" : "Практика без зачёта",
          done: parsed.done, demo: false, pause: false, billing };
        if (turn) study.recordLesson(session.student_id, body, parsed, intent === "answer" && !!userText.trim(), turn, result);
        timing("lesson", started);
        start();
        phraseStream(text => send("phrase", { text })).finish(say);
        send("token", { text: say });
        finish(result);
      } catch (error) {
        study.failTurn(turn);
        if (error instanceof AccountError) throw error;
        const kind = ["schema","length","refusal","truncated","idle","empty","provider","quota","protocol"].includes(error.kind) ? error.kind : "transport";
        timing("lesson", started, kind);
        finish({ say: "Ответ не завершён. Повторите этот же ход.", board: [], chips: [], stepLabel: "Сбой", done: false,
          demo: false, pause: true, failed: true, reason: kind, billing });
      }
    };
    if (body.verified) await perform();
    else if (!await runProvider("LESSON", account, req, res, perform)) study.failTurn(turn);
  }

  function replayHomework(res, previous, digest) {
    if (previous.digest !== digest) throw new AccountError(409, "Эта попытка относится к другому заданию или ответу.");
    if (previous.status === "succeeded") return sendJson(res, 200, JSON.parse(previous.result));
    if (previous.status === "failed") return sendJson(res, 502, { status: "failed", error: "Проверка не удалась. Повторите." });
    if (previous.status === "unknown" || now() - previous.started_at > 120_000)
      return sendJson(res, 410, { status: "unknown", error: "Результат неизвестен. Ответ сохранён в форме." });
    sendJson(res, 409, { status: "pending", error: "Ответ ещё проверяется. Запросите результат повторно." });
  }

  async function homeworkTurn(req, res) {
    const raw = await readBody(req, 64_000);
    const body = parseJson(raw);
    const { user_id: account, student_id: student } = accountRoutes.authorizeLesson(req);
    if (typeof body.userText !== "string" || body.userText.length > 500 ||
        (body.task !== undefined && (typeof body.task !== "string" || body.task.length > 1200)))
      throw new AccountError(422, "Проверьте условие и ответ.");
    const userText = body.userText;
    const guided = wantsReadyAnswer(userText) || body.paused === true;
    if (guided || !modelReady(env)) {
      if (!accept("HOMEWORK", account, req, res)) return;
      const say = guided ? (body.paused ? "Задание на паузе. К модели не обращаюсь." : GUIDE_LINE) :
        "Ключ модели не задан. Напишите, что уже получилось, а я подскажу следующий вопрос без готового ответа.";
      sendJson(res, 200, { say, struggles: "", done: false, ...(guided ? { guided } : { demo: true }) });
      return;
    }

    const attempt = body.attemptId;
    if (typeof attempt !== "string" || !/^[a-zA-Z0-9-]{16,64}$/.test(attempt)) throw new AccountError(400, "Нужен идентификатор попытки. Обновите парту.");
    const task = String(body.task ?? "").slice(0, 1200);
    const digest = createHash("sha256").update(JSON.stringify([task, userText])).digest("hex");
    const previous = study.homeworkAttempt(student, attempt);
    if (previous) return replayHomework(res, previous, digest);
    if (!accept("HOMEWORK", account, req, res)) return;
    if (!study.claimHomework(student, attempt, digest)) return replayHomework(res, study.homeworkAttempt(student, attempt), digest);

    // A disconnected client can retrieve the result using the same attempt.
    const started = study.homeworkAttempt(student, attempt).started_at;
    const accepted = await runProvider("HOMEWORK", account, req, res, async (fetchProvider, signal, report) => {
      let parsed;
      const begin = performance.now();
      const profile = accounts.student(account, student);
      try {
        const messages = [
          { role: "system", content: homeworkSystem() },
          { role: "user", content: redact(`Условие: ${task}\nОтвет ученика: ${userText}`, profile) },
        ];
        parsed = parseTutorJson(await streamCompletion(env, messages, fetchProvider, signal, "homework", report), true);
      } catch { /* a retry must query the persisted attempt */ }
      timing("homework", begin, parsed ? "ok" : "provider");
      if (!parsed) {
        const failed = { status: "failed", error: "Проверка не удалась. Повторите." };
        study.completeHomework(student, attempt, task, failed, null, started, "failed");
        return sendJson(res, 502, failed);
      }
      const result = { status: "succeeded", say: parsed.say, struggles: "", done: !!parsed.done };
      study.completeHomework(student, attempt, redact(task, profile), result, userText.trim() ? parsed : null, started);
      sendJson(res, 200, result);
    }, true);
    if (!accepted) study.releaseHomework(student, attempt);
  }

  const jobs = new Set();
  const lag = monitorEventLoopDelay({ resolution: 20 });
  lag.enable();
  const maintenance = setInterval(() => {
    const start = performance.now();
    try {
      study.prune();
      const wal = dataFile === ":memory:" ? 0 : statSync(dataFile + "-wal", { throwIfNoEntry:false })?.size ?? 0;
      (options.log ?? console.info)("maintenance", {
        stage:"cleanup", ms:Math.round(performance.now()-start),
        loopP99ms:Math.round(lag.percentile(99)/1e6), walBytes:wal,
      });
    } catch { timing("cleanup",start,"database"); }
    finally { lag.reset(); }
  }, 3600000).unref();
  function track(promise) {
    jobs.add(promise);
    promise.then(() => jobs.delete(promise), () => jobs.delete(promise));
    return promise;
  }
  const server = http.createServer({ headersTimeout: 15_000, requestTimeout: 60_000 }, (req, res) => {
    track(dispatch(req, res).catch(error => fail(error, res)));
  });
  function fail(error, res) {
    const status = error?.status || (error?.errcode === 5 ? 503 : 500);
    if (res.destroyed || res.writableEnded) return;
    if (res.headersSent) {
      res.end('event: error\ndata: {"failed":true}\n\n');
      return;
    }
    const message = error instanceof AccountError ? error.message :
      status === 413 ? "Слишком большой запрос." : "Сервер не смог обработать запрос.";
    sendJson(res, status, { error: message, ...(status === 409 && error.turnPending ? { status: "pending" } : {}) });
  }
  async function dispatch(req, res) {
    applyCors(req, res, origins);
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }
    let url;
    try {
      url = new URL(req.url ?? "/", "http://127.0.0.1");
    } catch {
      sendJson(res, 400, { error: "Некорректный адрес запроса." });
      return;
    }
    const route = url.pathname.replace(/\/$/, "") || "/";
    if (route === "/api/payments/webhook" && req.method === "POST") {
      if (!accept("WEBHOOK",limits.clientIp(req),req,res)) return;
      await payments.webhook(parseJson(await readBody(req, 64000)));
      return sendJson(res,200,{ok:true});
    }
    if (route.startsWith("/api/admin/")) {
      const ip = limits.clientIp(req);
      if (!accept("ADMIN",ip,req,res)) return;
      const body = req.method === "POST" ? parseJson(await readBody(req,8000)) : undefined;
      const result = await operators(route,req,url,body,ip);
      if (result.csv) {
        res.writeHead(200, {"Content-Type":"text/csv; charset=utf-8","Cache-Control":"no-store",
          "Content-Disposition":'attachment; filename="demand.csv"'});
        return res.end(result.csv);
      }
      return sendJson(res, result.code ? 201 : 200, result);
    }
    if (route.startsWith("/api/account/") || route.startsWith("/api/student/")) {
      return accountRoutes.route(req, res, url);
    }
    if (req.method === "POST" && ["/api/lesson", "/api/stt", "/api/tts", "/api/homework/photo", "/api/homework/turn"].includes(route)) {
      if (!accept("GATE", limits.clientIp(req), req, res)) return;
      try {
        accountRoutes.authorizeLesson(req, false);
      } catch (error) {
        fail(error, res);
        return;
      }
    }
    if (req.method === "GET" && route === "/api/health") {
      sendJson(res, 200, healthBody(env, billingEnabled));
      return;
    }
    if (req.method === "POST" && (route === "/api/billing" || route === "/api/pulse")) {
      return readBody(req, 8_000)
        .then((raw) => {
          const body = parseJson(raw);
          const hwid = cleanHwid(body.hwid);
          if (!hwid) {
            sendJson(res, 400, { error: "Нет идентификатора устройства." });
            return;
          }
          if (!accept("LIGHT", hwid, req, res, route)) return;
          const billing = route === "/api/pulse" ? ledger.touch(hwid) : ledger.peek(hwid);
          sendJson(res, 200, billing);
        });
    }
    if (req.method === "POST" && route === "/api/lesson") {
      return lesson(req, res);
    }
    if (req.method === "POST" && route === "/api/stt") {
      const format = String(req.headers["x-audio-format"] ?? "lpcm").toLowerCase();
      return readBody(req, format === "oggopus" ? 1_000_000 : 2_880_000)
        .then(async (audio) => {
          const { user_id: account } = accountRoutes.authorizeLesson(req);
          if (!accept("STT", account, req, res)) return;
          const mime = String(req.headers["content-type"] ?? "application/octet-stream").split(";")[0].trim().toLowerCase();
          const signature = audio.toString("latin1", 0, 4);
          const container = ["RIFF", "OggS"].includes(signature) || signature.startsWith("ID3") ||
            audio.toString("latin1", 4, 8) === "ftyp" || (audio.length >= 4 && audio.readUInt32BE(0) === 0x1a45dfa3);
          const pcm = format === "lpcm" && mime === "application/octet-stream" && !container;
          const opus = format === "oggopus" && mime === "audio/ogg" && signature === "OggS";
          const sampleRate = pcm ? Number(req.headers["x-sample-rate"] ?? 16000) : null;
          const validRate = [8000, 16000, 48000].includes(sampleRate);
          const durationMs = opus ? opusDurationMs(audio) : validRate ? audio.length * 500 / sampleRate : null;
          console.info("stt_input", { format: pcm || opus ? format : "unknown", sampleRate: validRate ? sampleRate : null,
            bytes: audio.length, durationMs });
          if ((!pcm && !opus) || (opus && durationMs === null)) {
            sendJson(res, 415, { error: "Нужен LPCM 16-bit mono без контейнера или OGG/Opus." });
            return;
          }
          if (!durationMs || durationMs > 30000 || (pcm && audio.length % 2)) {
            sendJson(res, 400, { error: "Нужна запись до 30 секунд. Для LPCM допустимы частоты 8000, 16000 и 48000 Гц." });
            return;
          }
          const recognizeAudio = async (fetchProvider, _signal, report) => {
            const started = performance.now();
            const result = await speechWithBudget("STT",req,env,(config,charge)=>
              recognize(config,audio,format,sampleRate,fetchProvider,()=>charge(durationMs/1000)));
            if (result.available && !result.error) report?.({ engine:result.engine,seconds:durationMs/1000,input: Math.ceil(durationMs/1000), output: 0 });
            timing("stt", started, result.error ? "provider" : result.available ? "ok" : "configuration");
            if (result.available && !result.error && !result.text) {
              result.retryAfterMs = Math.max(0, numberEnv(env.RATE_MIN_GAP_MS, 800) - Math.floor(performance.now() - started));
            }
            sendJson(res, !result.available ? 503 : result.error ? 502 : 200, result);
          };
          if (speechReady(env) || ["local","mock"].includes(env.STT_PROVIDER)) await runProvider("STT", account, req, res, recognizeAudio);
          else await recognizeAudio(fetchImpl);
        });
    }
    if (req.method === "POST" && route === "/api/tts") {
      return readBody(req, 16_000)
        .then(async (raw) => {
          const body = parseJson(raw);
          const session = accountRoutes.authorizeLesson(req);
          const account = session.user_id;
          if (!accept("TTS", account, req, res)) return;
          if (typeof body.text !== "string" || body.text.length > 4000 || /reasoning_content|<\/?think/i.test(body.text))
            throw new AccountError(422, "Проверьте текст для озвучки.");
          const spoken = redact(speechText(body.text, true), accounts.student(account, session.student_id));
          if (!spoken) {
            sendJson(res, 400, { error: "Пустая фраза." });
            return;
          }
          const mode = lessonMode(accounts.student(account, session.student_id));
          const enabled = env.PROVIDERS_ENABLED === undefined || env.PROVIDERS_ENABLED === "true";
          const speechEnv = env.TTS_PROVIDER==="local" && db.prepare("SELECT 1 FROM voice_fallback WHERE session=?").get(session.id)
            ? {...env,TTS_PROVIDER:"yandex"} : env;
          const ready = speechReady(env) || ["local","mock"].includes(speechEnv.TTS_PROVIDER);
          const cached = enabled && ready ? await synthesize(speechEnv, spoken, null, mode) : null;
          const synthesizeAudio = async (fetchProvider, signal, report) => {
            const started = performance.now();
            const result = cached ?? await speechWithBudget("TTS",req,speechEnv,(config,charge)=>
              synthesize(config, spoken, fetchProvider, mode, signal,
              () => {
                db.prepare("INSERT OR IGNORE INTO voice_fallback VALUES (?)").run(session.id);
                if (!res.headersSent) res.setHeader("X-Voice-Fallback","yandex");
              },charge));
            if (result.engine==="local" && speechEnv.TTS_PROVIDER!=="local")
              res.setHeader("X-Voice-Fallback","local");
            if (result.cached) limits.cacheHit("TTS");
            if (result.audio) report?.({ engine:result.engine,cached: !!result.cached, input: result.characters ?? 0, output: 0 });
            timing(result.cached ? "tts_cache" : "tts", started, result.audio ? "ok" : "provider");
            if (!result.available || !result.audio) {
              sendJson(res, result.available ? 502 : 503, { available: false, message: result.message || result.error });
              return;
            }
            res.writeHead(200, {
              "Content-Type": result.contentType,
              "Content-Length": result.audio.length,
              "Cache-Control": "no-store",
            });
            res.end(result.audio);
          };
          if (!cached && ready) await runProvider("TTS", account, req, res, synthesizeAudio);
          else await synthesizeAudio(fetchImpl);
        });
    }
    if (req.method === "POST" && route === "/api/parent/session") {
      const hwid = cleanHwid(req.headers["x-hwid"]);
      if (!hwid) {
        sendJson(res, 400, { error: "Нет идентификатора устройства." });
        return;
      }
      if (!accept("PARENT", hwid, req, res)) return;
      return readBody(req, 8_000)
        .then(async (raw) => {
          const { status, ...result } = await parent.issue(hwid, parseJson(raw));
          if (status === 403 || result.enrollmentRequired) accounts.audit("legacy_pin_failure", limits.clientIp(req));
          sendJson(res, status, result);
        });
    }
    if (route === "/api/profiles" || route === "/api/profiles/delete") {
      const hwid = cleanHwid(req.headers["x-hwid"]);
      if (!hwid || !parent.allows(hwid, req.headers.authorization)) {
        sendJson(res, 401, { error: "Войдите по родительскому ПИН." });
        return;
      }
      if (!accept("LIGHT", hwid, req, res, "profiles")) return;
      if (req.method === "GET" && route === "/api/profiles") {
        sendJson(res, 200, { profiles: profiles.list(hwid), deletedIds: profiles.deleted(hwid) });
        return;
      }
      if (req.method === "POST") {
        return readBody(req, route === "/api/profiles/delete" ? 8_000 : 200_000)
          .then((raw) => {
            if (!parent.allows(hwid, req.headers.authorization)) {
              sendJson(res, 401, { error: "Войдите по родительскому ПИН." });
              return;
            }
            const body = parseJson(raw);
            if (route === "/api/profiles/delete") {
              if (typeof body.id !== "string" || !body.id) {
                sendJson(res, 400, { error: "Нужен профиль." });
                return;
              }
              sendJson(res, 200, { profiles: profiles.remove(hwid, body.id, body.revision) });
              return;
            }
            if (!body.profile?.id || isAccountStudentId(String(body.profile.id).slice(0, 40)) || !body.profile?.name) {
              sendJson(res, 400, { error: "Нужны имя и профиль." });
              return;
            }
            const saved = profiles.save(hwid, {
              revision: body.profile.revision,
              id: String(body.profile.id).slice(0, 40),
              name: String(body.profile.name).slice(0, 40),
              profileId: String(body.profile.profileId ?? "primary").slice(0, 40),
              grade: String(body.profile.grade ?? "").slice(0, 12),
              modules: Array.isArray(body.profile.modules) ? body.profile.modules.slice(0, 40) : [],
              place: body.profile.place ?? null,
              history: Array.isArray(body.profile.history) ? body.profile.history.slice(0, 40) : [],
              reports: Array.isArray(body.profile.reports) ? body.profile.reports.slice(0, 20) : [],
            });
            sendJson(res, 200, { profile: saved });
          });
      }
    }
    if (req.method === "POST" && route === "/api/modules/parse") {
      if (!accept("PROGRAM", limits.clientIp(req), req, res)) return;
      return readBody(req, 16_000)
        .then(async (raw) => {
          if (res.destroyed) return;
          const body = parseJson(raw);
          if (typeof body.url !== "string" || body.url.length > 2000 ||
              ["id","title","subject","level","pageUrl"].some(field => field in body &&
                (typeof body[field] !== "string" || body[field].length > 1000)))
            throw new AccountError(422,"Проверьте параметры программы.");
          const fileUrl = body.url;
          const { text, source } = await loadProgram(fileUrl, res);
          if (res.destroyed) return;
          const page = isFopFile(fileUrl) ? fopPage : String(body.pageUrl ?? "").slice(0, 180);
          const module = moduleFromOutline(
            {
              id: String(body.id ?? "program").slice(0, 40),
              title: String(body.title ?? "Программа").slice(0, 120),
              level: String(body.level ?? "").slice(0, 40),
              subject: String(body.subject ?? "").slice(0, 80),
              sourceHost: source ? new URL(source).hostname : "",
              sourceNote: `Страница источника: ${page}`,
              sourceUrl: source ?? page,
              preschool: isFopFile(fileUrl),
            },
            text,
          );
          if (!module) {
            sendJson(res, 422, { error: "В файле не нашлось разделов и тем. Откройте его на сайте источника." });
            return;
          }
          sendJson(res, 200, { module });
        })
        .catch((error) => error instanceof ProgramError ? sendJson(res, error.status, { error: error.message }) : fail(error, res));
    }
    if (req.method === "POST" && route === "/api/homework/photo") {
      return readBody(req, 6_000_000)
        .then(async (raw) => {
          const body = parseJson(raw);
          const { user_id: account, student_id: id } = accountRoutes.authorizeLesson(req);
          const image = String(body.image ?? "");
          if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(image)) {
            sendJson(res, 400, { error: "Нужно фото JPEG, PNG или WebP." });
            return;
          }
          if (image.length > 5_500_000) {
            sendJson(res, 413, { error: "Фото больше 5,5 МБ." });
            return;
          }
          if (!accept("PHOTO", account, req, res)) return;
          const readPhoto = async (fetchProvider, signal, report) => {
            const started = performance.now();
            const seen = await readHomeworkPhoto(env, image, fetchProvider, signal, accounts.student(account, id), report);
            timing("photo", started, seen.ok ? "ok" : seen.invalid ? "format" : "unavailable");
            sendJson(res, seen.ok ? 200 : seen.invalid ? 422 : 503, seen);
          };
          if (healthBody(env).visionReady) await runProvider("PHOTO", account, req, res, readPhoto);
          else await readPhoto(fetchImpl);
        });
    }
    if (req.method === "POST" && route === "/api/homework/turn") {
      return homeworkTurn(req, res);
    }
    sendJson(res, 404, { error: "Нет такого адреса." });
  }

  server.drained = new Promise(resolve => server.once("close", async () => {
    clearInterval(maintenance);
    lag.disable();
    while (jobs.size) await Promise.allSettled([...jobs]);
    ledger.close();
    db.close();
    resolve();
  }));
  return server;
}

export function listen(options = {}) {
  const env = options.env ?? process.env;
  const port = numberEnv(env.PORT, 8787);
  const host = String(env.HOST ?? "127.0.0.1");
  const server = createApp(options);
  return new Promise((resolve) => {
    server.listen(port, host, () => resolve(server));
  });
}
