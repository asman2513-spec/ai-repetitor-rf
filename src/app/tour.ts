import { local as localStorage } from "./storage.ts";
const seen = "airf-tour-050";
const steps = [
  ["Добро пожаловать за парту!", "Я помогу разобраться в теме. Сначала пример, потом можно попробовать самостоятельно.", "Посмотреть парту"],
  ["Кто сегодня занимается?", "В кабинете родителя у каждого ученика своя карточка. Выберите её, чтобы сохранить успехи.", "Войти как ученик"],
  ["Что будем изучать?", "Нажми «К занятиям». В модулях выбери свой предмет и программу для своего класса.", "Выбрать модуль"],
  ["С какой темы начнём?", "Найди название из учебника или выбери тему из списка. Когда разберёмся, я предложу следующую.", "Выбрать тему"],
  ["Теперь твоя очередь", "Разреши браузеру микрофон. В режиме «Удерживать» нажми на круг, скажи ответ и отпусти. Можно выбрать вариант на листе, заполнить пропуск или написать ответ.", "Попробовать дальше"],
  ["Нужна помощь с домашним заданием?", "В модулях открой «Продлёнка». Пришли условие и расскажи, что уже получилось.", "К паузе"],
  ["Можно отдохнуть", "Скажи «мне плохо» или «можно в туалет», или нажми «Пауза». Микрофон выключится. Вернёшься — нажми «Я на месте».", "Начать заниматься"],
];

export function tourNeeded() { return !localStorage.getItem(seen); }

export function showTour() {
  if (document.querySelector("#family-tour")) return;
  const dialog = document.createElement("dialog");
  dialog.id = "family-tour";
  dialog.className = "paper pay";
  dialog.setAttribute("aria-labelledby", "tour-title");
  let index = 0;
  const finish = () => { localStorage.setItem(seen, "1"); dialog.close(); };
  const render = () => {
    const [title, description, action] = steps[index];
    dialog.innerHTML = `<p class="eyebrow">Как пользоваться · ${index + 1} из ${steps.length}</p>
      <h2 id="tour-title">${title}</h2><p>${description}</p>
      <button class="btn" data-next>${action}</button>
      ${index ? '<button class="btn ghost" data-back>Назад</button>' : ""}
      <button class="btn ghost" data-skip>Пропустить</button>`;
    dialog.querySelector<HTMLButtonElement>("[data-next]")!.focus();
  };
  dialog.onclick = event => {
    const button = event.target as HTMLElement;
    if (button.hasAttribute("data-skip")) finish();
    else if (button.hasAttribute("data-back")) { index--; render(); }
    else if (button.hasAttribute("data-next")) {
      if (index + 1 === steps.length) finish();
      else { index++; render(); }
    }
  };
  dialog.oncancel = () => localStorage.setItem(seen, "1");
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  render();
  dialog.showModal();
}
