import { readFileSync } from "node:fs";
import { answerMovesDemo, demoTurn } from "../src/lesson/demo-step.ts";
import { acceptsLessonText, classifyUtterance } from "../src/lesson/policy.ts";
import { lessonRoute, normalizeServerUrl, resolveServerUrl } from "../src/lesson/link.ts";
import { topicBoard } from "../src/modules/schema.ts";
import type { EduModule } from "../src/modules/schema.ts";

const biology = JSON.parse(readFileSync(new URL("../public/modules/demo-biology.json", import.meta.url), "utf8")) as EduModule;
const photo = biology.chapters[0]!.paragraphs[0]!.topics[0]!;

if (resolveServerUrl({ tauri: true, saved: "", chosen: false }) !== "") {
  throw new Error("до подтверждения нельзя обращаться на стенд");
}
if (resolveServerUrl({ tauri: true, saved: "http://127.0.0.1:8787", chosen: false }) !== "") {
  throw new Error("нельзя использовать неподтверждённый адрес");
}
if (resolveServerUrl({ tauri: true, saved: "http://127.0.0.1:8787", chosen: true }) !== "http://127.0.0.1:8787") {
  throw new Error("адрес, который задали на экране, нужно сохранить");
}
if (resolveServerUrl({ tauri: false, saved: "", chosen: false }) !== "") {
  throw new Error("браузер без адреса остаётся на том же сайте");
}
for (const url of ["http://example.test", "https://login@example.test", "https://example.test?server=foo", "https://example.test/path"]) {
  if (normalizeServerUrl(url) !== null) throw new Error(`небезопасный адрес сервера: ${url}`);
}
if (resolveServerUrl({ tauri: false, saved: "https://example.test", chosen: false }) !== "") {
  throw new Error("старый адрес без родительского ПИН нужно проигнорировать");
}
if (lessonRoute({ healthOk: false, explicitDemo: false }) !== "offline") {
  throw new Error("молчаливое демо при обрыве запрещено");
}
if (lessonRoute({ healthOk: false, explicitDemo: true }) !== "demo") throw new Error("демо только по кнопке");
if (lessonRoute({ healthOk: true, explicitDemo: false }) !== "live") throw new Error("живой сервер");

for (const answer of ["5", "3", "0", "да", "нет", "три", "один"]) {
  if (!acceptsLessonText(answer)) throw new Error(`короткий ответ отброшен: ${answer}`);
}
if (acceptsLessonText("")) throw new Error("пустой ответ не отправляем");
if (acceptsLessonText("а")) throw new Error("одиночная буква не ответ");

if (classifyUtterance("повтори") !== "repeat") throw new Error("повтори — это повтор вопроса");
if (classifyUtterance("Повторите, пожалуйста") !== "repeat") throw new Error("вежливый повтор");
if (classifyUtterance("не знаю") !== "hint") throw new Error("не знаю идёт как подсказка");
if (classifyUtterance("подскажи") !== "hint") throw new Error("подскажи");
if (classifyUtterance("помоги") !== "hint") throw new Error("помоги");
if (classifyUtterance("повтори") === "hint") throw new Error("повтор нельзя путать с подсказкой");

if (answerMovesDemo(photo, 0, "синий")) throw new Error("чужой ответ не листает вопрос");
const stayed = demoTurn(photo, 0, "синий", "ты", "starter");
if (stayed.step !== 0 || !stayed.reply.say.includes("Пока не вижу")) {
  throw new Error("демо остаётся на вопросе, если ответа не видно");
}
if (!answerMovesDemo(photo, 0, "листу нужен солнечный свет")) throw new Error("ответ про свет должен двигать урок");
const moved = demoTurn(photo, 0, "листу нужен солнечный свет", "ты", "starter");
if (moved.step !== 1) throw new Error("после верного по карточке ответа шаг растёт");
if (!moved.reply.say.includes("воду")) throw new Error("следующий вопрос про воду");

const board = topicBoard(photo, 1, photo.questions.length);
const steps = board.find((block) => block.type === "steps");
if (!steps || steps.type !== "steps") throw new Error("на доске нет фактов");
if (steps.items[0]?.state !== "done" || steps.items[1]?.state !== "now") {
  throw new Error("подсвечивается не текущий факт");
}

console.log("stage31 ok");
