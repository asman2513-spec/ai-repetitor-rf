export type LevelId = "starter" | "confident" | "advanced";

export interface Profile {
  id: string;
  title: string;
  ages: string;
  blurb: string;
  address: "ты" | "вы";
}

export interface Level {
  id: LevelId;
  title: string;
  blurb: string;
}

export interface Subject {
  id: string;
  title: string;
  profiles: string[];
  blurb: string;
}

export interface LessonMeta {
  id: string;
  subjectId: string;
  profiles: string[];
  title: string;
  summary: string;
  minutes: number;
}

/** Учебный код семейной парты в прототипе. Это не защита и не секрет. */
export const DEMO_PIN = "2468";

export const PROFILES: Profile[] = [
  {
    id: "preschool",
    title: "Дошкольник",
    ages: "4–6 лет",
    blurb: "Короткий разговор, крупные шаги, одна задача за раз.",
    address: "ты",
  },
  {
    id: "primary",
    title: "Начальная школа",
    ages: "7–10 лет",
    blurb: "Счёт, чтение и русский язык спокойным темпом.",
    address: "ты",
  },
  {
    id: "middle",
    title: "Основная школа",
    ages: "11–15 лет",
    blurb: "Алгебра и физика: сначала ход, потом ответ.",
    address: "ты",
  },
  {
    id: "high",
    title: "Старшая школа",
    ages: "16–17 лет",
    blurb: "Учебные примеры к экзаменам. Не официальные варианты.",
    address: "вы",
  },
  {
    id: "university",
    title: "Студент вуза",
    ages: "18–25 лет",
    blurb: "Высшая математика и начало программирования.",
    address: "вы",
  },
  {
    id: "adult",
    title: "Взрослый",
    ages: "26–45 лет",
    blurb: "Цифровая грамотность и язык для работы.",
    address: "вы",
  },
  {
    id: "senior",
    title: "Опытный ученик",
    ages: "46–60+",
    blurb: "Бытовые расчёты и цифровые сервисы без спешки.",
    address: "вы",
  },
];

export const LEVELS: Level[] = [
  {
    id: "starter",
    title: "Начинаю",
    blurb: "Подсказка видна сразу, фразы короче.",
  },
  {
    id: "confident",
    title: "Уже получается",
    blurb: "Сначала пробуете сами, подсказка по просьбе.",
  },
  {
    id: "advanced",
    title: "Хочу глубже",
    blurb: "К шагу добавляется зачем это устроено именно так.",
  },
];

export const SUBJECTS: Subject[] = [
  {
    id: "math",
    title: "Математика",
    profiles: ["preschool", "primary", "middle", "high", "senior"],
    blurb: "От яблок на столе до функции и скидки в магазине.",
  },
  {
    id: "reading",
    title: "Чтение",
    profiles: ["preschool"],
    blurb: "Первая буква и звук, без прописей на скорость.",
  },
  {
    id: "russian",
    title: "Русский язык",
    profiles: ["primary"],
    blurb: "Корень слова на знакомых примерах.",
  },
  {
    id: "physics",
    title: "Физика",
    profiles: ["middle"],
    blurb: "Скорость как путь, делённый на время.",
  },
  {
    id: "calculus",
    title: "Высшая математика",
    profiles: ["university"],
    blurb: "Производная на одной функции, с проверкой числа.",
  },
  {
    id: "programming",
    title: "Программирование",
    profiles: ["university"],
    blurb: "Переменная как подписанная ячейка.",
  },
  {
    id: "digital",
    title: "Цифровая грамотность",
    profiles: ["adult", "senior"],
    blurb: "Письмо-ловушка и видеозвонок близкому.",
  },
  {
    id: "english",
    title: "Английский для работы",
    profiles: ["adult"],
    blurb: "Одна вежливая фраза: перенести встречу.",
  },
];

export const LESSONS: LessonMeta[] = [
  {
    id: "apples",
    subjectId: "math",
    profiles: ["preschool"],
    title: "Яблоки на парте",
    summary: "Сложить две маленькие группы и отнять одно.",
    minutes: 6,
  },
  {
    id: "first-letter",
    subjectId: "reading",
    profiles: ["preschool"],
    title: "Первая буква",
    summary: "Слово «кот» и звук в начале.",
    minutes: 5,
  },
  {
    id: "half",
    subjectId: "math",
    profiles: ["primary"],
    title: "Половина",
    summary: "Половина и четверть от восьми.",
    minutes: 8,
  },
  {
    id: "root",
    subjectId: "russian",
    profiles: ["primary"],
    title: "Корень слова",
    summary: "Дом, домик, домашний — общая часть.",
    minutes: 8,
  },
  {
    id: "equation",
    subjectId: "math",
    profiles: ["middle"],
    title: "Уравнение",
    summary: "2x + 6 = 14: сначала ход, потом x.",
    minutes: 10,
  },
  {
    id: "speed",
    subjectId: "physics",
    profiles: ["middle"],
    title: "Скорость",
    summary: "Путь и время, ответ в км/ч.",
    minutes: 8,
  },
  {
    id: "linear",
    subjectId: "math",
    profiles: ["high"],
    title: "Линейная функция",
    summary: "Учебный пример y = 2x − 4. Не вариант экзамена.",
    minutes: 10,
  },
  {
    id: "derivative",
    subjectId: "calculus",
    profiles: ["university"],
    title: "Производная x²",
    summary: "Формула и значение в точке.",
    minutes: 12,
  },
  {
    id: "variable",
    subjectId: "programming",
    profiles: ["university"],
    title: "Переменная",
    summary: "Имя, значение и шаг x = x + 1.",
    minutes: 10,
  },
  {
    id: "phishing",
    subjectId: "digital",
    profiles: ["adult"],
    title: "Письмо с сюрпризом",
    summary: "Как не открыть чужую ссылку «из банка».",
    minutes: 8,
  },
  {
    id: "meeting",
    subjectId: "english",
    profiles: ["adult"],
    title: "Перенос встречи",
    summary: "Вежливая фраза и слово Thursday.",
    minutes: 8,
  },
  {
    id: "discount",
    subjectId: "math",
    profiles: ["senior"],
    title: "Скидка в магазине",
    summary: "20% от 850 ₽ и сумма к оплате.",
    minutes: 8,
  },
  {
    id: "videocall",
    subjectId: "digital",
    profiles: ["senior"],
    title: "Видеозвонок",
    summary: "Какая кнопка включает камеру.",
    minutes: 7,
  },
];

export function profileById(id: string): Profile | undefined {
  return PROFILES.find((item) => item.id === id);
}

export function subjectsFor(profileId: string): Subject[] {
  return SUBJECTS.filter((item) => item.profiles.includes(profileId));
}

export function lessonsFor(profileId: string, subjectId: string): LessonMeta[] {
  return LESSONS.filter(
    (item) => item.subjectId === subjectId && item.profiles.includes(profileId),
  );
}

export function lessonById(id: string): LessonMeta | undefined {
  return LESSONS.find((item) => item.id === id);
}
