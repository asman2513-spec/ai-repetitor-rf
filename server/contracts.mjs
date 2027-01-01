import { AccountError } from "./accounts.mjs";
const object = value => value && typeof value === "object" && !Array.isArray(value);
const string = (x, length) => typeof x === "string" && x.length <= length;
const strings = (xs, count, limit) => Array.isArray(xs) && xs.length <= count && xs.every(x => string(x, limit));
const invalid = () => { throw new AccountError(422, "Проверьте поля и размер задания."); };

export function parseJson(raw) {
  let body;
  try { body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)); }
  catch { throw new AccountError(400, "Нужен JSON."); }
  if (!object(body)) throw new AccountError(400, "Нужен JSON-объект.");
  function check(input, depth) {
    if (depth > 12) invalid();
    if (typeof input === "number" && !Number.isFinite(input)) invalid();
    if (input && typeof input === "object") {
      const items = Object.values(input);
      if (items.length > 1000) invalid();
      for (const item of items) check(item, depth + 1);
    }
  }
  check(body, 0);
  return body;
}

export function lessonBody(body) {
  const { topic, history, study } = body;
  for (const [field, length] of [["userText", 500],["resumeNote",500],["exerciseId",64],["turnId",64]]) {
    if (field in body && !string(body[field], length)) invalid();
  }
  if ("expectedVersion" in body && (!Number.isSafeInteger(body.expectedVersion) || body.expectedVersion < 0)) invalid();
  if (["plan","paused"].some(k => k in body && typeof body[k] !== "boolean")) invalid();
  if ("step" in body && (!Number.isSafeInteger(body.step) || body.step < 0 || body.step > 9999)) invalid();
  if (history !== undefined && (!Array.isArray(history) || history.length > 8 || history.some(t =>
    !object(t) || !["user","tutor"].includes(t.role) || !string(t.text,2000) ||
    ("exercise" in t && !string(t.exercise, 800))))) invalid();
  if (topic !== undefined && (!object(topic) || !string(topic.title,240) ||
    ["goals","facts","questions"].some(k => k in topic && !strings(topic[k], 30, 1200)))) invalid();
  if (body.context !== undefined && (!object(body.context) || Object.keys(body.context).length > 5 ||
    Object.entries(body.context).some(([k, v]) => !["subject","level","chapter","section","module"].includes(k) || !string(v, 240)))) invalid();
  if (study !== undefined && (!object(study) || !topic || !["starter","confident","advanced"].includes(body.level) ||
    !["moduleId", "topicId", "lessonId"].every(k => string(study[k], k === "lessonId" ? 40 : 120) && study[k].trim()) ||
    !/^[a-zA-Z0-9-]{16,64}$/.test(body.turnId ?? "") ||
    ("moduleTopicIds" in study && !strings(study.moduleTopicIds,500,120)) ||
    ("moduleTitle" in study && !string(study.moduleTitle,160)) ||
    ("moduleTopicCount" in study && (!Number.isSafeInteger(study.moduleTopicCount) || study.moduleTopicCount < 1)))) invalid();
  return body;
}
