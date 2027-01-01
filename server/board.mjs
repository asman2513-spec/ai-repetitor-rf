import { stripStress } from "./speech-preprocess.mjs";

// Only these additional blocks can come from the model. Rebuild them from
// known fields so extra provider metadata never reaches the client.
export const serviceMarker = /(?:\b(?:the\s+)?(?:done|verdict|phase|state|step|struggles|reasoning(?:_content)?|analysis|thoughts?|say|board|prompt|options|kind|type|items|lines)\b["']?\s*[:=]|\b(?:done|verdict|phase)\s+(?:true|false|correct|incorrect|ungraded)\b)/i;

function short(text, max) {
  return typeof text === "string" && text.trim().length > 0 && text.length <= max && !serviceMarker.test(text);
}

export function exerciseBlock(value) {
  if (!value || !short(value.prompt, 200)) return null;
  const prompt = value.prompt.trim();
  if (value.type === "fill" && ["letter", "number"].includes(value.kind)) {
    return { type: "fill", prompt, kind: value.kind };
  }
  if (value.type !== "choice" || !Array.isArray(value.options) || value.options.length < 2 ||
      value.options.length > 6 || !value.options.every(option => short(option, 80))) return null;
  const options = value.options.map(stripStress);
  if (options.some(label => !label) || new Set(options).size !== options.length) return null;
  const icons = value.icons;
  const validIcons = Array.isArray(icons) && icons.length === options.length &&
    icons.every(icon => typeof icon === "string" && /^\p{Extended_Pictographic}\uFE0F?$/u.test(icon));
  return { type: "choice", prompt, options, ...(validIcons ? { icons } : {}) };
}

export function modelBoard(value) {
  if (!Array.isArray(value)) return [];
  const blocks = [];
  for (const item of value.slice(0, 6)) {
    const exercise = exerciseBlock(item);
    if (exercise) blocks.push(exercise);
    else if (item?.type === "equation" && Array.isArray(item.lines) && item.lines.length &&
        item.lines.length <= 4 && item.lines.every(line => short(line, 180))) {
      blocks.push({ type: "equation", lines: item.lines });
    } else if (item?.type === "steps" && Array.isArray(item.items) && item.items.length &&
        item.items.length <= 5 && item.items.every(step => short(step?.label, 24) && short(step.text, 180) &&
          ["done", "now", "wait"].includes(step.state))) {
      blocks.push({ type: "steps", items: item.items.map(({ label, text, state }) => ({ label, text, state })) });
    } else if (item?.type === "result" && typeof item.ok === "boolean" && short(item.text, 240)) {
      blocks.push({ type: "result", ok: item.ok, text: item.text });
    }
  }
  return blocks;
}
