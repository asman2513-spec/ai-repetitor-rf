import { exerciseBlock } from "../../server/board.mjs";
import { stripStress } from "../../server/speech-preprocess.mjs";
import type { BoardBlock } from "../ai/types.ts";

export function escapeHtml(value: unknown): string {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const states = new Set<unknown>(["wait", "now", "done"]);
const tones = new Set<unknown>(["clay", "lamp", "pine", "ink"]);

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isBoardBlock(value: unknown): value is BoardBlock {
  if (!record(value)) return false;
  switch (value.type) {
    case "kicker":
    case "title":
    case "text":
    case "note":
      return typeof value.text === "string";
    case "equation":
      return Array.isArray(value.lines) && value.lines.every((line) => typeof line === "string");
    case "steps":
      return Array.isArray(value.items) && value.items.every((item: unknown) =>
        record(item) && typeof item.label === "string" && typeof item.text === "string" &&
        (item.state === undefined || states.has(item.state)));
    case "tokens":
      return (value.caption === undefined || typeof value.caption === "string") &&
        Array.isArray(value.items) && value.items.every((item: unknown) =>
          record(item) && typeof item.label === "string" && tones.has(item.tone));
    case "choice":
    case "fill":
      return exerciseBlock(value) !== null;
    case "mail":
      return [value.from, value.subject, value.body].every((part) => typeof part === "string");
    case "result":
      return typeof value.ok === "boolean" && typeof value.text === "string";
    default:
      return false;
  }
}

export function validatedBoard(value: unknown): BoardBlock[] {
  if (!Array.isArray(value)) return [];
  const blocks: BoardBlock[] = [];
  for (const item of value) {
    if (item?.type === "choice" || item?.type === "fill") {
      const exercise = exerciseBlock(item);
      if (exercise) blocks.push(exercise);
    } else if (isBoardBlock(item)) blocks.push(item);
  }
  return blocks;
}

const pictures = new Map(Object.entries({
  кот: "🐱", кошка: "🐱", собака: "🐶", заяц: "🐰", яблоко: "🍎", груша: "🍐", мяч: "⚽",
  круг: "🔵", квадрат: "🟩", треугольник: "🔺", солнце: "☀️", дом: "🏠",
  красный: "🔴", синий: "🔵", желтый: "🟡", зеленый: "🟢", да: "👍", нет: "👎",
}));

export function renderBoard(blocks: BoardBlock[], play = false, completed = false): string {
  return blocks.map((block, index) => renderBlock(block, index, play, completed)).join("");
}

const lessonText = (value: string) => escapeHtml(stripStress(value));

function renderBlock(block: BoardBlock, index: number, play: boolean, completed: boolean): string {
  switch (block.type) {
    case "kicker":
      return `<p class="board-kicker">${lessonText(block.text)}</p>`;
    case "title":
      return `<h2 class="board-title">${lessonText(block.text)}</h2>`;
    case "text":
      return `<p class="board-text">${lessonText(block.text)}</p>`;
    case "note":
      return `<p class="board-note">${lessonText(block.text)}</p>`;
    case "equation":
      return `<div class="board-eq">${block.lines.map((line) => `<p>${lessonText(line)}</p>`).join("")}</div>`;
    case "steps":
      return `<ol class="board-steps">${block.items
        .map(
          (item) =>
            `<li data-state="${item.state && states.has(item.state) ? lessonText(item.state) : "wait"}"><span><span class="visually-hidden">${item.state === "done" ? "Готово" : item.state === "now" ? "Текущий шаг" : "Предстоит"}. </span>${lessonText(item.label)}</span><p>${lessonText(item.text)}</p></li>`,
        )
        .join("")}</ol>`;
    case "tokens":
      return `<div class="board-tokens">${
        block.caption ? `<p>${lessonText(block.caption)}</p>` : ""
      }<div>${block.items
        .map((item) => `<span data-tone="${tones.has(item.tone) ? lessonText(item.tone) : "ink"}">${lessonText(item.label)}</span>`)
        .join("")}</div></div>`;
    case "choice": {
      const buttons = block.options.map((option, i) => {
        const label = lessonText(option);
        if (!label) return "";
        const icon = block.icons?.[i] ?? pictures.get(stripStress(option).toLowerCase().replaceAll("ё", "е")) ?? `${i + 1}️⃣`;
        const picture = play ? `<span class="option-picture" aria-hidden="true">${escapeHtml(icon)}</span>` : "";
        return `<button type="button" data-answer="${label}">${picture}${label}</button>`;
      }).join("");
      return buttons ? `<fieldset class="board-exercise" ${completed ? "disabled" : ""}><legend>${lessonText(block.prompt)}</legend><div class="options">${buttons}</div></fieldset>` : "";
    }
    case "fill": {
      const letter = block.kind === "letter";
      return `<form class="board-fill" data-action="fill"><label for="fill-${index}">${lessonText(block.prompt)}</label><div>
        <input id="fill-${index}" name="answer" ${completed ? "disabled" : ""} required autocomplete="off" inputmode="${letter ? "text" : "decimal"}" maxlength="${letter ? 1 : 24}"
        pattern="${letter ? "[А-Яа-яЁёA-Za-z]" : "(?:−|-|\\+)?[0-9]+([.,][0-9]+)?"}" title="${letter ? "Одна буква" : "Целое или десятичное число"}" placeholder="${letter ? "Буква" : "Число"}"/>
        <button class="btn small" type="submit" ${completed ? "disabled" : ""}>Вставить</button></div></form>`;
    }
    case "mail":
      return `<article class="board-mail"><p>От: ${lessonText(block.from)}</p><h3>${lessonText(block.subject)}</h3><p>${lessonText(block.body)}</p></article>`;
    case "result":
      return `<p class="board-result" data-ok="${block.ok ? "yes" : "no"}"><strong>Промежуточный итог</strong>${lessonText(block.text)}</p>`;
    default:
      return "";
  }
}
