import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { buildSync } from "esbuild";
import { CLOUD, endpoint } from "../src/app/mode.ts";

for (const value of [CLOUD, CLOUD+".", "http://remote.test", "https://x@y.test", "https://x.test/?key=x"])
  assert.throws(()=>endpoint(value));
assert.throws(()=>endpoint("https://remote.test",true));
assert.equal(endpoint("http://localhost:8791/",true),"http://localhost:8791");

// Run the actual boot path with no network or native permissions.
const noop = ()=>{};
const bundle = buildSync({entryPoints:["src/app/main.ts"],bundle:true,format:"iife",write:false,
  external:["*.css","../modules/import-file.ts"],define:{"import.meta.env":"ENV"}}).outputFiles[0].text;
for (const [desktop,flag,hostname,enabled,saved] of [
  [false,undefined,"web.test",false],[false,"true",new URL(CLOUD).hostname,false],
  [false,"true","private.test",true],[true,undefined,"tauri.localhost",true],
  [false,"true","private.test",true,"own"],[false,"true","private.test",true,"cloud"]
]) {
  const calls:string[] = [];
  const buttons = new Map();
  let dialog,click,reloads=0;
  let stored = saved==="own" ? JSON.stringify({base:"https://model.test",model:"mock",token:crypto.randomUUID(),speech:"browser"}) :
    saved==="cloud" ? '"cloud"' : null;
  class Element {
    closest(selector){return selector==="[data-action]" ? {dataset:{action:"mode"}} : null;}
  }
  const root = {innerHTML:"",textContent:"",addEventListener:(event,fn)=>{if(event==="click")click=fn;},querySelector:()=>null};
  const form = {hidden:true,elements:{namedItem:()=>({})},querySelector:()=>({focus:noop,dispatchEvent:noop}),reset:noop};
  const document = {documentElement:{dataset:{}},body:{append:noop,classList:{toggle:noop}},
    querySelector:s=>s==="#app"?root:null,querySelectorAll:()=>[],addEventListener:noop,
    createElement:()=>({setAttribute:noop,showModal(){dialog=this;},querySelector:s=>s==="form"?form:{
      addEventListener:(_,cb)=>buttons.set(s,cb)}})};
  const storage = {getItem:()=>null,setItem:noop,removeItem:noop};
  const window = {addEventListener:noop,setInterval:noop,...(desktop?{__TAURI_INTERNALS__:{},
    __TAURI__:{core:{invoke:async(cmd,args)=>{
      if(cmd==="shell_state")return {pinSet:true};
      if(cmd==="load_mode")return stored;
      if(cmd==="save_mode")stored=args.data;
    }}}}:{})};
  const sample = crypto.randomUUID();
  class FormData {
    *[Symbol.iterator]() {
      yield* Object.entries({token:sample,base:"https://model.test",model:"mock",speech:"text"});
    }
  }
  runInNewContext(bundle,{Element,Event,FormData,window,document,require:noop,location:{hostname,search:"",reload:()=>reloads++},
    ENV:{BASE_URL:"/",VITE_ALLOW_OWN_KEYS:flag},localStorage:storage,sessionStorage:{...storage,getItem:k=>k==="airf-mode-v1"?stored:null,removeItem:k=>{if(k==="airf-mode-v1")stored=null;},setItem(k,v){if(k==="airf-mode-v1")stored=v;}},
    navigator:{},crypto,URL,URLSearchParams,performance,AbortController,AbortSignal,TextEncoder,Headers,Response,
    fetch:async url=>{calls.push(url);return new Response(null,{status:503});}});
  await new Promise(resolve=>setImmediate(resolve));
  if(saved){
    assert.ok(!dialog && root.innerHTML.includes('data-action="mode"'));
    if(saved==="own"){
      assert.ok(root.innerHTML.includes("Свои ключи"));
      assert.ok(calls.every(url=>url.startsWith("/modules/")));
    } else {
      assert.ok(calls.includes(CLOUD+"/api/health"));
    }
    click({target:new Element()});
    assert.ok(dialog);
    if(saved==="own"){
      assert.ok(dialog.innerHTML.includes("Очистить ключи") && !dialog.innerHTML.includes(JSON.parse(stored).token));
      buttons.get("#clear")();
      await new Promise(resolve=>setImmediate(resolve));
      assert.ok(stored===null);
    } else {
      buttons.get("#personal")();
      assert.equal(form.hidden,false);
      form.onsubmit({preventDefault:noop});
      await new Promise(resolve=>setImmediate(resolve));
      assert.ok(JSON.parse(stored).token===sample && reloads===1);
    }
    continue;
  }
  assert.equal(Boolean(dialog),enabled);
  if(enabled){
    assert.deepEqual(calls,[]);
    assert.match(dialog.innerHTML,/Войти в AI Репетитор/);
    assert.match(dialog.innerHTML,/Свои ключи/);
    buttons.get("#personal")();
    assert.equal(form.hidden,false);
    buttons.get("#cloud")();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(stored,'"cloud"');
    assert.equal(reloads,1);
  } else {
    assert.match(root.innerHTML,/Добро пожаловать/);
    assert.doesNotMatch(root.innerHTML,/Свои ключи/);
  }
}
console.log("t16 boot OK");
