import { createTutorAdapter } from "../src/ai/adapter.ts";
import { LESSONS, type LevelId } from "../src/content/catalog.ts";

const adapter = createTutorAdapter("demo");
const levels: LevelId[] = ["starter", "confident", "advanced"];

for (const level of levels) {
  for (const lesson of LESSONS) {
    const sessionId = `${level}:${lesson.id}`;
    adapter.reset(sessionId);
    let reply = await adapter.reply({
      sessionId,
      profileId: lesson.profiles[0] ?? "adult",
      level,
      subjectId: lesson.subjectId,
      lessonId: lesson.id,
      history: [],
      userText: "",
    });
    let guard = 0;
    while (!reply.done && guard < 8) {
      guard += 1;
      const before = reply.stepLabel;
      let moved = false;
      for (const chip of reply.chips) {
        const next = await adapter.reply({
          sessionId,
          profileId: lesson.profiles[0] ?? "adult",
          level,
          subjectId: lesson.subjectId,
          lessonId: lesson.id,
          history: [],
          userText: chip,
        });
        if (next.done || next.stepLabel !== before) {
          reply = next;
          moved = true;
          break;
        }
      }
      if (!moved) {
        throw new Error(`${lesson.id}/${level} застрял на «${before}». Реплики: ${reply.chips.join(" | ")}`);
      }
    }
    if (!reply.done) throw new Error(`${lesson.id}/${level} не дошёл до конца`);
  }
}

const remote = createTutorAdapter("gigachat");
if (remote.ready) throw new Error("GigaChat не должен быть готов без ключа");
const blocked = await remote.reply({
  sessionId: "remote",
  profileId: "adult",
  level: "confident",
  subjectId: "digital",
  lessonId: "phishing",
  history: [],
  userText: "привет",
});
if (!blocked.say.includes("не подключён")) {
  throw new Error("заготовка GigaChat должна явно сказать, что контур не подключён");
}

console.log(`lessons ok: ${LESSONS.length} уроков × ${levels.length} уровня`);

const { listTopics, followingTopic } = await import("../src/modules/search.ts");
const { readFileSync } = await import("node:fs");
const { default: assert } = await import("node:assert/strict");
const module = JSON.parse(readFileSync(new URL("../public/modules/demo-biology.json", import.meta.url), "utf8"));
const ordered = listTopics(module);
assert.ok(ordered.length > 1);
ordered.forEach((hit, index) => assert.equal(followingTopic(module, hit.topic.id)?.topic.id, ordered[index + 1]?.topic.id));
assert.equal(followingTopic(module, "нет такой темы"), undefined);
const { continuationChoice } = await import("../src/lesson/policy.ts");
for (const reply of ["Да!", "Давай дальше", "Следующая тема", "Выбрать модуль"]) assert.equal(continuationChoice(reply), "next");
for (const reply of ["Нет", "Отдохнём", "Я хочу отдохнуть", "Давай отдохнём"]) assert.equal(continuationChoice(reply), "rest");
assert.equal(continuationChoice("Не понял"), "repeat");
