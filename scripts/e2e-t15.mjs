import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createApp } from "../server/app.mjs";
import { requestInMemory } from "./in-memory-http.mjs";
import { lessonHarness } from "./check-t13.ts";
import { countdown, tariffs, trialCountdown, validStudent } from "../src/app/cabinet.ts";
import { escapeHtml } from "../src/app/board.ts";

const operator = randomUUID();
let now = Date.UTC(2026,1,1,23,59,59), code, attempts = 0;
const server = createApp({
  env:{ MODEL_PROVIDER:"deepseek", DEEPSEEK_API_KEY:randomUUID(), DEEPSEEK_MODEL:"mock",
    TTS_PROVIDER:"local", STT_PROVIDER:"local", TRIAL_MINUTES:"0.05", BILLING_SIMULATION:"true",
    ADMIN_OPERATORS:JSON.stringify([{id:"owner",role:"reader",token:operator}]) },
  dataFile:":memory:", salt:randomUUID(), now:()=>now, log(){},
  mailContact:async (_,value)=>{code=value;},
  async fetchImpl(url) {
    attempts++;
    if (url.startsWith("http://127.0.0.1:8791")) return Response.json({text:"Свет"});
    if (url.startsWith("http://127.0.0.1:8792")) return new Response("RIFF0000WAVE"+"0".repeat(50));
    assert.match(url,/chat\/completions$/);
    const content = JSON.stringify({say:"Зачем нужен свет?",verdict:"ungraded",done:false});
    const frame = { choices:[{delta:{content},finish_reason:"stop"}],usage:{prompt_tokens:40,completion_tokens:12} };
    return new Response("data: "+JSON.stringify(frame)+"\n\ndata: [DONE]\n\n");
  },
});
async function api(path,token,body,status=200) {
  const pcm = Buffer.isBuffer(body);
  const response = await requestInMemory(server,"http://test.local/api/"+path,{
    method:body===undefined?"GET":"POST",
    headers:{"Content-Type":pcm?"application/octet-stream":"application/json",
      ...(token?{Authorization:"Bearer "+token}:{})},
    body:pcm?body:JSON.stringify(body),
  });
  assert.equal(response.status,status,path);
  if (response.headers.get("content-type").includes("json")) return response.json();
  return response.text();
}
try {
  const credentials = {login:"family@example.test",password:randomUUID()};
  const parent = (await api("account/register",null,credentials,201)).accessToken;
  const profile = {name:"Аня",profileId:"middle",grade:"7"};
  await api("account/students",parent,profile,403);
  await api("account/contact/request",parent,{});
  await api("account/contact/confirm",parent,{code});
  const {student} = await api("account/students",parent,profile,201);
  const child = (await api("account/student/session",parent,{id:student.id},201)).accessToken;
  const lesson = {topic:{title:"Свет",goals:["Понять"],facts:["Лист ловит свет"],questions:["Зачем?"]},userText:""};
  assert.match(await api("lesson",child,lesson),/Зачем нужен свет/);
  await api("tts",child,{text:"Свет"});
  await api("stt",child,Buffer.alloc(16000));
  const activity = {activityId:randomUUID()};
  const trial = (await api("student/activity",child,activity)).billing;
  assert.equal(trial.remainingMs,3000);
  now += 3000;
  const denied = await api("student/activity",child,activity,403);
  for (const route of ["tts","stt","lesson","homework/photo","homework/turn"])
    await api(route,child,{hwid:randomUUID(),paid:true},403);
  assert.equal(attempts,3);
  const cabinet = await api("student/cabinet",child);
  assert.equal(cabinet.access.billing.resetAt-now,86400000-3000);
  let callbacks, stopped = false;
  const {context,desk} = lessonHarness({stopListen(){},stopSpeak(){stopped=true;},
    speak(_,hooks){callbacks=hooks; hooks.onStart();}});
  Object.assign(context,{accountRequest:async()=>cabinet,validStudent,studentView:null,escapeHtml,tariffs,countdown});
  context.localStorage.getItem = ()=>null;
  context.speak("Зачем нужен свет?");
  await context.showRestriction(denied.error);
  assert.ok(desk.speaking && !stopped && !context.activeDesk(desk));
  callbacks.onEnd();
  assert.ok(stopped && !desk.speaking);
  const wall = context.connectionBox("account",desk.accessError);
  assert.match(wall,/Следующая пробная сессия через 23:59:57/);
  assert.match(wall,/490 ₽/);
  assert.match(trialCountdown(999),/00:00:01/);
  assert.match(trialCountdown(0),/обновилось/);
  const purchase = {plan:"start",operation:randomUUID()};
  assert.equal((await api("account/checkout",parent,purchase)).state,"succeeded");
  await api("account/checkout",parent,purchase);
  assert.match(await api("lesson",child,lesson),/Зачем нужен свет/);
  assert.equal((await api("student/cabinet",child)).access.billing.remainingLessons,7);
  const {session} = await api("admin/session",operator,{});
  const {costs} = await api("admin/promos",session);
  const row = op=>costs.find(r=>r.operation===op);
  assert.equal(row("LESSON").input,80);
  assert.equal(row("LESSON").output,24);
  assert.equal(row("LESSON").units,104);
  assert.equal(row("LESSON").lessons,2);
  assert.equal(row("STT").input,0.5);
  assert.equal(row("TTS").engine,"local");
  assert.equal(row("TTS").requests,1);
  assert.equal(row("TTS").input,4);
  console.log("t15 e2e OK");
} finally {
  server.close();
  await server.drained;
}
