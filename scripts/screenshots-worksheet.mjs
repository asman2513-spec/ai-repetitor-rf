// Run after npm run build: node scripts/screenshots-worksheet.mjs [output] [Chromium] [Playwright module]
import assert from "node:assert/strict";
import { readFile, mkdir, readdir } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { homedir } from "node:os";
import { pathToFileURL, fileURLToPath } from "node:url";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const out = resolve(process.argv[2] || "v050/shots");
const executablePath = process.argv[3] || join(homedir(), ".cache/ms-playwright/chromium-1248/chrome-linux64/chrome");
async function playwright() {
  if (process.argv[4]) return import(pathToFileURL(resolve(process.argv[4])).href);
  try { return await import("playwright"); } catch (err) { if (err.code !== "ERR_MODULE_NOT_FOUND") throw err; }
  try { return await import("playwright-core"); } catch (err) { if (err.code !== "ERR_MODULE_NOT_FOUND") throw err; }
  const store = "/usr/local/lib/pnpm/5/.pnpm";
  const version = (await readdir(store)).sort().reverse().find(name => name.startsWith("playwright-core@"));
  return import(pathToFileURL(join(store, version, "node_modules/playwright-core/index.mjs")).href);
}
const { chromium } = await playwright();
const module = JSON.parse(await readFile(join(dist, "modules/demo-math.json"), "utf8"));
const topic = module.chapters[0].paragraphs[0].topics[0];
const origin = "https://worksheet.example.test";


const types = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".woff2": "font/woff2", ".svg": "image/svg+xml" };

async function capture(browser, name, profileId, grade) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce", serviceWorkers: "block" });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const fill = name === "play" ? { type: "fill", prompt: "Вставьте пропущенную букву: ик…", kind: "letter" } :
      { type: "fill", prompt: "Вставьте значение x", kind: "number" };
    const choice = name === "play"
      ? { type: "choice", prompt: "Кто мяукает?", options: ["Кот", "Пёс"], icons: ["🐱", "🐶"] }
      : { type: "choice", prompt: topic.questions[0], options: ["Вычесть 6", "Разделить на 2"] };
    const response = fill.kind === "letter" ? "с" : "4";
    const turns = [];
    const stats = { totals: { activeMs: 0, correct: 0, incorrect: 0, homeworkCorrect: 0, homeworkIncorrect: 0, homeworkChecks: 0 },
      days: [], topics: [], modules: [], homework: [], place: { moduleId: module.id, topicId: topic.id, title: topic.title, level: "confident", step: 0, phase: "вопросы", note: "" } };
    await context.addInitScript(module => {
      localStorage.setItem("airf-remember:", "fixture");
      localStorage.setItem("airf-tour-050", "1");
      localStorage.setItem("airf-listen-mode-v2", "free");
      // A silent, local microphone fixture lets the real Web Audio graph run without hardware.
      window.tracks = [];
      navigator.mediaDevices.getUserMedia = async () => {
        const audio = new AudioContext();
        const dest = audio.createMediaStreamDestination();
        const oscillator = audio.createOscillator();
        const gain = audio.createGain();
        gain.gain.value = 0;
        oscillator.connect(gain).connect(dest);
        oscillator.start();
        await audio.resume();
        window.fixtureGain = gain;
        window.tracks.push(...dest.stream.getTracks());
        return dest.stream;
      };
      localStorage.setItem("airf-library-v2:"+JSON.stringify([location.origin,"student","fixture"])+":"+module.id,
        JSON.stringify({module,until:Date.now()+3600000}));
    }, module);
    await context.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      switch (url.pathname) {
        case "/api/account/refresh":
          return route.fulfill({ json: { role: "student", accessToken: "fixture", issuedAt: Date.now(), expiresAt: Date.now() + 60_000 } });
        case "/api/student/cabinet":
          return route.fulfill({ json: { student: { id: "fixture", name: "Ученик", profileId, grade }, stats } });
        case "/api/health":
          return route.fulfill({ json: { ok: true, modelReady: true, speechReady: true, billingEnabled: false, message: "" } });
        case "/api/tts": {
          // Half a second of silent mono WAV for the real player and ended event.
          const wav = Buffer.alloc(44 + 16000);
          wav.write("RIFF"); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
          wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
          wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28);
          wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
          wav.write("data", 36); wav.writeUInt32LE(16000, 40);
          return route.fulfill({ body: wav, contentType: "audio/wav" });
        }
        case "/api/stt":
          assert.equal(route.request().headers()["x-audio-format"], "lpcm");
          assert.equal(route.request().headers()["x-sample-rate"], "16000");
          assert.ok(route.request().postDataBuffer().length >= 32000);
          return route.fulfill({ json: { available: true, text: choice.options[0] } });
        case "/api/lesson": {
          const turn = route.request().postDataJSON();
          turns.push(turn);
          const first = !turn.userText;
          const say = first ? choice.prompt : turn.userText === choice.options[0] ? fill.prompt : "Проверим подстановкой.";
          const board = [
            { type: "kicker", text: topic.goals[0] }, { type: "title", text: topic.title },
            { type: "equation", lines: [first ? "2x + 6 = 14" : "2x = 8"] },
            { type: "steps", items: ["Убрать слагаемое", "Найти неизвестное", "Проверить решение"].map((text, i) =>
              ({ label: String(i + 1), text, state: i === Number(!first) ? "now" : i < Number(!first) ? "done" : "wait" })) },
            first ? choice : fill,
            ...(first ? [] : [{ type: "result", ok: true, text: topic.facts[0] }]),
          ];
          const data = { say, board, done: false, demo: false, pause: false, chips: [], stepLabel: "Задание", step: Number(!first) };
          return route.fulfill({ contentType: "text/event-stream", body: "event: done\ndata: " + JSON.stringify(data) + "\n\n" });
        }
      }
      if (url.pathname.startsWith("/api/")) return route.fulfill({ json: {} });
      const file = resolve(dist, "." + url.pathname + (url.pathname.endsWith("/") ? "index.html" : ""));
      if (!file.startsWith(resolve(dist) + sep)) return route.abort();
      return route.fulfill({ body: await readFile(file), contentType: types[extname(file)] || "application/octet-stream" });
    });
    await page.goto(origin);
    if (name === "dark") {
      await page.locator('[data-set-theme="dark"]').click();
      await page.reload();
      await page.locator('html[data-theme="dark"]').waitFor({ state: "attached" });
    }
    await page.locator('[data-action="continue-student"]').click();
    const desk = page.locator(`.desk-screen[data-mode="${name === "dark" ? "school" : name}"]`);
    await desk.locator("[data-answer]").first().waitFor();
    assert.equal(await desk.locator("#lesson-log").count(), Number(name !== "play"));
    assert.equal(await desk.locator("#mic-level").count(), Number(name === "adult"));
    await desk.locator('.orb[data-state="speaking"]').waitFor();
    const options = desk.locator(".options button");
    const labels = await options.allTextContents();
    assert.equal(labels.length, choice.options.length);
    choice.options.forEach((caption, index) => assert.ok(labels[index].endsWith(caption)));
    if (name === "play") assert.equal(await options.locator(".option-picture").count(), choice.options.length);
    await desk.locator('.orb[data-state="idle"]').waitFor();
    assert.equal(await page.evaluate(() => window.tracks.length),0);
    const mic = desk.locator(".orb");
    const listening = desk.locator('.orb[data-state="listening"]');
    await mic.click();
    await listening.waitFor();
    if (name !== "adult") {
      await mic.click();
      assert.equal(await page.evaluate(() => window.tracks.some(t => t.readyState === "live")), false);
    }
    if (name === "adult") {
      await page.waitForTimeout(250);
      await page.evaluate(() => { window.fixtureGain.gain.value = 0.15; });
      await page.waitForTimeout(650);
      await page.evaluate(() => { window.fixtureGain.gain.value = 0; });
    } else await desk.locator("[data-answer]").first().click();
    const blank = desk.locator(".board-fill input");
    await blank.waitFor();
    assert.equal(turns.at(-1).userText, choice.options[0]);
    assert.ok(turns.at(-1).history.some(turn => turn.exercise?.includes(choice.prompt)));
    await page.evaluate(() => document.fonts.ready.then(() => true));
    await page.screenshot({ path: join(out, name + ".png"), fullPage: true });
    if (name === "school") {
      const board = desk.locator(".board");
      const log = desk.locator("#lesson-log");
      const dock = desk.locator(".voice-dock");
      await page.setViewportSize({ width: 1280, height: 720 });
      const bounds = await board.boundingBox();
      assert.ok(bounds.x + bounds.width <= (await log.boundingBox()).x);
      const wideDock = await dock.boundingBox();
      assert.ok(wideDock.y + wideDock.height <= 720 && wideDock.height < 110);
      await page.screenshot({ path: join(out, "wide.png") });
      await dock.screenshot({ path: join(out, "voice-dock.png") });
      await page.setViewportSize({ width: 390, height: 740 });
      assert.equal(await log.isVisible(), false);
      await page.screenshot({ path: join(out, "narrow-board.png") });
      await desk.locator('button[data-pane="log"]').click();
      assert.equal(await board.isVisible(), false);
      assert.equal(await log.isVisible(), true);
      const narrowDock = await dock.boundingBox();
      assert.ok(narrowDock.y + narrowDock.height <= 740 && narrowDock.height < 148);
      await page.screenshot({ path: join(out, "narrow-log.png") });
      await desk.locator('button[data-pane="board"]').click();
      await page.setViewportSize({ width: 1280, height: 900 });
    }
    await blank.fill(response);
    await blank.press("Escape");
    await blank.press("Enter");
    await desk.getByText("Проверим подстановкой.", { exact: false }).first().waitFor();
    assert.equal(turns.at(-1).userText, response);
    assert.ok(turns.at(-1).history.some(turn => turn.role === "user" && turn.text === choice.options[0]));
    if (name !== "play") {
      await desk.locator('[data-action="transcript"]').click();
      assert.equal(await desk.locator("#lesson-log").count(), 0);
      assert.equal(await desk.locator("#draft").count(), 1);
    }
    await desk.locator(".orb").press("Escape");
    await desk.locator('[data-action="resume"]').waitFor();
    assert.equal(await page.evaluate(() => window.tracks.some(t => t.readyState === "live")),false);
    console.log("worksheet",name,"ok");
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
}


async function captureLogin(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce", serviceWorkers: "block" });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await context.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === "/api/health") {
        return route.fulfill({ json: { ok: true, modelReady: false, speechReady: false, billingEnabled: false, message: "" } });
      }
      if (url.pathname.startsWith("/api/")) return route.fulfill({ status: 401, json: { error: "Войдите в личный кабинет." } });
      const file = resolve(dist, "." + url.pathname + (url.pathname.endsWith("/") ? "index.html" : ""));
      if (!file.startsWith(resolve(dist) + sep)) return route.abort();
      return route.fulfill({ body: await readFile(file), contentType: types[extname(file)] || "application/octet-stream" });
    });
    await page.goto(origin);
    await page.locator('[data-entry="login"]').click();
    assert.equal(await page.locator('input[name="remember"]').isChecked(),false);
    await page.evaluate(() => document.fonts.ready.then(() => true));
    await page.screenshot({ path: join(out, "login.png"), fullPage: true });
    const currentUrl = page.url();
    await page.route("**/client-version.json", route => route.fulfill({ json: { buildId: "next-release" } }));
    await Promise.all([
      page.waitForResponse("**/client-version.json"),
      page.evaluate(() => document.dispatchEvent(new Event("visibilitychange"))),
    ]);
    assert.equal(page.url(), currentUrl);
    assert.equal(await page.locator('input[name="remember"]').isChecked(),false);
    await page.unroute("**/client-version.json");
    await context.addInitScript(() => {
      localStorage.setItem("airf-tour-050", "1");
      window.pinChecks = 0;
      window.__TAURI_INTERNALS__ = {};
      window.__TAURI__ = { event:{listen:async()=>()=>{}}, core:{
        async invoke(command, args) {
          if (command === "shell_state") return {
            pinSet: true, kiosk: false, serverUrl: location.origin, serverChosen: true, hwid: "fixture",
          };
          if (command === "check_pin") {
            window.pinChecks++;
            return args.pin === "1234";
          }
          return null;
        },
      }};
    });
    await page.reload();
    for (const digit of "1234") await page.locator(`[data-digit="${digit}"]`).click();
    await page.locator('[data-action="open-reports"]').click();
    const gate = page.locator('[data-action="parent-pin"]');
    assert.equal(await gate.locator('input[name="pin"]').count(), 1);
    await gate.locator('input[name="pin"]').fill("1234");
    await gate.locator('[type="submit"]').click();
    await page.locator('[data-go="profile"]').click();
    await page.locator('[data-action="account-parent"]').click();
    await page.locator('form[data-action="account-login"]').waitFor();
    assert.equal(await page.evaluate(() => window.pinChecks), 2);
    await page.locator('[data-go="profile"]').click();
    await page.locator('[data-action="logout"]').click();
    await page.locator('[data-digit="1"]').waitFor();
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
}

const browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--disable-background-networking"] });
try {
  await mkdir(out, { recursive: true });
  await captureLogin(browser);
  console.log("login ok");
  for (const [name, id, grade] of [["school", "middle", "7"], ["play", "preschool", "4–6"], ["adult", "adult", "Взрослый"], ["dark", "middle", "7"]]) {
    await capture(browser, name, id, grade);
  }
} finally { await browser.close(); }
