import { pathToFileURL } from "node:url";
import { openAiConfig, providerName, streamCompletion } from "../providers.mjs";
import { buildMessages, parseTutorJson } from "../prompt.mjs";

const scenarios = [
  { title: "Считаем до пяти", facts: ["Два и два — четыре."], questions: ["Сколько будет два и два?"],
    teacher: 'Say "Верно! А сколько будет два и два?" Done: false The verdict: correct Phase: Вопрос',
    turns: ["Будет четыре"], expected: /верно|правильн|четыре|молодец|точно/i },
  { title: "Договариваемся в игре", facts: ["Можно пригласить друга играть вместе."], questions: ["Как пригласить друга?"],
    teacher: "Повтори за мной: «давай играть в игрушки».", turns: ["Давай играть в игрушки", "Ты же сама мне говоришь это повторить", "Что повторить?"],
    expected: /игр|игруш|приглас|друг|вместе|повтор|поигра/i },
  { title: "Зачем растению свет", facts: ["На свету листья производят сахар."], questions: ["Как свет помогает растению?"],
    teacher: "Посмотри на лист растения. Как ему помогает свет?", turns: ["Чтобы получить сахар", "Не понял"],
    expected: /свет|листь|лист|сахар|растени/i },
];

export async function evaluate(env, fetchImpl, models = [env.DEEPSEEK_MODEL]) {
  if (providerName(env) !== "deepseek" || !openAiConfig(env).key || !models.length || models.length > 4)
    throw new Error("Проверьте настройки прямого API.");
  const configs = models.map(id => {
    const config = { ...env, DEEPSEEK_MODEL: id };
    openAiConfig(config);
    return config;
  });
  const results = [];
  for (const config of configs) {
    const summary = { model: config.DEEPSEEK_MODEL, turns: 0, relevant: 0, failed: 0, input: 0, output: 0 };
    const times = [];
    for (const [i, topic] of scenarios.entries()) {
      const history = [{ role: "tutor", text: topic.teacher }];
      const student = [{ profile_id: "primary" }, { profile_id: "preschool" }, { profile_id: "adult" }][i];
      for (const userText of topic.turns) {
        const start = performance.now();
        const raw = await streamCompletion(config, buildMessages({ student, topic, history, userText }), fetchImpl, undefined, "lesson",
          ({ input, output }) => { summary.input += input; summary.output += output; });
        times.push(Math.round(performance.now() - start));
        const turn = parseTutorJson(raw);
        summary.turns++;
        if (!turn) { summary.failed++; continue; }
        if (topic.expected.test(turn.say)) summary.relevant++;
        history.push({ role: "user", text: userText }, { role: "tutor", text: turn.say });
      }
    }
    results.push({ ...summary, p95ms: times.sort((a,b) => a-b)[Math.ceil(times.length * 0.95)-1] });
  }
  return results;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.env.ALLOW_MODEL_EVAL !== "true") throw new Error();
    console.table(await evaluate(process.env, fetch, process.argv.length > 2 ? process.argv.slice(2) : undefined));
  } catch {
    console.error("Оценка выключена, неверная конфигурация или ошибка API.");
    process.exitCode = 1;
  }
}
