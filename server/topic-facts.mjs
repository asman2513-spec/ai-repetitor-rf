// Facts are copied from the program file only; nothing here composes new statements.
export const FACT_LIMIT = 240;
export const FACTS_PER_TOPIC = 6;

function squeeze(text) {
  return String(text ?? "")
    .replace(/[\s\x00-\x1f\x7f]+/g, " ")
    .replace(/(?<=[а-яё])- (?=[а-яё])/gi, "-")
    .replace(/(?<=[а-яё])(?:\d{1,2}|\*)(?=[\s.,;:]|$)/gi, "")
    .trim();
}

function shorten(text) {
  if (text.length <= FACT_LIMIT) return text;
  const cut = text.slice(0, FACT_LIMIT - 1);
  const space = cut.lastIndexOf(" ");
  return (space > FACT_LIMIT / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:–-]+$/, "") + "…";
}

/** Splits a cell or paragraph into sentences no longer than FACT_LIMIT. */
export function factSentences(text) {
  const result = [];
  for (const sentence of squeeze(text).split(/(?<=[.!?])\s+(?=[А-ЯЁA-Z«"(])/)) {
    const parts = sentence.length > FACT_LIMIT ? sentence.split(/(?<=;)\s+/) : [sentence];
    for (const part of parts) {
      const line = shorten(part.trim().replace(/^[,;:–-]\s*/, "").replace(/[;,]$/, "."));
      if (line.length >= 8 && /[а-яёa-z]/i.test(line) && !result.includes(line)) result.push(line);
    }
  }
  return result;
}

const common = new Set([
  "педаг", "детей", "детям", "детьм", "ребен", "умени", "умет", "форми", "разви", "продо",
  "воспи", "предс", "обога", "закре", "совер", "учить", "испол", "котор", "также", "други",
  "разны", "своих", "своим", "своей", "навык", "спосо", "услов", "деяте", "основ", "помог",
  "прави", "соотв", "проце", "резул",
]);

function words(text) {
  return [...new Set(String(text).toLowerCase().replace(/ё/g, "е").split(/[^a-zа-я0-9]+/i)
    .filter(word => word.length >= 5 && !common.has(word.slice(0, 5))))];
}

// Two forms of one word share all letters but a short ending: «свойств» and «свойствах»,
// but not «самооценку» and «самообслуживании».
function sameWord(a, b) {
  let prefix = 0;
  while (prefix < a.length && a[prefix] === b[prefix]) prefix++;
  return prefix >= 4 && prefix >= Math.min(a.length, b.length) - 3;
}

/** Picks document sentences that share words with a topic title, in document order. */
export function matchingFacts(title, sentences, limit = 4) {
  const wanted = words(title);
  if (!wanted.length) return [];
  const need = Math.min(2, wanted.length);
  return sentences.filter(sentence => {
    const present = words(sentence);
    return wanted.filter(word => present.some(other => sameWord(word, other))).length >= need;
  }).slice(0, limit);
}
