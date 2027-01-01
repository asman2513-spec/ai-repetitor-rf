import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lessonContext } from "../src/app/server-client.ts";
import { demoTurn } from "../src/lesson/demo-step.ts";
import { isEduModule, outlineOnly, topicBoard, type EduModule } from "../src/modules/schema.ts";
import { excerpts, practiceCard } from "../src/modules/practice.ts";
import { listTopics } from "../src/modules/search.ts";

const main = readFileSync(new URL("../src/app/main.ts", import.meta.url), "utf8");
assert.doesNotMatch(main, /В оглавлении нет материала для проверки/);
assert.match(main, /без прикреплённого учебника/);
assert.match(main, /data-action="attach-source"/);
assert.match(main, /context: outlineOnly\(desk\.topic\) \? deskContext\(desk\) : undefined/);
assert.match(readFileSync(new URL("../vite.config.ts", import.meta.url), "utf8"), /const buildId = "0\.5\.0-" \+ randomUUID\(\);/);

const outline: EduModule = {
  format: "ai-repetitor-module", version: 1, id: "src-329", outline: true, title: "Речевое развитие", demo: false,
  level: "ДО, 4–5 лет", subject: "Речевое развитие", category: "school",
  sourceNote: "Темы программы без прикреплённого учебника. Практика без зачёта.",
  chapters: [{ id: "c", title: "Раздел", paragraphs: [{ id: "p", title: "Темы", topics: [{
    id: "t", title: "Названия предметов и их свойств", keywords: ["названия"], goals: ["Названия предметов и их свойств"],
    questions: ["Какую мысль темы можешь сказать своими словами?"], facts: [], boardTitle: "Названия предметов и их свойств", boardLines: [],
  }] }] }],
};
assert.ok(isEduModule(outline));
const topic = outline.chapters[0]!.paragraphs[0]!.topics[0]!;
assert.equal(outlineOnly(topic), true);
assert.equal(outlineOnly({ ...topic, facts: [" "] }), true);
assert.equal(outlineOnly({ ...topic, facts: ["Предметы называют словами."] }), false);
const board = topicBoard(topic, 0, topic.questions.length);
assert.equal(board.find(block => block.type === "title")?.text, topic.title);
assert.ok(!board.some(block => block.type === "steps"));
assert.ok(demoTurn(topic, 0, "", "ты", "starter").reply.say.length > 0);

assert.deepEqual(lessonContext({ subject: " Речевое развитие ", level: "", chapter: "x".repeat(300), module: "Речевое" }),
  { subject: "Речевое развитие", chapter: "x".repeat(240), module: "Речевое" });

const source: EduModule = {
  ...outline, id: "my-file", outline: false, category: "custom", title: "Моя методичка", sourceNote: "Личный файл",
  chapters: [{ id: "c", title: "Глава", paragraphs: [{ id: "p", title: "Фрагмент", topics: [{
    ...topic, id: "f", title: "Свойства предметов", facts: ["У мяча есть цвет и форма.", "Кукла бывает большой и маленькой."],
  }] }] }],
};
const [excerpt] = excerpts([outline, source]);
assert.ok(excerpt);
const card = await practiceCard(outline, topic, source, excerpt.topic, "стр. 4", "Назвать свойства", "Какой мяч?", "Цвет и форма");
assert.equal(outlineOnly(listTopics(card)[0]!.topic), false);
assert.match(card.sourceNote, /^Практика без зачёта\./);
console.log("Тест 12: урок по теме без учебника и карточка из методички проверены");
