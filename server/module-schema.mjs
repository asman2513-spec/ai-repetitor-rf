export const MODULE_FORMAT = "ai-repetitor-module";
export const titleLimit = 240;

export function validModule(value) {
  if (!value || typeof value !== "object") return false;
  const module = value;
  const ids = new Set();
  const text = (value, max = titleLimit) => typeof value === "string" && value.length <= max;
  const node = (item) => {
    if (!item || !text(item.id,120) || !item.id.trim() || ids.has(item.id) || !text(item.title) || !item.title.trim()) return false;
    ids.add(item.id);
    return ids.size <= 2000;
  };
  const list = (value) => Array.isArray(value) && value.length <= 30 && value.every(x => text(x,1200));
  return (module.outline === undefined || typeof module.outline === "boolean") &&
    (module.revision === undefined || (text(module.revision,128) && /^[a-zA-Z0-9._-]+$/.test(module.revision))) &&
    module.format === MODULE_FORMAT && module.version === 1 && node(module) &&
    typeof module.demo === "boolean" && text(module.level) && text(module.subject) && text(module.sourceNote,2000) &&
    ["school","college","university","custom"].includes(module.category ?? "") &&
    Array.isArray(module.chapters) && module.chapters.length > 0 && module.chapters.length <= 150 &&
    module.chapters.every(c => node(c) && Array.isArray(c.paragraphs) && c.paragraphs.length > 0 && c.paragraphs.length <= 150 &&
      c.paragraphs.every(p => node(p) && Array.isArray(p.topics) && p.topics.length > 0 && p.topics.length <= 200 &&
        p.topics.every(t => node(t) && text(t.boardTitle) && list(t.boardLines) && list(t.keywords) &&
          list(t.goals) && list(t.questions) && list(t.facts))));
}
