import { PROFILES } from "../content/catalog.ts";
import type { AccountAccess, ParentCabinet, StudentCabinet } from "./account-client.ts";
import { escapeHtml } from "./board.ts";

const date = (time: number) => new Date(time).toLocaleString("ru-RU");
const duration = (ms: number) => {
  const minutes = Math.floor(ms / 60_000);
  return minutes > 0 ? `${minutes} мин ${Math.floor(ms / 1000) % 60} с` : `${Math.floor(ms / 1000)} с`;
};

export type RecoveryStage = "" | "request" | "confirm";

export function accountForm(register: boolean, recovery: RecoveryStage = "", login = "", busy = false): string {
  if (recovery) {
    const confirm = recovery === "confirm";
    return `<form class="panel account-form" method="post" data-action="account-reset-${recovery}">
      <h2>Восстановление пароля</h2>
      <label>Электронная почта или телефон аккаунта<input name="login" value="${escapeHtml(login)}" autocomplete="username" required maxlength="254"></label>
      ${confirm ? `<label>Код из письма или от владельца<input name="code" autocomplete="one-time-code" inputmode="numeric" pattern="[0-9]{8}" maxlength="8" required></label>
      <label>Новый пароль<input type="password" name="password" autocomplete="new-password" minlength="10" maxlength="256" required></label>` : ""}
      <button class="btn" type="submit">${confirm ? "Сохранить новый пароль" : "Получить код на почту"}</button>
      <button class="btn ghost" type="button" data-action="${confirm ? "reset-start" : "reset-have-code"}">${confirm ? "Запросить новый код" : "У меня уже есть код"}</button>
      <button class="btn ghost" type="button" data-action="reset-back">Вернуться ко входу</button>
    </form>`;
  }
  return `<form class="panel account-form" method="post" autocomplete="on" data-action="account-login">
    <label>Электронная почта${register ? "" : " или телефон"}<input type="${register ? "email" : "text"}" name="login" value="${escapeHtml(login)}" autocomplete="username" maxlength="254" required /></label>
    <label>Пароль<input name="password" type="password" autocomplete="${register ? "new-password" : "current-password"}"
      minlength="${register ? 10 : 1}" maxlength="256" required /></label>
    <label class="remember"><input name="remember" type="checkbox"> Запомнить ученика на доверенном устройстве</label>
    <button class="btn" type="submit"${busy ? ' disabled aria-busy="true"' : ""}>${busy
      ? register ? "Регистрируем…" : "Входим…"
      : register ? "Зарегистрироваться" : "Войти"}</button>
    <button class="btn ghost" type="button" data-action="account-toggle">${register ? "У меня есть аккаунт" : "Создать аккаунт"}</button>
    <button class="btn ghost" type="button" data-action="reset-start">Забыли пароль?</button>
  </form>`;
}

export function trialCountdown(ms:number): string {
  const seconds = Math.max(0, Math.ceil(ms/1000));
  const clock = [Math.floor(seconds/3600), Math.floor(seconds/60)%60, seconds%60]
    .map(n=>String(n).padStart(2,"0")).join(":");
  return seconds ? "Следующая пробная сессия через "+clock : "Пробное время обновилось. Откройте урок снова.";
}

function accessLine(access: AccountAccess): string {
  const b = access.billing;
  if (access.owner) return "Доступ владельца без ограничений.";
  if (access.promoActive) return access.promoUntil ? `Промодоступ до ${date(access.promoUntil)}.` : "Бессрочный промодоступ.";
  if (access.paid) return `Подписка действует. ${b?.plan ?? ""} · осталось уроков для старта ${b?.remainingLessons ?? 0}. ${b?.message ?? ""}`;
  if (!b) return "";
  return b.message || "Пробное время семьи · осталось "+duration(b.remainingMs);
}

const deadlines = new WeakMap<object,number>();
export function countdown(access?:AccountAccess) {
  const b = access?.billing;
  if (b?.reason !== "trial" || b.resetAt === undefined || b.serverTime === undefined) return "";
  const until = deadlines.get(b) ?? Date.now()+Number(b.resetAt)-Number(b.serverTime);
  deadlines.set(b,until);
  return `<p data-trial="${until}">${trialCountdown(until-Date.now())}</p>`;
}

export function tariffs(plans:ParentCabinet["plans"], demand = false) {
  if (!plans?.length) return "";
  return "<h3>Подписка · черновик, ориентировочные цены</h3>"+plans.map(item =>
    `<p>${escapeHtml(item.title)} · ${Number(item.lessons)} уроков до ${Number(item.minutes)} мин · ${Number(item.rubles)} ₽ за ${Number(item.periodMonths)} мес.
      ${demand ? `<button class="btn small" type="button" data-interest="${escapeHtml(item.id)}">Оформить подписку</button>` : ""}</p>`).join("");
}

export interface ImportPlan {
  candidates: { id: string; name: string; grade?: string }[];
  available: number;
  alreadyImported: number;
}

export function parentCabinet(cabinet: ParentCabinet, grade: string, pinFields: string, plan: ImportPlan | null): string {
  if (!validParent(cabinet)) return invalid;
  const { students, access } = cabinet;
  const contact = `<div class="panel"><h2>Подтверждение контакта</h2>
    <p>Подтвердите контакт до добавления учеников. Если почта недоступна, укажите другой адрес. После подтверждения он станет логином.</p>
    <form class="account-form" method="post" data-action="account-contact">
      <label>Новая почта, если требуется<input type="email" name="login" maxlength="254"></label>
      <button class="btn" type="submit">Получить код</button></form>
    <form class="account-form" method="post" data-action="account-confirm">
      <label>Код из письма<input name="code" autocomplete="one-time-code" pattern="[0-9]{8}" required></label>
      <button class="btn" type="submit">Подтвердить</button></form></div>`;
  if (cabinet.verified === false && cabinet.contactRequired !== false) return contact;
  const noMail = cabinet.verified === false;
  const statuses: Record<string,string> = {new:"Создан",pending:"Ожидает оплаты",waiting_for_capture:"Ожидает подтверждения",
    succeeded:"Оплачен",refunded:"Возвращён",canceled:"Отменён"};
  const checkout = !cabinet.payments ? "" : `<h3>${cabinet.testPayments ? "Симуляция ЮKassa без списания денег" : "Разовая оплата через ЮKassa"}</h3>
      <p>Один месяц без автопродления. Для семьи действует один урок одновременно. Учебный день начинается в 00:00 UTC.</p>
      ${(cabinet.plans ?? []).map(item => `<form data-action="account-buy" method="post">
        <input type="hidden" name="plan" value="${escapeHtml(item.id)}">
        <button class="btn small" type="submit">${escapeHtml(item.title)} · ${Number(item.lessons)} уроков до ${Number(item.minutes)} мин · ${Number(item.rubles) * (100 - Number(access.discountPercent ?? 0)) / 100} ₽</button>
      </form>`).join("")}
      ${cabinet.confirmation ? `<a class="btn" target="_blank" rel="noopener noreferrer" href="${escapeHtml(cabinet.confirmation)}">Перейти в ЮKassa</a>` : ""}
      ${(cabinet.orders ?? []).map(order => `<form data-action="${order.state === "new" ? "account-resume" : "account-order"}" method="post">
        <input type="hidden" name="order" value="${escapeHtml(order.id)}">
        <p>${Number(order.amount)/100} ₽ · ${escapeHtml(statuses[order.state] ?? "Проверяем")}</p>
        <button class="btn ghost small" type="submit">${order.state === "new" ? "Продолжить оформление заказа" : "Проверить заказ"}</button>
      </form>`).join("")}`;
  const accessPanel = `<div class="panel">
      <h2>Доступ к урокам</h2><p>${escapeHtml(accessLine(access))}</p>
      ${countdown(access)}${tariffs(cabinet.plans, cabinet.demand)}
      ${cabinet.demand ? `<form class="account-form panel" hidden data-action="account-interest" method="post">
        <h3>Хочу подписку</h3><p>Оставьте заявку без оплаты. Мы свяжемся с вами и обсудим условия.</p>
        <label>Тариф<select name="plan" required>${cabinet.plans?.map(p=>`<option value="${escapeHtml(p.id)}">${escapeHtml(p.title)}</option>`).join("")}</select></label>
        <label>Класс или возраст ученика<input name="grade" maxlength="50" required></label>
        <label>Предметы<input name="subjects" maxlength="200" required></label>
        <label>Как часто планируете заниматься?<input name="frequency" maxlength="100" required></label>
        <label>Email<input type="email" readonly value="${escapeHtml(cabinet.email ?? "")}"></label>
        <label>Телефон или Telegram (необязательно)<input name="contact" maxlength="120"></label>
        <label>Что важнее всего?<input name="comment" maxlength="400"></label>
        <label><input type="checkbox" name="consent" required> Согласен на связь по указанным контактам</label>
        <button class="btn" type="submit">Отправить заявку</button>
      </form>` : ""}
      ${access.discountPercent ? `<p>Ваша скидка на подписку: ${Number(access.discountPercent)}%.</p>` : ""}
      ${checkout}
      ${noMail ? "" : `<form class="account-form" data-action="account-promo">
        <label>Ввести промокод<input name="code" maxlength="100" autocomplete="off" required /></label>
        <button class="btn small" type="submit">Активировать</button>
      </form>`}
    </div>`;
  return `<div class="stack">
    ${noMail ? '<p role="status">Отправка почты не настроена. Можно добавлять учеников и заниматься без подтверждения контакта. Оплата и восстановление по почте недоступны.</p>' : ""}
    <h2>Ученики</h2>
    ${students.map((student) => `<article class="panel"><b>${escapeHtml(student.name)}</b>
      <div class="cabinet-actions">
        <button class="btn small" type="button" data-start-student="${escapeHtml(student.id)}">Войти как ученик</button>
        <button class="btn ghost small" type="button" data-student-stats="${escapeHtml(student.id)}">Статистика</button>
        <button class="btn ghost small" type="button" data-delete-student="${escapeHtml(student.id)}">Удалить</button>
      </div></article>`).join("") || "<p>Добавьте первый профиль ученика.</p>"}
    <form class="panel account-form" data-action="account-create-student">
      <label>Имя ученика<input name="name" maxlength="40" required /></label>
      <label>Возрастная группа<select name="profileId">${PROFILES.map((profile) => `<option value="${profile.id}">${escapeHtml(profile.title)}</option>`).join("")}</select></label>
      <label>Класс или возраст<input name="grade" maxlength="12" value="${escapeHtml(grade)}" /></label>
      <button class="btn small" type="submit">Добавить ученика</button>
    </form>
    ${accessPanel}
    ${cabinet.contactRequired === false ? "" : `<details><summary>Изменить контакт</summary>${contact}</details>`}
    <details class="panel" ${plan ? "open" : ""}><summary>Перенести профили с этого устройства</summary>
      ${plan ? `<form class="account-form" data-action="account-import-selection">
        <p>Свободных мест: ${Number(plan.available)}. Профилей на перенос: ${plan.candidates.length}. Уже перенесено: ${Number(plan.alreadyImported)}.</p>
        ${plan.available ? `<fieldset><legend>Выберите учеников</legend>
          ${plan.candidates.map(({ id, name, grade }) => `<label><input type="checkbox" name="legacy-id" value="${escapeHtml(id)}" />
            ${escapeHtml(name)}${grade ? ` · ${escapeHtml(grade)}` : ""}</label>`).join("")}</fieldset>
          <button class="btn small" type="submit">Перенести выбранных</button>`
          : "<p>Освободите место в аккаунте и откройте перенос заново.</p>"}
        <button class="btn ghost small" type="button" data-action="account-import-cancel">Отмена</button>
      </form>` : `<form class="account-form" data-action="account-import">${pinFields}
        <label>Отдельный ПИН старого сервера<input name="legacy-pin" required type="password" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" /></label>
        <label>Код оператора, если требуется<input name="enrollment" type="password" autocomplete="off" /></label>
        <button class="btn small" type="submit">Проверить список</button>
      </form>`}
    </details>
  </div>`;
}

export function studentCabinet({ student, stats, access }: StudentCabinet): string {
  if (!validStudent({student,stats})) return invalid;
  const { totals, days, topics, modules, place, homework } = stats;
  const marks = { correct: "Верно", incorrect: "Неверно", ungraded: "Без оценки" };
  return `<div class="stack">
    <section class="panel">
      <h2>${escapeHtml(student.name)}</h2>
      ${access ? escapeHtml(accessLine(access))+countdown(access) : ""}
      <p>Время занятий · ${duration(totals.activeMs)}</p>
      <p>Ответы, включая практику без зачёта · ${Number(totals.correct)} верных, ${Number(totals.incorrect)} неверных</p>
      <p>Продлёнка · ${Number(totals.homeworkChecks)} проверок, ${Number(totals.homeworkCorrect)} верных, ${Number(totals.homeworkIncorrect)} неверных</p>
      <p>Последнее место · ${place ? `${escapeHtml(place.title)}, шаг ${Number(place.step + 1)}${place.phase ? ` · ${escapeHtml(place.phase === "completed" ? "завершено" : place.phase)}` : ""}` : "уроков пока нет"}</p>
    </section>
    <section class="panel"><h2>Занятия по дням</h2>
      ${days.length ? `<table class="study-table"><thead><tr><th scope="col">День</th><th scope="col">Время</th>
        <th scope="col">Верно / неверно</th><th scope="col">Проверки</th></tr></thead><tbody>
        ${days.map((day) => `<tr><td>${escapeHtml(day.day)}</td><td>${duration(day.activeMs)}</td>
          <td>${Number(day.correct)} / ${Number(day.incorrect)}</td><td>${Number(day.homeworkChecks)}</td></tr>`).join("")}</tbody></table>` : "<p>Занятий пока нет.</p>"}
    </section>
    <section class="panel"><h2>Модули и темы</h2>
      ${modules.length ? `<ul>${modules.map(m => `<li>${escapeHtml(m.title)} · ${m.verified
        ? m.completed === m.total ? "пройден" : `${m.completed} из ${m.total} тем`
        : "практика без зачёта"}</li>`).join("")}</ul>` : "<p>Нет модулей на этой странице.</p>"}
      ${topics.length ? `<h3>Зачтённые темы</h3><ul>${topics.map(t=>`<li>${escapeHtml(t.title)}</li>`).join("")}</ul>` : ""}
      ${stats.page ? `<button type="button" class="btn ghost small" data-stats-page="${stats.page-1}">Предыдущая страница</button>` : ""}
      ${stats.more ? `<button type="button" class="btn ghost small" data-stats-page="${(stats.page ?? 0)+1}">Следующая страница</button>` : ""}
    </section>
    <section class="panel"><h2>Последние проверки в продлёнке</h2>
      ${homework.length ? `<ul>${homework.map((check) => `<li>${escapeHtml(date(check.at))} · ${escapeHtml(check.task || "Задание")}
        · ${marks[check.verdict]}${check.done ? " · завершено" : ""}</li>`).join("")}</ul>` : "<p>Проверок пока нет.</p>"}</section>
  </div>`;
}

const invalid = '<p role="alert">Сервер прислал неверные данные кабинета. Повторите вход.</p>';
const label = (value: unknown) => typeof value === "string" && value.length <= 2000;
const count = (value: number) => Number.isSafeInteger(value) && value >= 0;
const person = (item: StudentCabinet["student"]) => !!item && label(item.id) && label(item.name) &&
  label(item.grade) && label(item.profileId);
export function validParent(data: ParentCabinet) {
  return !!data?.access && typeof data.access.allowed === "boolean" &&
    [data.verified,data.contactRequired,data.payments,data.testPayments].every(flag=>flag === undefined || typeof flag === "boolean") &&
    (data.access.discountPercent === undefined || count(data.access.discountPercent) && data.access.discountPercent <= 100) &&
    Array.isArray(data.students) && data.students.length <= 40 && data.students.every(person) &&
    (data.plans === undefined || (Array.isArray(data.plans) && data.plans.length <= 20 &&
      data.plans.every(plan => plan && label(plan.title) && label(plan.id) && count(plan.rubles) && count(plan.periodMonths)))) &&
    (data.orders === undefined || (Array.isArray(data.orders) && data.orders.length <= 20 &&
      data.orders.every(item => item && count(item.amount) && label(item.id) && label(item.plan) && ["new","pending","waiting_for_capture","succeeded","refunded","canceled"].includes(item.state)))) &&
    (data.confirmation === undefined || typeof data.confirmation === "string" && /^https:\/\/(?:[a-z0-9-]+\.)*yookassa\.ru\//.test(data.confirmation));
}
export function validStudent(data: StudentCabinet) {
  if (!person(data?.student) || !data.stats) return false;
  const {totals,days,topics,modules,homework,place} = data.stats;
  const metric = (x: typeof totals) => !!x && [x.correct,x.incorrect,x.activeMs,x.homeworkChecks,x.homeworkCorrect,x.homeworkIncorrect].every(count);
  return (data.stats.page === undefined || count(data.stats.page) && data.stats.page <= 10000) &&
    (data.stats.more === undefined || typeof data.stats.more === "boolean") &&
    metric(totals) && Array.isArray(days) && days.length <= 90 && days.every(day => metric(day) && label(day.day)) &&
    Array.isArray(topics) && topics.length <= 100 && topics.every(t => !!t && label(t.id) && label(t.title) && label(t.moduleId)) &&
    Array.isArray(modules) && modules.length <= 100 && modules.every(m => !!m && label(m.id) && label(m.title) && count(m.completed) && count(m.total) && m.completed <= m.total && (m.verified === undefined || m.verified === 0 || m.verified === 1)) &&
    Array.isArray(homework) && homework.length <= 30 && homework.every(h => !!h && count(h.at) && label(h.task) && ["correct","incorrect","ungraded"].includes(h.verdict)) &&
    (place === null || !!place && label(place.moduleId) && label(place.topicId) && label(place.title) && count(place.step) &&
      label(place.phase) && label(place.note) && ["starter","confident","advanced"].includes(place.level));
}
