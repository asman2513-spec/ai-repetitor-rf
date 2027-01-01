import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { zipSync, strToU8 } from "fflate";
import { moduleFromPlain, textFromDocx } from "../src/modules/import-text.ts";
import { moduleFromFile } from "../src/modules/import-file.ts";
import { isEduModule } from "../src/modules/schema.ts";
import { answerMovesDemo } from "../src/lesson/demo-step.ts";
import { lessonMode, adultInstruction } from "../server/dialogue.mjs";

const math = JSON.parse(readFileSync(new URL("../public/modules/demo-math.json",import.meta.url),"utf8"));
assert.ok(isEduModule(math));
const topic = math.chapters[0].paragraphs[0].topics[0];
assert.ok(answerMovesDemo(topic,1,"4"));
assert.ok(!answerMovesDemo(topic,1,"2"));
assert.ok(!isEduModule({...math,chapters:[null]}));
assert.ok(!isEduModule({...math,chapters:[...math.chapters,...math.chapters]}));
const prefix = "A".repeat(13000);
assert.notEqual(moduleFromPlain("Файл", prefix+"B",false).id,moduleFromPlain("Файл",prefix+"C",false).id);
assert.throws(() => textFromDocx(zipSync({ "word/document.xml":strToU8("A".repeat(4000001)) })));
assert.throws(() => textFromDocx(zipSync({ "word/document.xml":strToU8("<!DOCTYPE foo>") })));
await assert.rejects(moduleFromFile(new File([new Uint8Array(12000001)],"big.pdf")), /12 МБ/);
assert.equal(lessonMode({grade:"5 лет"}),"play");
assert.equal(lessonMode({grade:"5"}),"school");
assert.equal(adultInstruction("Цитата «давайте поиграем»."),"Цитата «давайте поиграем».");
console.log("H-10 M-25 L-01 L-02 L-03 ok");

import { libraryKey, library, install } from "../src/app/library.ts";
import { storage } from "../src/app/storage.ts";
const temp = storage("sessionStorage");
Object.defineProperty(globalThis, "sessionStorage", { get() { throw new Error("disabled"); } });
assert.equal(temp.setItem("key", "draft"), false);
assert.equal(temp.getItem("key"), "draft");
assert.throws(() => temp.required("secure", "value"));
const values: Record<string,string> = {};
Object.assign(globalThis, { localStorage: Object.assign(values, {
  getItem(key:string) { return values[key] ?? null; },
  setItem(key:string,value:string) { values[key] = value; },
}) });
const scope = libraryKey("a", "child", true);
install(scope, math);
assert.equal(library(scope).length, 1);
assert.equal(library(libraryKey("b","child",true)).length, 0);
assert.equal(library(libraryKey("a","other",true)).length, 0);
assert.equal(library(libraryKey("a","child",false)).length, 0);
assert.throws(() => install(scope, { ...math, title:"Новая" }));
console.log("H-08 M-28 ok");

import { resolveServerUrl,webServers } from "../src/lesson/link.ts";
const servers = webServers("https://allowed.test,*,http://remote.test,https://blocked.test/a,https://allowed.test");
assert.deepEqual(servers,["https://allowed.test"]);
const saved = {tauri:false,chosen:true,servers,saved:"https://allowed.test"};
assert.equal(resolveServerUrl(saved),saved.saved);
assert.equal(resolveServerUrl({...saved,saved:"https://other.test"}),"");
assert.equal(resolveServerUrl({...saved,servers:[]}),"");
const rust = readFileSync(new URL("../src-tauri/src/lib.rs",import.meta.url),"utf8");
const config = JSON.parse(readFileSync(new URL("../src-tauri/tauri.conf.json",import.meta.url),"utf8"));
assert.match(rust,/on_navigation/);
assert.match(rust,/webview.label\(\) == "main"/);
assert.doesNotMatch(rust,/load_refresh_token|MachineGuid|PermissionState_Allow|DEFAULT_SERVER/i);
assert.match(config.app.security.csp,/frame-src 'none'/);
assert.doesNotMatch(config.app.security.csp,/connect-src[^;]*\*/);
assert.equal(config.bundle.windows.webviewInstallMode.type,"offlineInstaller");
console.log("H-12 M-29 M-30 M-31 M-34 static checks ok");

import { claimMaterials,brokenMaterials } from "../src/app/library.ts";
import { validStudent,validParent } from "../src/app/cabinet.ts";
import { streamLesson } from "../src/app/server-client.ts";
values["airf-modules-v1"] = JSON.stringify([math]);
const secondScope = libraryKey("a","second",true);
assert.equal(claimMaterials(secondScope,()=>false),0);
assert.equal(library(secondScope).length,0);
values.removeItem = ((key:string) => {delete values[key];}) as unknown as string;
assert.equal(claimMaterials(secondScope,()=>true),1);
assert.equal(library(secondScope).length,1);
values[secondScope+"broken"] = "{";
assert.equal(brokenMaterials(secondScope).length,1);
assert.equal(library(secondScope).length,1);
assert.equal(validParent({students:[null],access:{allowed:true}} as never),false);
assert.equal(validStudent({student:{},stats:{totals:{correct:"<script>"}}} as never),false);

const sounds: string[] = [];
const signal = new AbortController().signal;
const turn = {base:"",topic,history:[],level:"starter" as const, address:"ты" as const,signal,userText:"Ответ",step:0,
  onToken:(text:string)=>sounds.push(text),onPhrase:(text:string)=>sounds.push(text)};
const draft = 'event: phrase\ndata: {"text":"Не читать"}\n\n';
const done = 'event: done\ndata: '+JSON.stringify({say:"Принято",stepLabel:"Шаг",done:false,pause:false,demo:false})+'\n\n';
for (const incomplete of [draft,draft+done.slice(0,-2),draft+done+'event: error\ndata: {}\n\n']) {
  globalThis.fetch = async()=>new Response(incomplete);
  await assert.rejects(streamLesson(turn));
}
assert.deepEqual(sounds,[]);
globalThis.fetch = async()=>new Response(draft+done);
await streamLesson(turn);
assert.deepEqual(sounds,["Принято"]);
console.log("H-03 H-08 M-25 client checks ok");

import { practiceCard,excerpts } from "../src/modules/practice.ts";
const outline = structuredClone(math);
outline.outline = true;
const heading = outline.chapters[0].paragraphs[0].topics[0];
heading.facts = [];
const localSource = moduleFromPlain("Методика","Чтобы сохранить равенство, вычтем по шесть из обеих частей.",false);
const fragment = excerpts([outline,localSource])[0]!;
const createCard = (question:string) => practiceCard(outline,heading,localSource,fragment.topic,"стр. 9","Решить уравнение",question,"Вычесть по шесть");
const card = await createCard("Что нужно вычесть?");
assert.ok(card.id.startsWith("practice-") && isEduModule(card));
assert.match(card.sourceNote,/стр. 9/);
assert.match(card.sourceNote,/без зачёта/);
assert.notEqual((await createCard("Какой первый шаг?")).id,card.id);
assert.deepEqual(heading.facts,[]);
assert.deepEqual(excerpts([card]),[]);
await assert.rejects(createCard(""));
console.log("H-14 practice card ok");

import { runInNewContext } from "node:vm";
const frames: {block?:Float32Array;rms?:number;overflow?:boolean}[] = [];
let Processor: any;
runInNewContext(readFileSync(new URL("../public/lesson-capture.js", import.meta.url),"utf8"),{
  AudioWorkletProcessor:class {port={postMessage:(frame:typeof frames[number])=>frames.push(frame)};},
  registerProcessor:(name:string,impl:unknown)=>{assert.equal(name,"lesson-capture"); Processor=impl;},
});
const capture = new Processor();
const quantum = [[new Float32Array(128).fill(0.5)]];
for (let i=0;i<8;i++) assert.ok(capture.process(quantum));
assert.equal(frames.length,1);
assert.equal(frames[0]?.block?.length,1024);
assert.equal(frames[0]?.rms,0.5);
capture.port.onmessage({data:"ack"});
capture.port.onmessage({data:"stop"});
assert.equal(capture.process(quantum),false);
const overloaded = new Processor();
for (let i=0;i<8*13;i++) overloaded.process(quantum);
assert.equal(frames.at(-1)?.overflow,true);
console.log("L-04 audio worklet ok");

import { attention } from "../src/lesson/policy.ts";
const deskTime = {attentionAt:1,remindedAt:-1,quietUntil:0,speaking:false,pending:false,transcribing:false};
assert.deepEqual(attention(1000,deskTime,1),{active:true,remind:false});
for (const state of [{pending:true},{transcribing:true},{quietUntil:100000}])
  assert.deepEqual(attention(95000,{...deskTime,...state},1),{active:false,remind:false});
assert.deepEqual(attention(95000,deskTime,1),{active:false,remind:true});
assert.deepEqual(attention(96000,{...deskTime,remindedAt:95000,speaking:true},1),{active:false,remind:false});
assert.deepEqual(attention(200000,{...deskTime,remindedAt:95000},1),{active:false,remind:false});
assert.ok(attention(201000,{...deskTime,remindedAt:95000,attentionAt:200500},1).active);
console.log("M-08 attention ok");

import { createCatalog } from "../src/modules/catalog.ts";
const catalogRows = JSON.parse(readFileSync(new URL("../public/modules/program-catalog.json",import.meta.url),"utf8"));
const fixtures = JSON.parse(readFileSync(new URL("../public/modules/manifest.json",import.meta.url),"utf8"));
let fetches=0, accepted=-1, offline=true;
globalThis.fetch = async (url,options)=>{
  fetches++;
  assert.equal(options?.redirect,"error");
  assert.ok(options?.signal);
  if (offline) throw new Error("offline");
  return Response.json(String(url).endsWith("manifest.json") ? fixtures : catalogRows);
};
const originalParse = Object.getOwnPropertyDescriptor(URL, "parse");
Reflect.deleteProperty(URL, "parse");
const catalog = createCatalog("/",(_manifest,rows)=>{accepted=rows.length;});
const opening = catalog.load();
assert.equal(opening,catalog.load());
assert.equal(catalog.state,"loading");
await opening;
assert.equal(catalog.state,"error");
assert.equal(fetches,2);
assert.equal(accepted,-1);
offline=false;
catalog.retry();
await catalog.load();
assert.equal(fetches,4);
assert.equal(catalog.state,"ready");
assert.equal(accepted,603);
await catalog.load();
assert.equal(fetches,4);
if (originalParse) Object.defineProperty(URL, "parse", originalParse);
console.log("M-26 catalog retry without URL.parse ok");

import { selectPane } from "../src/app/lesson-pane.ts";
for (const width of [360,900,961]) {
  const view = {lessonPane:"board" as "log"|"board"};
  const workspace = {dataset:{pane:"board"}};
  const aria = new Map<string,string>();
  let focused=false;
  const root = {
    querySelector(name:string) {
      if (name === ".workspace") return workspace;
      if (name === "#draft") return {focus() {
        assert.ok(width>960 || workspace.dataset.pane === "log");
        assert.equal(aria.get("log"),"true");
        focused=true;
      }};
    },
    querySelectorAll:()=>["board","log"].map(pane=>({dataset:{pane},setAttribute:(_name:string,s:string)=>aria.set(pane,s)})),
  } as unknown as HTMLElement;
  selectPane(root,view,"log",true);
  assert.ok(focused);
  assert.equal(view.lessonPane,"log");
  assert.equal(aria.get("board"),"false");
}
console.log("M-36 focus before input ok");

const windowsBuild = readFileSync(new URL("../.github/workflows/windows.yml", import.meta.url),"utf8");
const windowsVerify = readFileSync(new URL("../scripts/verify-windows.ps1", import.meta.url),"utf8");
const signedBuild = readFileSync(new URL("../scripts/build-windows-signed.ps1", import.meta.url),"utf8");
assert.match(windowsBuild,/integration:[\s\S]*runs-on: ubuntu-latest[\s\S]*nsis:[\s\S]*needs: integration[\s\S]*runs-on: windows-latest/);
assert.match(windowsBuild,/cargo test --locked[\s\S]*tauri:build[\s\S]*verify-windows/);
assert.match(windowsVerify,/Get-AuthenticodeSignature/);
assert.match(windowsVerify,/SignerCertificate.Thumbprint -ne \$PublisherThumbprint/);
assert.match(windowsVerify,/Get-FileHash -LiteralPath \$download -Algorithm SHA256/);
assert.match(signedBuild,/certificateThumbprint = \$PublisherThumbprint/);
assert.match(signedBuild,/verify-windows.ps1.*-RequireSignature/);
assert.match(rust,/pin::readable\(&path\)/);
for (const state of ["is_fullscreen","is_decorated","is_always_on_top"]) assert.ok(rust.includes("window."+state+"()"));
console.log("M-32 M-33 M-34 Windows release static checks ok");
