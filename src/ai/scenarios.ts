import type { LevelId } from "../content/catalog.ts";
import type { BoardBlock } from "./types.ts";

export interface LessonStep {
  say: string;
  board: BoardBlock[];
  accept: RegExp[];
  hint: string;
  chips: string[];
  advanced?: string;
}

export interface LessonScript {
  id: string;
  steps: LessonStep[];
  doneSay: string;
  doneBoard: BoardBlock[];
}

const letter = (label: string, tone: "clay" | "lamp" | "pine" | "ink" = "ink") => ({
  label,
  tone,
});

function withLevel(step: LessonStep, level: LevelId): LessonStep {
  const board = step.board.map((block) => ({ ...block }));
  if (level === "starter") {
    board.push({ type: "note", text: `Подсказка уже на доске: ${step.hint}` });
  }
  if (level === "advanced" && step.advanced) {
    board.push({ type: "note", text: step.advanced });
  }
  return { ...step, board };
}

export function scriptFor(lessonId: string, level: LevelId): LessonScript | null {
  const script = SCRIPTS[lessonId];
  if (!script) return null;
  return {
    ...script,
    steps: script.steps.map((step) => withLevel(step, level)),
  };
}

const SCRIPTS: Record<string, LessonScript> = {
  apples: {
    id: "apples",
    steps: [
      {
        say: "На парте три красных яблока и два жёлтых. Сколько яблок вместе? Скажи число.",
        hint: "Соедини группы: три и ещё два.",
        chips: ["Четыре", "Пять"],
        advanced: "Сложение здесь — просто общее число предметов, порядок групп не важен.",
        accept: [/(^|[^\d])5([^\d]|$)/, /пят/],
        board: [
          { type: "kicker", text: "Математика · 4–6" },
          { type: "title", text: "Яблоки на парте" },
          {
            type: "tokens",
            caption: "Красные и жёлтые",
            items: [
              letter("яблоко", "clay"),
              letter("яблоко", "clay"),
              letter("яблоко", "clay"),
              letter("яблоко", "lamp"),
              letter("яблоко", "lamp"),
            ],
          },
          { type: "text", text: "3 красных и 2 жёлтых. Сколько всего?" },
        ],
      },
      {
        say: "Верно, пять. Одно яблоко съели. Сколько осталось?",
        hint: "От пяти отними один.",
        chips: ["Три", "Четыре"],
        accept: [/(^|[^\d])4([^\d]|$)/, /четыр/],
        board: [
          { type: "kicker", text: "Шаг 2" },
          { type: "title", text: "Одно убрали" },
          {
            type: "tokens",
            caption: "Было пять",
            items: [
              letter("яблоко", "clay"),
              letter("яблоко", "clay"),
              letter("яблоко", "clay"),
              letter("яблоко", "lamp"),
              letter("пусто", "ink"),
            ],
          },
          { type: "equation", lines: ["5 − 1 = ?"] },
        ],
      },
    ],
    doneSay: "Осталось четыре. Ты сложил группы и спокойно отнял одно. Урок закончен.",
    doneBoard: [
      { type: "title", text: "Получилось" },
      { type: "result", ok: true, text: "5 яблок вместе, после одного съеденного остаётся 4." },
    ],
  },
  "first-letter": {
    id: "first-letter",
    steps: [
      {
        say: "На доске слово кот. Какая первая буква? Можно сказать звук или букву.",
        hint: "Слово начинается так же, как «кит» и «ком».",
        chips: ["К", "Т"],
        advanced: "Буква К обозначает звук [к]. В этом слове он стоит в начале.",
        accept: [/^к$/, /^k$/, /^ка$/, /буква к/, /звук к/, /это к/],
        board: [
          { type: "kicker", text: "Чтение · 4–6" },
          { type: "title", text: "Слово на доске" },
          {
            type: "tokens",
            items: [letter("К", "pine"), letter("О", "ink"), letter("Т", "ink")],
          },
          { type: "text", text: "Прочитай первую букву." },
        ],
      },
    ],
    doneSay: "Да, первая буква К. С этого звука и начинается «кот».",
    doneBoard: [
      { type: "title", text: "Буква на месте" },
      { type: "result", ok: true, text: "Кот начинается с К." },
    ],
  },
  half: {
    id: "half",
    steps: [
      {
        say: "На доске восемь кружков. Сколько кружков в половине? Скажи число.",
        hint: "Положи кружки в две равные кучки.",
        chips: ["Три", "Четыре"],
        advanced: "Половина — это деление на 2. 8 ÷ 2 = 4, значит 1/2 от 8 равна 4.",
        accept: [/(^|[^\d])4([^\d]|$)/, /четыр/],
        board: [
          { type: "kicker", text: "Математика · 7–10" },
          { type: "title", text: "Половина от восьми" },
          {
            type: "tokens",
            caption: "Восемь кружков",
            items: Array.from({ length: 8 }, () => letter("●", "pine")),
          },
          { type: "equation", lines: ["1/2 от 8 = ?"] },
        ],
      },
      {
        say: "Четыре — это половина. А четверть от восьми — сколько?",
        hint: "Четверть меньше половины: раздели 8 на 4.",
        chips: ["Два", "Шесть"],
        accept: [/(^|[^\d])2([^\d]|$)/, /два/, /две/],
        board: [
          { type: "title", text: "Теперь четверть" },
          { type: "equation", lines: ["8 ÷ 2 = 4", "8 ÷ 4 = ?"] },
          { type: "text", text: "Четверть — одна часть из четырёх равных." },
        ],
      },
    ],
    doneSay: "Да, четверть от восьми — это два. Половина была четыре, четверть вдвое меньше.",
    doneBoard: [
      { type: "result", ok: true, text: "1/2 от 8 = 4. 1/4 от 8 = 2." },
    ],
  },
  root: {
    id: "root",
    steps: [
      {
        say: "Посмотри на слова: дом, домик, домашний. Какая общая часть стоит в начале каждого?",
        hint: "Она короткая и сама по себе значит жилище.",
        chips: ["Дом", "Ик"],
        advanced: "Корень — общая часть родственных слов. Окончания и суффиксы меняются, корень держит смысл.",
        accept: [/(^|[^a-zа-я])дом($|[^a-zа-я])/],
        board: [
          { type: "kicker", text: "Русский язык · 7–10" },
          { type: "title", text: "Родственные слова" },
          {
            type: "steps",
            items: [
              { label: "1", text: "дом", state: "now" },
              { label: "2", text: "дом-ик", state: "wait" },
              { label: "3", text: "дом-ашн-ий", state: "wait" },
            ],
          },
          { type: "text", text: "Найди часть, которая не меняется." },
        ],
      },
    ],
    doneSay: "Верно: общая часть — дом. Это корень. От него собраны домик и домашний.",
    doneBoard: [
      { type: "title", text: "Корень найден" },
      { type: "result", ok: true, text: "Корень «дом». Суффиксы -ик и -ашн- и окончание добавляют оттенок, смысл дома остаётся." },
    ],
  },
  equation: {
    id: "equation",
    steps: [
      {
        say: "Решаем 2x плюс 6 равно 14. Что сделать первым: убрать 6 из обеих частей или сразу разделить на 2?",
        hint: "Сначала убери слагаемое 6, чтобы рядом с иксом остался только множитель.",
        chips: ["Сразу разделить на 2", "Уберём 6 из обеих частей"],
        advanced: "К обеим частям равенства можно прибавить одно и то же число. Минус 6 слева гасит плюс 6 и не ломает равенство.",
        accept: [/убер/, /выч/, /отним/, /минус/, /из обеих/, /- ?6/, /шест/],
        board: [
          { type: "kicker", text: "Алгебра · 11–15" },
          { type: "title", text: "Линейное уравнение" },
          { type: "equation", lines: ["2x + 6 = 14"] },
          { type: "text", text: "Выбери первый ход и скажи его своими словами." },
        ],
      },
      {
        say: "Да. Вычитаем 6: 2x равно 8. Чему равен x?",
        hint: "Раздели 8 на 2.",
        chips: ["x = 8", "x = 4"],
        accept: [/x\s*=\s*4/, /(^|[^\d])4([^\d]|$)/, /четыр/, /равен 4/, /равна 4/],
        board: [
          { type: "title", text: "После первого хода" },
          { type: "equation", lines: ["2x + 6 = 14", "2x = 8", "x = ?"] },
        ],
      },
    ],
    doneSay: "x равен 4. Проверка: 2 умножить на 4 плюс 6 равно 14. Уравнение сошлось.",
    doneBoard: [
      { type: "equation", lines: ["2x + 6 = 14", "2x = 8", "x = 4"] },
      { type: "result", ok: true, text: "Проверка: 2·4 + 6 = 14." },
    ],
  },
  speed: {
    id: "speed",
    steps: [
      {
        say: "Велосипедист проехал 120 километров за 2 часа. Какая скорость в километрах в час? Назови число.",
        hint: "Скорость — это путь, делённый на время. 120 разделить на 2.",
        chips: ["120", "60"],
        advanced: "Формула v = s / t считает среднюю скорость. Здесь путь и время уже даны в согласованных единицах.",
        accept: [/(^|[^\d])60([^\d]|$)/, /шестьдесят/],
        board: [
          { type: "kicker", text: "Физика · 11–15" },
          { type: "title", text: "Средняя скорость" },
          { type: "equation", lines: ["s = 120 км", "t = 2 ч", "v = s / t"] },
          {
            type: "steps",
            items: [
              { label: "путь", text: "120 км", state: "done" },
              { label: "время", text: "2 ч", state: "done" },
              { label: "скорость", text: "?", state: "now" },
            ],
          },
        ],
      },
    ],
    doneSay: "Скорость 60 километров в час. Путь разделили на время и не перепутали единицы.",
    doneBoard: [
      { type: "equation", lines: ["v = 120 / 2", "v = 60 км/ч"] },
      { type: "result", ok: true, text: "60 км/ч." },
    ],
  },
  linear: {
    id: "linear",
    steps: [
      {
        say: "Это учебный пример, не вариант экзамена. Функция y равно 2x минус 4. Чему равно y, если x равно 3?",
        hint: "Подставьте 3 вместо x: 2 умножить на 3 и вычесть 4.",
        chips: ["y = 10", "y = 2"],
        advanced: "График y = 2x − 4 — прямая. Коэффициент 2 задаёт наклон, −4 сдвигает прямую вниз.",
        accept: [/y\s*=\s*2\b/, /равно 2\b/, /равна 2\b/, /^2$/, /^два$/, /это 2\b/, /будет 2\b/, /ответ 2\b/],
        board: [
          { type: "kicker", text: "Учебный пример · 16–17" },
          { type: "title", text: "Значение функции" },
          { type: "equation", lines: ["y = 2x − 4", "x = 3", "y = ?"] },
          { type: "note", text: "Не официальный экзаменационный материал." },
        ],
      },
      {
        say: "y равно 2. При каком x функция равна нулю?",
        hint: "Решите 2x − 4 = 0. Сначала верните 4, потом разделите на 2.",
        chips: ["x = 4", "x = 2"],
        accept: [/x\s*=\s*2\b/, /равен 2/, /равно 2/, /(^|[^\d])2([^\d]|$)/],
        board: [
          { type: "title", text: "Нуль функции" },
          { type: "equation", lines: ["2x − 4 = 0", "2x = 4", "x = ?"] },
        ],
      },
    ],
    doneSay: "При x равном 2 функция равна нулю. При x равном 3 значение было 2. Пример разобран.",
    doneBoard: [
      { type: "equation", lines: ["y(3) = 2", "y = 0 при x = 2"] },
      { type: "result", ok: true, text: "Учебный пример закрыт. Это не вариант экзамена." },
    ],
  },
  derivative: {
    id: "derivative",
    steps: [
      {
        say: "Функция f от x равна x в квадрате. Как записать её производную? Достаточно формулы.",
        hint: "Степень спускается множителем, показатель уменьшается на один: 2x.",
        chips: ["x в квадрате", "2x"],
        advanced: "Производная в точке — скорость изменения. Для степенной функции (xⁿ)' = n·xⁿ⁻¹, здесь n = 2.",
        accept: [/2\s*x/, /2\s*\*\s*x/, /два икс/, /2 икс/],
        board: [
          { type: "kicker", text: "Вуз · высшая математика" },
          { type: "title", text: "Производная степенной функции" },
          { type: "equation", lines: ["f(x) = x²", "f'(x) = ?"] },
        ],
      },
      {
        say: "Производная равна 2x. Чему она равна в точке x равно 3? Назовите число.",
        hint: "Подставьте 3 в 2x.",
        chips: ["3", "6"],
        accept: [/(^|[^\d])6([^\d]|$)/, /шест/],
        board: [
          { type: "title", text: "Значение в точке" },
          { type: "equation", lines: ["f'(x) = 2x", "x = 3", "f'(3) = ?"] },
        ],
      },
    ],
    doneSay: "В точке 3 производная равна 6. Формула 2x, подстановка отдельным шагом.",
    doneBoard: [
      { type: "equation", lines: ["f(x) = x²", "f'(x) = 2x", "f'(3) = 6"] },
      { type: "result", ok: true, text: "Производная найдена и посчитана в точке." },
    ],
  },
  variable: {
    id: "variable",
    steps: [
      {
        say: "В программе есть подписанная ячейка: у неё имя и лежит внутри число. Как называется такая ячейка?",
        hint: "Имя можно выбрать, например x, а внутри хранится значение.",
        chips: ["Папка", "Переменная"],
        advanced: "Имя переменной — адрес для человека. Значение можно прочитать и заменить. Тип говорит, что именно там лежит.",
        accept: [/перемен/],
        board: [
          { type: "kicker", text: "Вуз · программирование" },
          { type: "title", text: "Имя и значение" },
          {
            type: "steps",
            items: [
              { label: "имя", text: "x", state: "now" },
              { label: "значение", text: "3", state: "wait" },
            ],
          },
          { type: "text", text: "Как назвать такую ячейку одним словом?" },
        ],
      },
      {
        say: "Да, это переменная. Сейчас x равно 3. Выполняем шаг x равно x плюс 1. Чему стало равно x?",
        hint: "Сначала читаем старое значение 3, прибавляем 1 и записываем результат обратно.",
        chips: ["3", "4"],
        accept: [/(^|[^\d])4([^\d]|$)/, /четыр/],
        board: [
          { type: "title", text: "Присваивание" },
          { type: "equation", lines: ["x = 3", "x = x + 1", "x = ?"] },
        ],
      },
    ],
    doneSay: "x стало равно 4. Справа сначала посчитали 3 плюс 1, потом записали результат в ту же переменную.",
    doneBoard: [
      { type: "equation", lines: ["x = 3", "x = x + 1", "x = 4"] },
      { type: "result", ok: true, text: "Переменная хранит имя и текущее значение. Присваивание заменяет значение." },
    ],
  },
  phishing: {
    id: "phishing",
    steps: [
      {
        say: "На доске письмо: вас торопят перейти по ссылке и «подтвердить карту». Стоит ли переходить? Ответьте да или нет и почему, коротко.",
        hint: "Банк так не просит данные. Это похоже на фишинг: ссылку открывать не нужно.",
        chips: ["Да, банк же написал", "Нет, это похоже на ловушку"],
        advanced: "Спешка, чужой адрес и просьба ввести карту — типичный набор социальной инженерии. Канал сообщения не доказывает отправителя.",
        accept: [/нет/, /не надо/, /не стоит/, /нельзя/, /фиш/, /ловуш/, /опасно/, /не открыв/],
        board: [
          { type: "kicker", text: "Цифровая грамотность · взрослым" },
          { type: "title", text: "Письмо с сюрпризом" },
          {
            type: "mail",
            from: "security@bank-alert-check.ru",
            subject: "Срочно подтвердите карту",
            body: "Ваш счёт ограничат через час. Перейдите по ссылке и введите номер карты.",
          },
        ],
      },
      {
        say: "Верно, переходить не нужно. Куда безопаснее зайти, если хотите проверить, правда ли есть ограничение?",
        hint: "Откройте официальное приложение банка или наберите адрес сами. Не из этого письма.",
        chips: ["По ссылке из письма", "В официальное приложение банка"],
        accept: [/приложен/, /официал/, /лично/, /сам/, /сайт банка/, /не по ссылке/],
        board: [
          { type: "title", text: "Куда идти вместо ссылки" },
          {
            type: "steps",
            items: [
              { label: "1", text: "Письмо не открываем", state: "done" },
              { label: "2", text: "Проверяем через свой привычный вход", state: "now" },
              { label: "3", text: "Карту в чужую форму не вводим", state: "wait" },
            ],
          },
        ],
      },
    ],
    doneSay: "Да. Проверять такое письмо нужно через официальное приложение или адрес, который вы набрали сами. Ссылку из письма не открываем.",
    doneBoard: [
      { type: "result", ok: true, text: "Чужая срочная ссылка — не вход в банк. Привычное приложение или самостоятельно набранный адрес." },
    ],
  },
  meeting: {
    id: "meeting",
    steps: [
      {
        say: "Нужно вежливо попросить перенести встречу на четверг. Какая фраза подходит? Можно прочитать её вслух.",
        hint: "Could we move the meeting to Thursday?",
        chips: ["Move now.", "Could we move the meeting to Thursday?"],
        advanced: "Could we… мягче, чем императив Move the meeting. To Thursday называет новый день.",
        accept: [/could we move/, /move the meeting/],
        board: [
          { type: "kicker", text: "Английский для работы" },
          { type: "title", text: "Перенос встречи" },
          { type: "text", text: "Соберите вежливую просьбу: перенести встречу на четверг." },
          { type: "equation", lines: ["Could we move the meeting to Thursday?"] },
        ],
      },
      {
        say: "Фраза годится. Как будет Thursday по-русски?",
        hint: "Thursday — четвёртый рабочий день, четверг.",
        chips: ["Вторник", "Четверг"],
        accept: [/четверг/],
        board: [
          { type: "title", text: "День недели" },
          { type: "equation", lines: ["Thursday = ?"] },
        ],
      },
    ],
    doneSay: "Thursday — это четверг. Фразу можно отправить коллеге почти как есть.",
    doneBoard: [
      { type: "equation", lines: ["Could we move the meeting to Thursday?", "Thursday = четверг"] },
      { type: "result", ok: true, text: "Вежливая просьба собрана, день назван верно." },
    ],
  },
  discount: {
    id: "discount",
    steps: [
      {
        say: "Вещь стоит 850 рублей, скидка 20 процентов. Сколько рублей составляет сама скидка?",
        hint: "Десять процентов от 850 — это 85. Двадцать — вдвое больше.",
        chips: ["85 рублей", "170 рублей"],
        advanced: "20% = 0,2. 850 × 0,2 = 170. Так скидку считают от исходной цены, не от уже уменьшенной.",
        accept: [/(^|[^\d])170([^\d]|$)/, /сто семьдесят/],
        board: [
          { type: "kicker", text: "Бытовая математика · 46–60+" },
          { type: "title", text: "Ценник со скидкой" },
          { type: "equation", lines: ["Цена = 850 ₽", "Скидка = 20%", "Скидка в рублях = ?"] },
        ],
      },
      {
        say: "Скидка 170 рублей. Сколько останется заплатить?",
        hint: "Вычтите 170 из 850.",
        chips: ["680 рублей", "1020 рублей"],
        accept: [/(^|[^\d])680([^\d]|$)/, /шестьсот восемьдесят/],
        board: [
          { type: "title", text: "К оплате" },
          { type: "equation", lines: ["850 − 170 = ?"] },
        ],
      },
    ],
    doneSay: "К оплате 680 рублей. Скидка была 170, её вычли из исходной цены.",
    doneBoard: [
      { type: "equation", lines: ["20% от 850 = 170", "850 − 170 = 680"] },
      { type: "result", ok: true, text: "Платим 680 ₽." },
    ],
  },
  videocall: {
    id: "videocall",
    steps: [
      {
        say: "Вы уже открыли приложение и выбрали человека. Какую кнопку нажать, чтобы он вас увидел? Назовите её своими словами.",
        hint: "Нужна камера, не только микрофон. Часто это значок видеокамеры.",
        chips: ["Только микрофон", "Кнопку камеры"],
        advanced: "Видеозвонок включает два потока: звук и картинку. Камера отвечает за картинку. Её можно выключить отдельно, если хотите только говорить.",
        accept: [/камер/, /видео/],
        board: [
          { type: "kicker", text: "Цифровая грамотность · 46–60+" },
          { type: "title", text: "Позвонить и быть видимым" },
          {
            type: "steps",
            items: [
              { label: "1", text: "Открыть привычное приложение", state: "done" },
              { label: "2", text: "Выбрать человека", state: "done" },
              { label: "3", text: "Нажать кнопку с камерой", state: "now" },
            ],
          },
          { type: "text", text: "Микрофон передаёт голос. Камера передаёт лицо." },
        ],
      },
    ],
    doneSay: "Да, нужна кнопка камеры. После звонка её же можно выключить, если захотите остаться только с голосом.",
    doneBoard: [
      { type: "result", ok: true, text: "Камера включает картинку. Микрофон отдельно включает голос." },
    ],
  },
};

export function normalizeSpeech(text: string): string {
  return text
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[−–—]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

export function accepted(step: LessonStep, text: string): boolean {
  const value = normalizeSpeech(text);
  return step.accept.some((pattern) => pattern.test(value));
}
