const words = new Map();
for (const spelling of [
  "алфав+ит", "догов+ор", "звон+ит", "катал+ог", "кварт+ал", "килом+етр", "крас+ивее",
  "ср+едства", "т+орты", "щав+ель", "эксп+ерт", "числ+итель", "знамен+атель",
  "гипотен+уза", "перпендикул+яр", "прич+астие", "дееприч+астие",
  "арифм+етика", "геом+етрия", "+алгебра", "теор+ема", "уравн+ение", "пер+иметр",
  "диагон+аль", "параллелогр+амм", "произвед+ение", "множ+итель", "дел+итель",
  "дел+имое", "слаг+аемое", "вычит+аемое", "уменьш+аемое", "степен+ей",
  "существ+ительное", "прилаг+ательное", "нар+ечие", "сказ+уемое", "подлеж+ащее",
  "местоим+ение", "орфогр+афия", "апостр+оф", "свёкла", "создал+а",
  "понял+а", "звон+ят", "облегч+ить", "балов+ать", "портф+ель",
  "подсчёт", "чётный", "нечётный", "чётные", "нечётные", "чертёж", "объём",
  "провернём", "прочтём", "начнём", "перейдём", "ещё", "найдём", "разберём", "счёт", "счёта", "учёт", "пойдём", "возьмём", "решётка",
]) words.set(spelling.replace("+", "").replaceAll("ё", "е"), spelling);

const homographs = new Set(["ст+оит","сто+ит","з+амок","зам+ок","+атлас","атл+ас","орг+ан","+орган"]);

export function stripStress(text, preserve = false) {
  return text.replace(/(?<![а-яё])([а-яё]*\+[а-яё]+)(?![а-яё])/gi, (marked, _word, index) => {
    const plain = marked.replace("+", "").toLowerCase();
    if (marked.startsWith("+") && /[\p{L}\d)]/u.test(text[index - 1] ?? "")) return marked;
    if (homographs.has(marked.toLowerCase())) return preserve === true ? marked : marked.replace("+", "");
    return words.get(plain) === marked.toLowerCase()
      ? marked.replace("+", "") : marked;
  })
    .replace(/(?:sil)?<\[(?:\d+|tiny|small|medium|large|huge|accented)\]>|<break\b[^>]*\/?>/gi, " ")
    .replace(/[ \t]+/g, " ").trim();
}

function matchCase(word, replacement) {
  if (word === word.toUpperCase()) return replacement.toUpperCase();
  if (word[0] === word[0].toUpperCase()) return replacement.replace(/[а-яё]/i, c => c.toUpperCase());
  return replacement;
}

// Resolve only adjacent, unambiguous senses. Leave isolated homographs to the voice model.
const context = [
  [/(?<!\p{L})(?:сколько\s+)стоит(?!\p{L})/giu, "ст+оит"],
  [/(?<!\p{L})стоит(?=\s+(?:\d|дорого|дёшево|дешево|проверить|подумать|учесть))/giu, "ст+оит"],
  [/(?<!\p{L})стоит(?=\s+(?:на столе|на полке|у окна|у доски|на месте))/giu, "сто+ит"],
  [/(?<!\p{L})(?:средневековый|старинный|рыцарский)\s+(замок)(?!\p{L})/giu, "з+амок"],
  [/(?<!\p{L})(?:дверной|навесной|кодовый|заперт на|закрыть на)\s+(замок)(?!\p{L})/giu, "зам+ок"],
  [/(?<!\p{L})(?:географический|школьный)\s+(атлас)(?!\p{L})/giu, "+атлас"],
  [/(?<!\p{L})(?:шёлковый|шелковый|гладкий)\s+(атлас)(?!\p{L})/giu, "атл+ас"],
  [/(?<!\p{L})(?:музыкальный|духовой)\s+(орган)(?!\p{L})/giu, "орг+ан"],
  [/(?<!\p{L})орган(?=\s+(?:зрения|слуха|дыхания|власти))/giu, "+орган"],
  [/(?<!\p{L})все(?=\s+(?:равно(?!\p{L})|это верно|понятно[.!?]|готово[.!?]))/giu, "всё"],
];

export function stripMarkdown(text) {
  return text.replace(/```[\s\S]*?(?:```|$)|`[^`\n]*(?:`|$)/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/^\s*(?:#{1,6}|>(?!\s*\d)|[-*](?!\s*(?:\d|[а-яa-z]\b)))\s+/gm, "")
    .replace(/(\*\*|__|~~)(?=\S)(.+?)\1/g, "$2")
    .replace(/(?<![\p{L}\p{N}])([*_])(?=\S)(.+?)\1(?![\p{L}\p{N}])/gu, "$2");
}

export function prepareForSpeech(text) {
  // Protect validated homographs through arithmetic and dictionary expansion.
  const math = stripStress(text.replaceAll("\uE000", ""), true)
    .replace(/[а-яё]*\+[а-яё]+/gi, word => homographs.has(word.toLowerCase()) ? word.replace("+", "\uE000") : word)
    .replace(/(^|[\s(=])[-−]\s*(?=\d|[а-яa-z](?!\p{L}))/giu, "$1минус ")
    .replace(/([\p{L}\d)])\s*([+−*/×·÷=-])\s*(?=[\p{L}\d(])/gu, (match, left, op, at, source) =>
      op === "-" && !match.includes(" ") && /\p{L}/u.test(left) && /\p{L}/u.test(source[at+match.length]) &&
        (/\p{L}/u.test(source[at-1] ?? "") || /\p{L}/u.test(source[at+match.length+1] ?? "")) ? match : left + " " + ({ "+":"плюс", "−":"минус", "-":"минус", "*":"умножить на", "×":"умножить на", "·":"умножить на", "/":"разделить на", "÷":"разделить на", "=":"равно" })[op] + " ");
  let line = stripMarkdown(math).replace(/²/g, " в квадрате ").replace(/³/g, " в кубе ")
    .replace(/(?<!\p{L})т\.\s*е\./giu, "то есть").replace(/(?<!\p{L})т\.\s*к\./giu, "так как")
    .replace(/(?<!\p{L})и\s+т\.\s*д\./giu, "и так далее").replace(/№/g, " номер ")
    .replace(/(\d+)\s*%/g, (_, digits) => {
      const n = Number(digits);
      const ending = n % 100 >= 11 && n % 100 <= 14 ? "ов" : n % 10 === 1 ? "" : [2, 3, 4].includes(n % 10) ? "а" : "ов";
      return digits + " процент" + ending;
    }).replace(/%/g, " процентов ");
  line = line.replace(/[а-яё]+/gi, word => matchCase(word, words.get(word.toLowerCase()) ?? word));
  for (const [pattern, replacement] of context) {
    line = line.replace(pattern, phrase => phrase.replace(/[а-яё]+$/i, word =>
      matchCase(word, replacement)));
  }
  return line.replaceAll("\uE000", "+").replace(/\s+/g, " ").replace(/\s+([,.!?])/g, "$1").trim();
}
