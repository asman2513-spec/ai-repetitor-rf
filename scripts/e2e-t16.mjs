import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createApp } from "../server/app.mjs";
import { requestInMemory } from "./in-memory-http.mjs";

const owner = randomUUID(), token = randomUUID(), yandex = randomUUID();
const privateValues = [owner,token,yandex];
const clean = value => !privateValues.some(secret => String(value).includes(secret));
const log = globalThis.console;
let leaked = false;
globalThis.console = new Proxy(log,{get:()=> (...args)=>{if(!clean(JSON.stringify(args))) leaked=true;}});
let code, turns=0, now=Date.now();
const question = "Свет нужен растениям для роста. Для чего нужен свет?";
const answer = "Для роста растений";
const summary = "Верно! Свет помогает растениям расти.";
const server = createApp({
  env:{MODEL_PROVIDER:"deepseek",DEEPSEEK_API_KEY:owner,DEEPSEEK_MODEL:"mock"},
  now:()=>now,dataFile:":memory:",salt:randomUUID(),mailContact:async(_,v)=>{code=v;},log:console.info,
  async fetchImpl(){
    const done = ++turns===4;
    const content = JSON.stringify({say:done?summary:question,verdict:done?"correct":"ungraded",done});
    return new Response("data: "+JSON.stringify({choices:[{delta:{content},finish_reason:"stop"}]})+"\n\ndata: [DONE]\n\n");
  }
});
const original = fetch;
try {
  let vault, nativeCalls=0;
  globalThis.window={__TAURI_INTERNALS__:{},__TAURI__:{core:{invoke:async(cmd,args)=>{
    if(cmd==="load_mode") return vault;
    if(cmd==="save_mode") {vault=args.data;return;}
    if(cmd==="provider_post"){
      assert.ok(args.url==="https://model.test/v1/chat/completions" && args.headers.Authorization==="Bearer "+token);
      const done=++nativeCalls===2;
      return Response.json({choices:[{message:{content:JSON.stringify({say:done?summary:question,done})}}]}).arrayBuffer();
    }
    throw Error();
  }}}};
  const mode=await import("../src/app/mode.ts");
  const {streamLesson,fetchHealth}=await import("../src/app/server-client.ts");
  const {personalSpeech}=await import("../src/app/personal.ts");
  await mode.saveMode("cloud");
  assert.ok(await mode.initializeMode());
  const signal = new AbortController().signal;
  const topic = {title:"Свет",goals:["Понять"],facts:["Лист ловит свет"],questions:["Зачем нужен свет?"]};
  async function lesson(base,authorization,count){
    const history=[];
    for(let step=0;step<count;step++){
      now+=5000;
      let spoken;
      const result=await streamLesson({base,authorization,signal,topic,history,step,address:"ты",level:"starter",
        userText:step?answer:"",onToken:text=>spoken=text});
      assert.ok(clean(JSON.stringify(result)));
      assert.equal(result.done,step===count-1);
      assert.equal(spoken,result.say);
      if(!step)assert.ok(result.say.includes("Для чего"));
      if(result.done)assert.ok(result.say.includes("Верно"));
      if(step)history.push({role:"user",text:answer});
      history.push({role:"tutor",text:result.say});
    }
  }
  globalThis.fetch=async(url,init)=>{
    assert.ok(url.startsWith(mode.CLOUD+"/api/") && clean(JSON.stringify(init)));
    const response=await requestInMemory(server,url,init);
    assert.ok(clean(await response.clone().text()));
    return response;
  };
  async function api(path,auth,body){
    const response=await fetch(mode.CLOUD+"/api/"+path,{method:"POST",headers:{"Content-Type":"application/json",
      ...(auth?{Authorization:"Bearer "+auth}:{})},body:JSON.stringify(body)});
    assert.ok(response.ok,path);
    return response.json();
  }
  const parent=(await api("account/register",null,{login:"family@example.test",password:randomUUID()})).accessToken;
  await api("account/contact/request",parent,{});
  await api("account/contact/confirm",parent,{code});
  const {student}=await api("account/students",parent,{name:"Аня",profileId:"middle",grade:"7"});
  const child=(await api("account/student/session",parent,{id:student.id})).accessToken;
  await lesson(mode.CLOUD,"Bearer "+child,4);
  assert.equal(turns,4);

  const cfg={base:"https://model.test/v1",token,model:"mock",speech:"local",
    whisper:"http://127.0.0.1:8791",piper:"http://127.0.0.1:8792"};
  await mode.saveMode({...cfg});
  assert.ok((await mode.readMode()).token===token);
  let nativeFetch=0;
  globalThis.fetch=async()=>{nativeFetch++;throw Error();};
  await mode.initializeMode();
  await lesson(mode.PRIVATE,undefined,2);
  assert.equal(nativeFetch,0);
  assert.equal(nativeCalls,2);
  await mode.saveMode(null);
  assert.ok(vault===null);
  delete globalThis.window;
  const tab=new Map();
  globalThis.sessionStorage={getItem:k=>tab.get(k),setItem:(k,v)=>tab.set(k,v),removeItem:k=>tab.delete(k)};
  let requests=0,unexpected=0;
  globalThis.fetch=async(url,init)=>{
    requests++;
    assert.equal(init.redirect,"error");
    assert.equal(init.credentials,"omit");
    if(url===cfg.base+"/chat/completions"){
      assert.ok(init.headers.Authorization==="Bearer "+token && clean(init.body));
      const {messages}=JSON.parse(init.body);
      const done=messages.at(-1).content===answer;
      if(done)assert.ok(messages.some(m=>m.role==="assistant"&&m.content===question));
      return Response.json({choices:[{message:{content:JSON.stringify({say:done?summary:question,done})}}]});
    }
    if(url===cfg.whisper || url===cfg.piper){
      assert.ok(!init.headers.Authorization);
      return url===cfg.whisper?Response.json({text:answer}):new Response("RIFF0000WAVE");
    }
    if(["tts.api.cloud.yandex.net","stt.api.cloud.yandex.net"].includes(new URL(url).hostname)){
      assert.ok(init.headers.Authorization==="Api-Key "+yandex);
      return url.includes("stt:")?Response.json({result:answer}):new Response("OggS");
    }
    unexpected++;throw Error();
  };
  for(const speech of ["local","yandex"]){
    await mode.saveMode({...cfg,speech,yandex,folder:"folder"});
    await mode.initializeMode();
    assert.ok((await fetchHealth(mode.PRIVATE)).speechReady);
    await lesson(mode.PRIVATE,undefined,2);
    assert.ok((await personalSpeech("tts",question,signal)).ok);
    assert.equal((await (await personalSpeech("stt",new ArrayBuffer(16),signal)).json()).text,answer);
  }
  assert.equal(requests,8);
  assert.equal(unexpected,0);
  globalThis.fetch=async()=>{throw Error(token)};
  await assert.rejects(personalSpeech("tts",question,signal),e=>clean(e.message));
  await mode.saveMode("cloud");
  assert.ok([...tab.values()].every(clean));
  await mode.saveMode(null);
  assert.equal(tab.size,0);
  assert.equal(leaked,false);
} finally {
  globalThis.console=log;
  globalThis.fetch=original;
  server.close();
  await server.drained;
}
console.log("t16 e2e OK");
