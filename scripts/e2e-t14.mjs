// Run after npm run build. Requires Chrome, ffmpeg and Playwright (no package changes).
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { requestInMemory } from "./in-memory-http.mjs";
import { createApp } from "../server/app.mjs";
import { LESSON_PHASES } from "../server/prompt.mjs";
const { chromium } = await import(process.env.PLAYWRIGHT_PATH || "/workspace/ai-repetitor-fix-t10/repo/node_modules/playwright/index.mjs");
const origin = "http://127.0.0.1:43123";
const out = "e2e-screens";
mkdirSync(out, { recursive: true });
const build = JSON.parse(readFileSync("dist/client-version.json"));
assert.match(build.buildId, /^0\.5\.0-/);

const topic = {
  id: "heracles", boardTitle: "", boardLines: [], title: "Подвиги Геракла", keywords: ["герой", "лев"],
  goals: ["Узнаём героя и вспоминаем его подвиг."],
  facts: ["Первым подвигом Геракла была победа над Немейским львом."],
  questions: ["Какой подвиг Геракла назван в карточке?"],
};
const module = { ...JSON.parse(readFileSync("public/modules/demo-math.json")),
  id: "myths", title: "Мифы Древней Греции", subject: "Чтение", level: "6 лет", demo: false,
  chapters: [{ id: "heroes", title: "Герои", paragraphs: [{ id: "myth", title: "Миф о герое", topics: [topic] }] }],
};
const exercises = [
  ["Геракл одолел Немейского льва. Кто герой этой истории?", ["Геракл", "Орфей", "Тесей"], ["💪","🎵","⚔️"]],
  ["Кого победил Геракл?", ["Льва", "Дракона", "Волка"], ["🦁","🐉","🐺"]],
  [topic.questions[0], ["Победа над Немейским львом", "Путешествие за золотым руном", "Полёт к солнцу",
    "Победа в состязании колесниц на празднике в честь богов Древней Греции",
    "Путешествие через море на остров Крит", "Поиски выхода из лабиринта"],
    ["🦁","🐏","☀️","🏆","⛵","🧶"]],
  ["Вспомни наш рассказ о древнегреческом герое. Каким по счёту подвигом Геракла была победа над Немейским львом?", ["Первым", "Вторым", "Третьим"], ["🥇","🥈","🥉"]],
  ["Верно! Мы узнали, как Геракл победил Немейского льва."],
];
const tone = duration => execFileSync("ffmpeg", ["-loglevel","error","-f","lavfi","-i",
  "sine=frequency=310:duration=" + duration,"-c:a","libopus","-f","ogg","pipe:1"]).toString("base64");
const short = tone(1.2), long = tone(5);
const dir = mkdtempSync(tmpdir() + "/airf-t14-");
let code, turn = 0, stt = 0;
const voices = [], requests = [], errors = [], metrics = [];
const env = { DATA_DIR: dir, SERVER_SALT: randomUUID(), BILLING_ENABLED: "false",
  RATE_MIN_GAP_MS: "0", RATE_PER_MIN: "100", LESSON_RATE_PER_MIN: "100",
  MODEL_PROVIDER: "deepseek", DEEPSEEK_MODEL: "mock", DEEPSEEK_API_KEY: "mock",
  YANDEX_SPEECH_API_KEY: "mock", YANDEX_SPEECH_FOLDER_ID: "mock", CORS_ORIGIN: origin };
const server = createApp({ env, dataFile: ":memory:", log() {},
  mailContact: async (_, value) => { code = value; },
  async fetchImpl(url, options) {
    const host = new URL(url).hostname;
    if (host === "tts.api.cloud.yandex.net") {
      voices.push(JSON.parse(options.body).hints[0].voice);
      const data = turn === 2 ? long : short;
      return Response.json({ result: { audioChunk: { data } } });
    }
    if (host === "stt.api.cloud.yandex.net") {
      assert.ok(options.body.length > 100);
      return Response.json({ result: ["Геракл","Льва"][stt++] });
    }
    assert.equal(host, "api.deepseek.com");
    const i = turn++;
    const [say, optionsList, icons] = exercises[i];
    const content = JSON.stringify({ phase: LESSON_PHASES[i], say, verdict: i ? "correct" : "ungraded", done: i === 4,
      board: optionsList ? [{ type: "choice", prompt: say, options: optionsList, icons }] : [] });
    return new Response("data: " + JSON.stringify({ choices: [{ delta: { content } }] }) +
      '\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  },
});
const post = async (path, data, token) => {
  const res = await requestInMemory(server, origin + "/api/account/" + path, { method: "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) },
    body: JSON.stringify(data) });
  assert.ok(res.ok, path + " " + res.status);
  return res.json();
};
const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome",
  args: ["--no-zygote", "--disable-crashpad-for-testing", "--disable-gpu", "--disable-software-rasterizer",
    "--autoplay-policy=no-user-gesture-required", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] });
try {
  for (const [width,height] of [[1366,768],[1920,1080]]) {
    turn = stt = 0;
    const login = "child" + width + "@example.test";
    const { accessToken } = await post("register", { login, password: randomUUID() });
    await post("contact/request", {}, accessToken);
    await post("contact/confirm", { code }, accessToken);
    const { student } = await post("students", { name: "Маша", profileId: "preschool", grade: "6 лет" }, accessToken);
    const { refreshToken } = await post("student/session", { id: student.id }, accessToken);
    const page = await browser.newPage({ viewport: {width,height}, locale: "ru-RU" });
    page.setDefaultTimeout(9000);
    page.on("pageerror", e => errors.push(e.name));
    page.on("requestfailed", req => { if (req.url().endsWith("/api/lesson")) errors.push("lesson aborted"); });
    await page.route("**/*", async route => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith("/api/")) {
        const path = "dist" + (url.pathname === "/app/" ? "/app/index.html" : url.pathname);
        return existsSync(path) ? route.fulfill({ path }) : route.fulfill({ status:404 });
      }
      const res = await requestInMemory(server, url, { method: req.method(), body: req.postDataBuffer(),
        headers: { ...req.headers(), host: url.host } });
      const body = Buffer.from(await res.arrayBuffer());
      if (url.pathname === "/api/student/cabinet" && turn === 5) {
        const { stats } = JSON.parse(body);
        assert.equal(stats.place.phase, "итог");
        assert.equal(stats.place.verified, 0);
        assert.equal(stats.modules[0].completed, 0);
      }
      if (!res.ok) errors.push(url.pathname + " " + res.status);
      if (url.pathname === "/api/lesson") requests.push([width, res.status, req.postDataJSON().userText]);
      console.log(width, url.pathname, res.status);
      await route.fulfill({ status:res.status, contentType:res.headers.get("content-type") || "application/json", body });
    });
    await page.addInitScript(() => {
      window.players = [];
      window.Audio = class extends Audio {
        constructor(url) { super(url); window.players.push(this); }
      };
      // The app still runs its AudioWorklet, VAD, recorder, STT and TTS paths.
      navigator.mediaDevices.getUserMedia = async ({audio}) => {
        if (!audio.echoCancellation || !audio.noiseSuppression || !audio.autoGainControl) throw Error("constraints");
        const ctx = window.micContext ??= new AudioContext();
        await ctx.resume();
        const dest = ctx.createMediaStreamDestination();
        window.mic = dest.stream.getAudioTracks()[0];
        window.say = () => {
          const osc = ctx.createOscillator(), gain = ctx.createGain();
          osc.frequency.value = 230;
          gain.gain.value = 0.28;
          osc.connect(gain).connect(dest);
          osc.start(); osc.stop(ctx.currentTime + 0.65);
        };
        return dest.stream;
      };
    });
    await page.goto(origin + "/app/");
    await page.evaluate(({id, module, refreshToken}) => {
      sessionStorage.setItem("airf-session:", JSON.stringify({token:refreshToken}));
      localStorage.setItem("airf-tour-050","1");
      localStorage.setItem("airf-library-v2:" + JSON.stringify([location.origin,"student",id]) + ":" + module.id,
        JSON.stringify({module, until:Date.now()+3600000}));
    }, { id:student.id, module, refreshToken });
    await page.reload();
    const click = selector => { console.log(selector); return page.locator(selector).click(); };
    await page.waitForSelector("[data-action=continue-student]");
    const desk = page.locator('[data-go=profile]');
    assert.equal(await desk.innerText(), "К парте");
    assert.equal(await desk.getAttribute("class"), "btn");
    assert.equal(await desk.evaluate(node => getComputedStyle(node).backgroundColor),
      await page.locator("[data-action=continue-student]").evaluate(node => getComputedStyle(node).backgroundColor));
    await desk.click();
    await page.getByText("Кто занимается",{exact:true}).waitFor();
    await click("[data-action=continue-student]");
    await click("[data-open=myths]");
    await click("[data-topic=heracles]");
    await page.evaluate(() => {
      window.shifts = [];
      new PerformanceObserver(list => {
        for (const entry of list.getEntries()) if (!entry.hadRecentInput) shifts.push(entry.value);
      }).observe({type:"layout-shift"});
    });
    const listen = () => page.waitForFunction(() => window.mic?.readyState === "live" &&
      document.querySelector('.orb[aria-pressed=true][data-state=listening]'));
    for (let i=0;i<5;i++) {
      await page.waitForFunction(name => document.querySelector('.lesson-progress [data-state=now] p')?.textContent === name, LESSON_PHASES[i]);
      await page.waitForFunction(() => window.mic?.readyState === "live" && document.querySelector('.orb[aria-pressed=true][data-state=speaking]'));
      await page.evaluate(() => document.fonts.ready);
      const measure = () => page.evaluate(() => {
        const boxes = {};
        for (const selector of [".topbar",".board",".lesson-progress",".board-exercise legend",".options button",".option-picture",".voice-dock",".subtitle",".voice-tools"]) {
          boxes[selector] = [...document.querySelectorAll(selector)].map(node => {
            const { x,y,width,height } = node.getBoundingClientRect();
            return [x,y,width,height];
          });
        }
        const dock = document.querySelector(".voice-dock").getBoundingClientRect();
        for (const node of document.querySelectorAll(".topbar button, .board, .board-exercise legend, .options button, .voice-dock")) {
          const r = node.getBoundingClientRect();
          if (r.x < 0 || r.right > innerWidth || r.top < 0 || r.bottom > (node.matches(".voice-dock") ? innerHeight : dock.top) ||
            node.scrollHeight > node.clientHeight+1 || node.scrollWidth > node.clientWidth+1) throw Error("overflow " + node.className);
        }
        return boxes;
      });
      const boxes = await measure();
      await page.screenshot({path:out + "/" + width + "-" + (i+1) + ".png"});
      metrics.push({width,phase:LESSON_PHASES[i],boxes});
      if (i===1) {
        await page.waitForTimeout(450);
        await page.evaluate(() => { window.interrupted = players.at(-1); window.say(); });
        await page.waitForFunction(() => interrupted.paused && !interrupted.ended && interrupted.currentTime < 4);
      } else {
        await listen();
        assert.deepEqual(await measure(),boxes);
        if (i===0) await page.evaluate(() => window.say());
        if (i===2 || i===3) await page.locator(".options button").first().click();
      }
    }
    await listen();
    const shifts = await page.evaluate(() => shifts);
    metrics.at(-1).layoutShifts = shifts;
    assert.ok(shifts.reduce((sum,value) => sum + value, 0) < 0.01);
    await page.getByText("Отдохнём",{exact:true}).click();
    await page.waitForSelector("[data-action=resume]");
    await page.screenshot({path:out + "/" + width + "-6.png"});
    await click(".overlay [data-action=account-student]");
    await page.waitForSelector("[data-action=continue-student]");

    assert.equal(stt,2);
    assert.deepEqual(requests.filter(r=>r[0]===width).map(r=>r.slice(1)), ["","Геракл","Льва",exercises[2][1][0],"Первым"].map(t=>[200,t]));
    const stages = metrics.filter(m=>m.width===width);
    for (const {boxes} of stages.slice(1)) {
      for (const [selector, expected] of Object.entries(stages[0].boxes)) {
        if (!boxes[selector].length && boxes === stages[4].boxes &&
            [".options button", ".option-picture", ".board-exercise legend"].includes(selector)) continue;
        assert.deepEqual(boxes[selector].slice(0,expected.length), expected, selector);
      }
    }
    assert.equal(stages[2].boxes[".options button"].length,6);
    assert.equal(stages[4].boxes[".options button"].length,0);
    await page.close();
  }
  assert.ok(voices.length >= 5);
  assert.deepEqual([...new Set(voices)],["marina"]);
  assert.deepEqual(errors,[]);
  writeFileSync(out + "/measurements.json", JSON.stringify({build,requests,voices,metrics},null,2));
  console.log("t14 e2e OK");
} finally {
  await browser.close();
  server.close();
  await server.drained;
  rmSync(dir,{recursive:true,force:true});
}
