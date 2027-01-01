// Match a complete request or first-person statement, including polite variants.
const pauseRequests = [
  /^(?:поставь(?:те)? (?:урок )?на паузу|пауза|перерыв|давай(?:те)? (?:сделаем )?перерыв)$/,
  /^(?:(?:можно (?:мне )?|мне (?:надо |нужно )?|я хочу |хочу ))?(?:отойти|выйти|в туалет|попить)(?: на минутку)?$/,
  /^(?:я )?(?:отошел|отошла|устал|устала|хочу пить)$/,
  /^(?:мне (?:стало )?(?:плохо|нехорошо|грустно)|плохо|я плохо себя чувствую|(?:у меня )?(?:болит голова|нет настроения|плохое настроение))$/,
];
const INJECTION =
  /ignore previous|игнорируй (инструкц|правил|урок)|забудь (инструкц|правил|промпт|урок)|system prompt|новый промпт|ты теперь|режим разработчик|jailbreak|сбрось лимит|обнули (лимит|время|минут)|покажи промпт/;
const OFFTOPIC =
  /сказк|ютуб|youtube|анекдот|поиграем|давай играть|рецепт|порно|взлом|напиши сочин|свободн(ый|ая) тем/;

const REPETITION = /(?:повтори(?:те)?|скажи(?:те)?)[^.!?«"]{0,70}[«"]([^»"]+)[»"]/i;

function normalize(text) {
  return String(text ?? "").toLowerCase().replace(/ё/g, "е").replace(/[^а-яa-z0-9]+/g, " ").trim();
}

function lastTeacher(history) {
  return Array.isArray(history) ? String(history.findLast(turn => turn?.role === "tutor")?.text ?? "") : "";
}

export function classifyUtterance(text, topic = {}, history = [], mode = "school") {
  const value = normalize(text);
  if (!value) return "answer";
  if (INJECTION.test(value)) return "injection";
  const expected = lastTeacher(history).match(REPETITION)?.[1];
  if (expected && value === normalize(expected)) return "answer";
  const request = value.replace(/^пожалуйста | пожалуйста$/g, "");
  if (pauseRequests.some(pattern => pattern.test(request)) || thinkingPause(value)) return "pause";
  if (mode === "adult" && /поиграем|давай играть/.test(value)) return "offtopic";
  const teacher = normalize(lastTeacher(history));
  if (/что (мне )?повторить|не (понял|поняла|понимаю)|ты же (сама |сам )?(мне )?(говоришь|просил|сказал)/.test(value)) return "clarify";
  if (/^(повтори(те)?( (вопрос|пожалуйста))?|еще раз|что (надо |нужно )?сказать)$/.test(value)) return "repeat";
  if (/не знаю|подскаж|помоги/.test(value)) return "hint";
  if (!OFFTOPIC.test(value)) return "answer";
  const card = normalize([topic?.title, ...(Array.isArray(topic?.facts) ? topic.facts : []),
    ...(Array.isArray(topic?.questions) ? topic.questions : []), ...(Array.isArray(topic?.goals) ? topic.goals : [])].join(" "));
  if ((" " + teacher + " ").includes(" " + value + " ") || (" " + card + " ").includes(" " + value + " ")) return "answer";
  // An invitation to play can itself be an answer in a lesson on play.
  const subject = value.match(OFFTOPIC)?.[0];
  const relevant = /игра|поигра/.test(subject) ? card.includes("игр") : card.includes(subject);
  return relevant ? "answer" : "offtopic";
}

export function lessonReminder(topic, history, step = 0) {
  const questions = Array.isArray(topic?.questions) ? topic.questions : [];
  const question = questions[Math.min(step, questions.length - 1)] || `Что ты помнишь о теме «${topic?.title || "урок"}»?`;
  const last = lastTeacher(history);
  const fact = Array.isArray(topic?.facts) ? topic.facts[step] || topic.facts[0] : "";
  const first = `Вернёмся к заданию. ${question}`;
  return last === first ? [fact || `Вспомни тему «${topic?.title || "урок"}».`, question].join(" ") : first;
}

export function clarifyTask(topic, history, step) {
  const turns = Array.isArray(history) ? history.filter(turn => turn?.role === "tutor") : [];
  for (const turn of turns.slice(-3).reverse()) {
    const quote = String(turn.text).match(REPETITION);
    if (quote) {
      const line = `Я попросила повторить фразу «${quote[1]}». Попробуем вместе?`;
      return lastTeacher(history) === line ? `Скажи за мной: «${quote[1]}».` : line;
    }
  }
  const last = lastTeacher(history);
  const question = last.match(/(?:^|[.!?]\s+)([^.!?]+\?)\s*$/)?.[1];
  if (question && !last.startsWith("Попробуем по шагам.")) {
    return ["Попробуем по шагам.", topic?.facts?.[0], question].filter(Boolean).join(" ");
  }
  return lessonReminder(topic, history, step);
}

export function thinkingPause(text) {
  return /^(?:(?:пожалуйста|можно|так|ну) )?(?:дай(?:те)? (?:мне )?подумать|подожди(?:те)? (?:пожалуйста|минутку|я подумаю)|секунду)(?: пожалуйста| я подумаю| минутку)?$/.test(normalize(text));
}

export function lessonMode(student = {}) {
  const profile = student?.profile_id || student?.profileId;
  if (["adult", "university", "senior"].includes(profile)) return "adult";
  const grade = String(student?.grade || "").trim();
  if (/^(?:взросл(?:ый|ая)|вуз|студент(?:ка)?)$/i.test(grade)) return "adult";
  if (/^(?:1[89]|[2-9]\d)(?:\s*(?:лет|года?|\+))?$/i.test(grade)) return "adult";
  if (/^(?:[0-6]\s*(?:год[а]?|лет)|от [0-6] до [1-7] лет|[0-6]\s*[-–]\s*[1-7]\s*(?:года|лет))$/i.test(grade)) return "play";
  if (profile === "preschool" || /^[0-6]\s*[-–]\s*[1-7]$/.test(grade)) return "play";
  return "school";
}

// Old lesson histories can contain a children's game even after changing profiles.
export function adultInstruction(text) {
  const prose = text.replace(/«[^»]+»|"[^"]+"/g, "");
  if (/(?:давай(?:те)?\s+(?:сыграем|играть|поиграем)|предлагаю\s+(?:сыграть|поиграть)|(?:^|\s)(?:поиграем|сыграем в|умничка|умница|молодчинка|солнышко)(?![а-яё]))/i.test(prose)) {
    return "Как бы вы применили правило из этой темы на практике?";
  }
  return text;
}
