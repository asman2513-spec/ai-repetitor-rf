import { CLOUD, PRIVATE, personal, selectable, initializeMode, chooseMode } from "./mode.ts";
import { VoiceTurns } from "./voice-turns.ts";
import { studentFetch } from "./account-client.ts";
import { local as localStorage, tab as sessionStorage } from "./storage.ts";
import { cropPhoto } from "./photo.ts";
import { stripStress } from "../../server/speech-preprocess.mjs";
import { adultInstruction, lessonMode, thinkingPause } from "../../server/dialogue.mjs";
import "../fonts.css";
import { themeSwitch } from "./theme.ts";
import { showTour, tourNeeded } from "./tour.ts";
import "../styles.css";
import type { TutorReply, TutorTurn } from "../ai/types.ts";
import { DEMO_PIN, LEVELS, PROFILES, profileById, type LevelId } from "../content/catalog.ts";
import { demoTurn } from "../lesson/demo-step.ts";
import { lessonRoute, normalizeServerUrl, resolveServerUrl } from "../lesson/link.ts";
import { LOCAL_LINES, attention, acceptsLessonText, continuationChoice, clarifyTask, lessonReminder, classifyLessonInput, classifyUtterance } from "../lesson/policy.ts";
import {
  BREAK_MS,
  LESSON_MS,
  blankQuota,
  formatClock,
  readQuota,
  type QuotaRecord,
} from "../lesson/quota.ts";
import { createCatalog, type Manifest } from "../modules/catalog.ts";
import { selectPane } from "./lesson-pane.ts";
import { excerpts, practiceCard } from "../modules/practice.ts";
import { followingTopic, listTopics, searchTopics } from "../modules/search.ts";
import { catalogGradeLabel, catalogGrades, initialCatalogGrade, programPage, type ProgramRow } from "../modules/program.ts";
import { isEduModule, outlineOnly, topicBoard, type EduModule, type EduTopic, type TopicHit } from "../modules/schema.ts";
import { escapeHtml, renderBoard } from "./board.ts";
import { browserHwid, fetchHealth, streamLesson, LessonError, type Health, type LessonContext } from "./server-client.ts";
import { changeParentPin, checkParentPin, enterBrowserKiosk, loadShell, onKioskCloseRequested, saveServerUrl, setKiosk, setParentPin, type ShellInfo } from "./shell.ts";
import { clearParentSession, hasEdits, legacyAuthorization, legacyImportState, openParentSession, pushStudent, readStudents, removeStudent, syncStudents, type StudentProfile } from "./students.ts";
import {
  AccountRequestError, accountRequest, accountRole, clearAccount, closeAccountPage, restoreAccount, passwordReset, enterAccount, startStudent,
  stopStudy, studentAuthorization, type AccountAccess, type ParentCabinet, type StudentCabinet,
} from "./account-client.ts";
import { trialCountdown, countdown, tariffs, accountForm, parentCabinet, studentCabinet, validStudent, type RecoveryStage, type ImportPlan } from "./cabinet.ts";
import { clientMayReload, watchClientVersion } from "./client-version.ts";
import { createVoiceEngine, type SpeechHandlers } from "./speech.ts";

const LISTEN_MODE_KEY = "airf-listen-mode-v2";
const AUTH_KEY = "airf-desk-open";
const MUTE_KEY = "airf-muted";
const QUOTA_KEY = "airf-quota-v1";
import { libraryKey, library, install, hasLegacy, claimMaterials, brokenMaterials } from "./library.ts";
const PLACE_KEY = "airf-place-v1";
const TEMPO_KEY = "airf-tempo";

const root = document.querySelector<HTMLElement>("#app");
const voice = createVoiceEngine(message => {
  if (screen.name === "desk" && activeDesk(screen.desk)) void showRestriction(message);
}, provider => {
  if (screen.name !== "desk") return;
  screen.desk.speechNote = provider==="local"
    ? "Суточный лимит SpeechKit исчерпан. Включён локальный голос."
    : "Локальный голос недоступен. До конца сеанса озвучивает SpeechKit.";
  paint();
});
const tempo = new URLSearchParams(location.search).get("tempo") === "demo" || sessionStorage.getItem(TEMPO_KEY) === "demo" ? 60 : 1;
if (tempo > 1) sessionStorage.setItem(TEMPO_KEY, "demo");

interface Place {
  profileId: string;
  level: LevelId;
  moduleId: string;
  topicId: string;
  step: number;
  activeMs: number;
  breakLeftMs: number;
  paused: "" | "user" | "link" | "break" | "hidden";
}

interface Desk {
  voiceTurns: VoiceTurns;
  pauseLine?: string;
  version?: number;
  exerciseId?: string;
  retry?: { id: string; text: string; history: TutorTurn[]; step: number; exerciseId?: string; version?: number };
  lessonId: string;
  profileId: string;
  level: LevelId;
  module: EduModule;
  topic: EduTopic;
  step: number;
  reply: TutorReply | null;
  draft: string;
  interim: string;
  tutorPartial: string;
  previousTopic: string;
  lessonPane: "board" | "log";
  transcriptClosed: boolean;
  capturing: boolean;
  transcribing: boolean;
  listening: boolean;
  micEnabled: boolean;
  autoMicBlocked: boolean;
  speaking: boolean;
  speechNote: string;
  paused: Place["paused"];
  activeMs: number;
  breakLeftMs: number;
  attentionAt: number;
  remindedAt: number;
  quietUntil: number;
  pending: boolean;
  history: TutorTurn[];
  demoNote: string;
  needText: boolean;
  linkDown: boolean;
  offerDemo: string;
  accessError: string;
  phase: string;
}

type Screen =
  | { name: "pin"; digits: string; error: string }
  | { name: "setup"; digits: string; confirm: string; error: string; stage: "enter" | "repeat" }
  | { name: "welcome" }
  | { name: "profile" }
  | { name: "homework" }
  | { name: "reports" }
  | { name: "cabinet"; role: "parent" | "student" }
  | { name: "level"; profileId: string }
  | { name: "library"; profileId: string; level: LevelId; notice: string }
  | { name: "topic"; profileId: string; level: LevelId; module: EduModule; query: string; notice: string; heading?: EduTopic }
  | { name: "desk"; desk: Desk };

let screen: Screen = sessionStorage.getItem(AUTH_KEY) === "1" ? { name: "profile" } : { name: "pin", digits: "", error: "" };
let shell: ShellInfo = {
  tauri: false,
  pinSet: true,
  kiosk: false,
  serverUrl: "",
  serverChosen: false,
  hwid: "",
};
let explicitDemo = false;
let linkGate: TopicHit | null = null;
let students: StudentProfile[] = [];
let studentId = "";
let catalogGrade = "5";
let catalogPage = 0;
let programRequest: { from: Screen; base: string; controller: AbortController } | undefined;
let importController: AbortController | undefined;
let catalogNotice = "";
let programRows: ProgramRow[] = [];
let naming = false;
let pinAsk: "" | "create" | "delete" | "reports" | "sync" | "materials" = "";
let parentAbort: AbortController | null = null;
let enrollmentRequired = false;
let serverSettings = false;
let serverDraft = "";
let serverError = "";
let savingServer = false;
let exitError = "";
let exitBusy = false;
let pinSettings = false;
let pinSettingsError = "";
let pinError = "";
let deleteId = "";
let photoGeneration = 0;
let homeworkTask = "";
let homeworkNote = "";
let health: Health | null = null;
let parentView: ParentCabinet | null = null;
const pendingOrders = new Map<string,string>();
let importPlan: ImportPlan | null = null;
let studentView: StudentCabinet | null = null;
let selectedStats: StudentCabinet | null = null;
let accountRegister = false;
let recovery: RecoveryStage = "";
let accountLogin = "";
let accountBusy = false;
let cabinetMessage = "";
let pendingPlan = "";
function showInterest(plan: string, fromStudent = false) {
  const form = root?.querySelector<HTMLFormElement>('[data-action="account-interest"]');
  if (!form) return;
  pendingPlan = "";
  form.hidden = false;
  form.querySelector("select")!.value = plan;
  form.querySelector("input")!.focus();
  form.scrollIntoView({block:"center"});
  if (!fromStudent) void accountRequest(serverBase(),"parent","account/demand-event",{event:"interest_clicks"}).catch(()=>{});
}
let onlineStudent: StudentProfile | null = null;
let accessGate = "";
let activity: { base: string; id: string; nextAt: number } | undefined;
let homeworkAttention = -Infinity;
let homeworkDraft = "";
let homeworkAttempt: { id: string; task: string; answer: string; pending: boolean } | undefined;
let hwid = browserHwid();
let lessonAbort: AbortController | null = null;
let holding = false;
voice.setActive(() => activeDesk());
voice.setAuthorization(studentAuthorization);
voice.setSpeaking(() => screen.name === "desk" && screen.desk.speaking);
voice.setRoute(serverBase(), false, () => hwid);
{
  const saved = localStorage.getItem(LISTEN_MODE_KEY);
  voice.setMode(saved === "hold" ? "hold" : "free");
}
let manifest: Manifest | null = null;
let exitAsk = false;

let exitTarget: "home" | "pin" | "parent" | "student" = "pin";

function saveQuota(record: QuotaRecord): void {
  const view = readQuota(JSON.stringify(record), Date.now());
  localStorage.setItem(QUOTA_KEY, JSON.stringify(view.record));
}

function libraryScope() {
  const owner = onlineStudent?.id ?? (hwid + "/" + (studentId || "guest"));
  return libraryKey(serverBase() || location.origin, owner, !!onlineStudent);
}

function modules(): EduModule[] {
  return library(libraryScope());
}

function addressOf(profileId: string): "ты" | "вы" {
  return profileById(profileId)?.address ?? "вы";
}

function serverBase(): string {
  if (selectable) return personal ? PRIVATE : CLOUD;
  return resolveServerUrl({
    tauri: shell.tauri,
    saved: shell.serverUrl,
    chosen: shell.serverChosen, servers: shell.servers,
  });
}

function modelLine(desk: Desk): string {
  if (personal) return "Свои ключи · " + ({text:"Только текст",browser:"Речь браузера",local:"Whisper и Piper",yandex:"SpeechKit"})[personal.speech];
  const billing = health?.billingEnabled ? "" : "Версия 0.5.0: оплата выключена.";
  if (explicitDemo) return "Демо. Голосовые службы выключены.";
  const voiceNote = health?.speechReady ? "Серверная речь. В режиме «Без рук» микрофон включается при начале урока." : "Речь недоступна. Используйте текст.";
  return [desk.demoNote, health?.message ?? "", voiceNote, billing].filter(Boolean).join(" ");
}

function connectionBox(mode: "down" | "offer" | "account", detail = ""): string {
  if (mode === "account") return `<div class="overlay" role="dialog"><div class="paper pay">
    <h2>Доступ к уроку</h2><p>${escapeHtml(detail)}</p>
    ${countdown(studentView?.access)}${tariffs(studentView?.plans,studentView?.demand)}
    <button class="btn" type="button" data-action="account-parent">Кабинет родителя</button>
    <button class="btn ghost" type="button" data-action="demo-lesson">Демо-урок</button>
  </div></div>`;
  const title = mode === "down" ? "Нет связи с сервером урока" : "Модель на сервере не отвечает";
  const text =
    detail ||
    (mode === "down"
      ? "Демо само не включается. Повторите запрос или укажите адрес."
      : "Демо включится только по кнопке. Ответы в нём не проверяются.");
  return `<div class="overlay" role="dialog"><div class="paper pay">
    <h2>${title}</h2>
    <p>${escapeHtml(text)}</p>
    <button class="btn ghost" type="button" data-action="server-settings">${selectable ? "Настройки режима" : "Настройки сервера для родителя"}</button>
    <button class="btn" type="button" data-action="retry-link">Повторить</button>
    <button class="btn ghost" type="button" data-action="demo-lesson">Демо-урок</button>
  </div></div>`;
}

function savePlace(): void {
  if (screen.name !== "desk" || accountRole(serverBase()) === "student" || onlineStudent) return;
  const desk = screen.desk;
  const place: Place = {
    profileId: desk.profileId,
    level: desk.level,
    moduleId: desk.module.id,
    topicId: desk.topic.id,
    step: desk.step,
    activeMs: desk.activeMs,
    breakLeftMs: desk.breakLeftMs,
    paused: desk.paused,
  };
  sessionStorage.setItem(PLACE_KEY + libraryScope(), JSON.stringify(place));
}

function renderWelcome(): string {
  const installer = import.meta.env.VITE_WINDOWS_INSTALLER_URL ?? "";
  const digest = import.meta.env.VITE_WINDOWS_INSTALLER_SHA256 ?? "";
  const published = /^\/downloads\/ai-repetitor-rf-0\.5\.0-x64-setup\.exe$/.test(installer) && /^[a-f0-9]{64}$/i.test(digest);
  return `<section class="screen"><article class="pin-card">${themeSwitch()}${modeButton()}<p class="eyebrow">AI Репетитор.РФ</p>
    <h1>Добро пожаловать за парту!</h1><p>Войдите всей семьёй. У каждого ученика будут свои темы и история занятий.</p>
    <p><button class="btn" data-entry="login">Войти</button> <button class="btn ghost" data-entry="register">Зарегистрироваться</button></p>
    ${published ? `<a class="btn ghost download-win" href="${escapeHtml(installer)}" download>Скачать приложение для Windows</a>
      <p>SHA-256 <code>${escapeHtml(digest)}</code></p>` : ""}
    </article></section>`;
}

function modeButton() {
  return selectable && !shell.kiosk ? '<button class="btn ghost small" type="button" data-action="mode">Настройки режима</button>' : "";
}

function topbar(title: string): string {
  const signedIn = screen.name !== "cabinet" || Boolean(accountRole(serverBase()));
  const heading = screen.name === "cabinet" && !signedIn ? "Вход в семью" : title;
  return `<header class="topbar">
    <a class="word" href="${import.meta.env.BASE_URL}" data-leave="home">AI Репетитор.РФ</a>
    <strong>${escapeHtml(heading)}</strong>

    <div class="topbar-actions">${themeSwitch()}${modeButton()}
      ${screen.name === "desk" && lessonMode(activeStudent() ?? screen.desk) !== "play" ? `<button class="btn ghost small" type="button" data-action="transcript" aria-expanded="${!screen.desk.transcriptClosed}">Стенограмма</button>` : ""}
      ${screen.name === "desk" && !shell.kiosk ? '<button class="btn ghost small" type="button" data-action="kiosk">На весь экран</button>' : ""}
      ${screen.name !== "cabinet" && onlineStudent ? '<button class="btn ghost small" type="button" data-action="account-student">Кабинет ученика</button>' : ""}
      ${personal ? "" : '<button class="btn ghost small" type="button" data-action="tour">Как пользоваться</button>'}
      ${signedIn ? '<button class="btn ghost small" type="button" data-action="logout">Выйти</button>' : ""}
    </div>
  </header>`;
}

function renderPin(): string {
  if (screen.name !== "pin") return "";
  const digits = screen.digits;
  return `<section class="screen"><div class="pin-card">
    <p class="back-row"><button class="btn back" type="button" data-action="pin-back">← Назад</button></p>
    <p class="eyebrow">Семейная парта</p>
    <h1>Вход по ПИН</h1>
    <p class="hint-line">${shell.tauri ? "Введите ПИН, заданный при первом запуске." : "Введите четыре цифры для входа в парту."}</p>
    <div class="dots">${[0, 1, 2, 3].map((index) => `<i class="${index < digits.length ? "on" : ""}"></i>`).join("")}</div>
    <p class="error" role="alert">${escapeHtml(screen.error)}</p>
    <div class="keys">
      ${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `<button type="button" data-digit="${n}">${n}</button>`).join("")}
      <button type="button" data-action="pin-clear">Сброс</button>
      <button type="button" data-digit="0">0</button>
      <button type="button" data-action="pin-ok">Войти</button>
    </div>
    ${shell.tauri ? "" : `<p class="hint-line">Демо-ПИН для входа в парту: ${DEMO_PIN}</p>`}
  </div></section>`;
}

function leavePinScreen(): void {
  leave(true);
}

function activeStudent(): StudentProfile | undefined {
  return onlineStudent ?? students.find((item) => item.id === studentId);
}

function rememberStudent(desk: Desk, say: string, done: boolean): void {
  const student = activeStudent();
  if (!student || onlineStudent) return;
  const same = (item: StudentProfile["history"][number]) => item.moduleId === desk.module.id &&
    item.revision === desk.module.revision && item.level === desk.level && item.topicId === desk.topic.id;
  const entry = {
    moduleId: desk.module.id, revision: desk.module.revision, level: desk.level,
    topicId: desk.topic.id,
    title: desk.topic.title,
    status: (done ? "done" : "current") as "done" | "current",
    note: say.slice(0, 180),
    at: Date.now(),
  };
  student.place = { revision: desk.module.revision, level: desk.level, moduleId: desk.module.id, topicId: desk.topic.id, step: desk.step, phase: done ? "completed" : desk.phase };
  student.history = [entry, ...student.history.filter((item) => !same(item))].slice(0, 30);
  if (!student.modules.includes(desk.module.id)) student.modules.unshift(desk.module.id);
  students = [student, ...students.filter((item) => item.id !== student.id)];
  pushStudent(serverBase(), hwid, student);
}

function parentPinFields(): string {
  const setup = !shell.tauri && !shell.pinSet;
  return `<label>${setup ? "Задайте родительский ПИН" : "Родительский ПИН"}<input name="pin" type="password" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" required /></label>
    ${setup ? '<label>Повторите ПИН<input name="confirm-pin" type="password" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" required /></label>' : ""}`;
}

function closeParentGate(): void {
  parentAbort?.abort();
  parentAbort = null;
  pinAsk = "";
  pinError = "";
  enrollmentRequired = false;
}

function pinGate(): string {
  if (!pinAsk) return "";
  const titles = {
    create: "Записать ученика",
    delete: "Удалить профиль",
    reports: "Отчёты родителю",
    sync: "Подключить профили с сервера",
    materials: "Перенести материалы из общей библиотеки",
  };
  return `<div class="overlay" role="dialog"><form class="paper pay" data-action="parent-pin">
    <h2>${titles[pinAsk]}</h2>
    ${pinAsk === "create" ? "<p>Сначала родительский ПИН. Имя и возраст спросят на следующем шаге.</p>" : ""}
    <p class="error" role="alert">${escapeHtml(pinError)}</p>
    ${parentPinFields()}
    ${pinAsk === "sync" ? '<label>Отдельный ПИН старого сервера<input name="legacy-pin" type="password" pattern="[0-9]{4}" required /></label>' : ""}
    ${enrollmentRequired ? `<p>Идентификатор для оператора <code>${escapeHtml(hwid)}</code></p><label>Одноразовый код оператора<input name="enrollment" type="password" autocomplete="off" required /></label>` : ""}
    <button class="btn" type="submit">Дальше</button><button class="btn back" type="button" data-action="pin-cancel">← Назад</button>
  </form></div>`;
}

function requiresServerChoice() {
  return !selectable && !shell.serverChosen && (shell.tauri || !!shell.serverUrl);
}

function serverGate(): string {
  if (!serverSettings) return "";
  return `<div class="overlay" role="dialog"><form class="paper pay" data-action="server">
    <h2>Адрес сервера урока</h2><p class="error" role="alert">${escapeHtml(serverError)}</p>
    <p>Родителю нужно выбрать получателя данных перед подключением.</p>
    <label>Сервер<select name="server" ${shell.tauri ? "required" : ""}>
      <option value="">${shell.tauri ? "Выберите адрес" : escapeHtml(location.origin)}</option>
      ${(shell.servers ?? []).map(origin => `<option value="${escapeHtml(origin)}" ${origin === serverDraft ? "selected" : ""}>${escapeHtml(origin)}</option>`).join("")}</select></label>
    ${parentPinFields()}
    <button class="btn" type="submit" ${savingServer ? "disabled" : ""}>Сохранить</button>
    ${requiresServerChoice() ? "" : `<button class="btn back" type="button" data-action="server-cancel" ${savingServer ? "disabled" : ""}>← Назад</button>`}
  </form></div>`;
}

function renderProfile(): string {
  if (personal) return `<section class="screen">${topbar("Свои ключи")}
    <h1>Кто занимается?</h1><div class="stack">${PROFILES.map(profile =>
      `<button class="choice" type="button" data-profile="${profile.id}"><b>${escapeHtml(profile.title)}</b><small>${escapeHtml(profile.ages)}</small></button>`).join("")}</div></section>`;
  const cards = (onlineStudent ? [] : students)
    .map((student) => {
      const place = student.history.find((item) => item.status === "current");
      return `<div class="panel"><button class="choice" type="button" data-student="${escapeHtml(student.id)}"><b>${escapeHtml(student.name)}</b><small>${escapeHtml(student.grade ? `Класс ${student.grade}` : profileById(student.profileId)?.title || "Ученик")}${place ? ` · остановились: ${escapeHtml(place.title)}` : ""}</small></button><button class="btn ghost small" type="button" data-delete="${escapeHtml(student.id)}">Удалить</button></div>`;
    })
    .join("");
  const roster = onlineStudent ? `<div class="panel"><b>${escapeHtml(onlineStudent.name)}</b>
      <button class="btn small" type="button" data-action="continue-student">К занятиям</button></div>` : `
    <h2>Ученики на устройстве</h2>
    <div class="stack">${cards || `<p class="panel">Пока никого нет. Новый ученик записывается по ПИН родителя.</p>`}</div>
    <p><button class="btn small" type="button" data-action="new-student">Новый ученик</button> <button class="btn ghost small" type="button" data-action="open-reports">Отчёты родителю</button></p>
    ${naming ? `<form class="panel account-form" data-action="student-name"><label>Имя ученика<input id="student-name" name="name" maxlength="40" required placeholder="Как обращаться" /></label><button class="btn small" type="submit">Дальше к возрасту</button></form><p class="hint-line">После имени выберите возраст ниже.</p>` : ""}
    <div class="stack">${PROFILES.map((profile) => `<button class="choice" type="button" data-profile="${profile.id}"><b>${escapeHtml(profile.title)}</b><small>${escapeHtml(profile.ages)} · ${escapeHtml(profile.blurb)}</small></button>`).join("")}</div>
    <button class="btn ghost small" type="button" data-action="sync-profiles">Подключить старые профили</button>`;
  return `<section class="screen">${topbar("Кто занимается")}
    <p class="back-row"><button class="btn back" type="button" data-action="pin-back">← Назад</button></p>
    <p><button class="btn small" type="button" data-action="account-parent">Кабинет родителя</button>
      <button class="btn ghost small" type="button" data-action="open-pin-settings">Изменить родительский ПИН</button></p>
    ${roster}
    ${!onlineStudent && hasEdits(serverBase(), hwid) ? "<p role=status>Изменения профиля сохранены только здесь. Синхронизация не завершена.</p>" : ""}
    ${modules().length ? `<h2>Уже на устройстве</h2><div class="stack">${modules().slice(0, 8).map((item) => `<button class="choice" type="button" data-open="${escapeHtml(item.id)}"><b>${escapeHtml(item.title)}</b><small>${escapeHtml(item.subject)} · ${escapeHtml(item.level)}</small></button>`).join("")}</div>` : ""}
    ${personal ? "" : programBlock()}
    ${selectable ? "" : '<button class="btn ghost small" type="button" data-action="server-settings">Настройки сервера для родителя</button>'}
    ${serverGate() || pinGate()}
  </section>`;
}

function renderSetup(): string {
  if (screen.name !== "setup") return "";
  const title = screen.stage === "enter" ? "Задайте родительский ПИН" : "Повторите ПИН";
  const digits = screen.digits;
  const error = screen.error;
  return `<section class="screen"><div class="pin-card">
    <p class="back-row"><button class="btn back" type="button" data-action="pin-back">← Назад</button></p>
    <p class="eyebrow">Первый запуск</p>
    <h1>${title}</h1>
    <p class="hint-line">Четыре цифры. Сам ПИН на диск не записывается, сохраняется только проверка. Esc возвращает на главную.</p>
    <div class="dots">${[0, 1, 2, 3].map((index) => `<i class="${index < digits.length ? "on" : ""}"></i>`).join("")}</div>
    <p class="error" role="alert">${escapeHtml(error)}</p>
    <div class="keys">
      ${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `<button type="button" data-digit="${n}">${n}</button>`).join("")}
      <button type="button" data-action="pin-clear">Сброс</button>
      <button type="button" data-digit="0">0</button>
      <button type="button" data-action="pin-ok">Дальше</button>
    </div>
  </div></section>`;
}

function renderLevel(): string {
  if (screen.name !== "level") return "";
  return `<section class="screen">${topbar(profileById(screen.profileId)?.title ?? "Уровень")}
    <p class="back-row"><button class="btn back" type="button" data-go="profile">← Назад</button></p>
    <div class="stack">${LEVELS.map((level) => `<button class="choice" type="button" data-level="${level.id}"><b>${escapeHtml(level.title)}</b><small>${escapeHtml(level.blurb)}</small></button>`).join("")}</div>
  </section>`;
}

function programBlock(): string {
  if (catalog.state === "loading") return '<p role="status">Загружаю каталог…</p>';
  if (catalog.state === "error") return '<p>Каталог недоступен. Сохранённые модули и импорт работают без сети.</p><button class="btn" data-action="catalog-retry">Повторить загрузку</button>';
  if (!programRows.length) return '<p role="status">В каталоге пока нет программ. Выберите сохранённый модуль или добавьте свой файл.</p>';
  const grades = catalogGrades(programRows);
  const grade = grades.includes(catalogGrade) ? catalogGrade : (grades[0] ?? catalogGrade);
  const { rows, pages, index } = programPage(programRows, grade, catalogPage);
  return `<section class="program-catalog">
    <h2>Программа</h2>
    <label class="hint-line">Класс или возраст
      <select id="grade">${grades.map((item) => `<option value="${escapeHtml(item)}" ${item === grade ? "selected" : ""}>${escapeHtml(catalogGradeLabel(item))}</option>`).join("")}</select>
    </label>
    <p class="hint-line">Какую тему проходим? «Скачать» берёт программу с официального сайта и сохраняет темы здесь. Учебник издательства только «Открыть».</p>
    <p class="error">${escapeHtml(catalogNotice)}</p>
    <div class="stack">${rows.map((row) => `<article class="panel"><b>${escapeHtml(row.subject)}</b><p>${escapeHtml(row.level)} · ${escapeHtml(row.kind)}</p>${row.access === "download" ? `<button class="btn" type="button" data-program="${escapeHtml(row.id)}" ${programRequest ? "disabled" : ""}>Скачать</button>` : row.access === "open" ? `<a class="btn" href="${escapeHtml(row.url)}" target="_blank" rel="noreferrer">Открыть</a>` : ""}</article>`).join("") || `<p class="panel">Для выбранной группы в каталоге нет материалов.</p>`}</div>
    ${pages > 1 ? `<nav class="cabinet-actions" aria-label="Страницы каталога">
      <button class="btn small" type="button" data-catalog-page="${index - 1}" ${index === 0 ? "disabled" : ""}>Предыдущая</button>
      <span role="status">Страница ${index + 1} из ${pages}</span>
      <button class="btn small" type="button" data-catalog-page="${index + 1}" ${index + 1 === pages ? "disabled" : ""}>Следующая</button>
    </nav>` : ""}
  </section>`;
}

function renderLibrary(): string {
  if (screen.name !== "library") return "";
  const installed = modules();
  return `<section class="screen">${topbar("Модули")}
    <p class="back-row"><button class="btn back" type="button" data-go="profile">← Назад</button></p>
    ${tempo > 1 ? `<p class="tag warn">Ускоренный ход прототипа: минуты идут быстрее, чтобы проверить лимиты.</p>` : ""}
    <p class="error">${escapeHtml(screen.notice)}</p>
    ${personal ? "" : programBlock()}
    ${pinGate()}
    ${hasLegacy() && shell.pinSet && activeStudent() ? '<button class="btn ghost" type="button" data-action="claim-materials">Родителю · разобрать старую библиотеку</button>' : ""}
    ${brokenMaterials(libraryScope()).length ? '<button class="btn ghost" type="button" data-action="clear-broken">Удалить повреждённые записи библиотеки</button>' : ""}
    <h2>Подключено</h2><p>Файлы хранятся 90 дней на этом устройстве для выбранного профиля и сервера.</p>
    <div class="stack">${installed.length ? installed.map((item) => `<button class="choice" type="button" data-open="${escapeHtml(item.id)}"><b>${escapeHtml(item.title)}</b><small>${item.demo ? "Демо" : "Свой файл"} · ${escapeHtml(item.level)} · ${escapeHtml(item.subject)}</small></button><button type="button" class="btn ghost small" data-remove-module="${escapeHtml(item.id)}">Удалить с устройства</button>`).join("") : `<p class="panel">Пока пусто. Скачайте демо-модуль или добавьте свою методичку.</p>`}</div>
    <h2>${personal ? "Встроенные модули для урока" : "Демо для проверки"}</h2>
    <div class="stack">${(manifest?.demos ?? []).map((demo) => `<article class="panel"><b>${escapeHtml(demo.title)}</b><p>${escapeHtml(demo.note)}</p><button class="btn small" type="button" data-download="${escapeHtml(demo.file)}">Скачать и подключить</button></article>`).join("")}</div>
    <h2>Своя методичка</h2>
    <form class="panel import-row" data-action="import">
      <p>Файл txt, md, pdf, docx или JSON модуля до 12 МБ. Удалите личные данные до подключения. В онлайн-уроке текст карточки передаётся модели.</p>
      <label>Первая страница PDF или номер части по 12 000 знаков<input name="start" type="number" min="1" max="10000" value="1"></label>
      <label class="btn small">Выбрать файл<input class="visually-hidden" type="file" name="module" accept=".json,.txt,.md,.pdf,.docx,application/json,text/plain,application/pdf" /></label>
      <button class="btn" type="submit">Подключить</button>
    </form>
    ${personal ? "" : '<p><button class="btn" type="button" data-action="homework">Продлёнка</button></p>'}
    ${personal ? "" : "<h2>Каталог источников</h2>"}
    ${(personal ? [] : manifest?.sources ?? []).map((source) => `<article class="panel"><b>${escapeHtml(source.title)}</b><p>${escapeHtml(source.note)}</p><p>${source.links.map((link) => `<a href="${escapeHtml(link.url)}" target="_blank" rel="noreferrer">${escapeHtml(link.title)}</a>`).join(" · ")}</p></article>`).join("")}
    <button class="btn ghost small" type="button" data-go="level">Назад</button>
  </section>`;
}

function sourceForm(heading: EduTopic) {
  const choices = excerpts(modules()).filter(({topic})=>topic.facts.every(f=>f.length<=240));
  if (!choices.length) return `<div class="panel"><h2>Методичка по теме «${escapeHtml(heading.title)}»</h2>
    <p>Чтобы урок опирался на ваш материал, добавьте в библиотеке свой файл с текстом темы и вернитесь к оглавлению. Без файла урок по этой теме идёт по программе, без прикреплённого учебника.</p>
    <button class="btn small" type="button" data-go="library">Открыть библиотеку</button></div>`;
  return `<form class="panel account-form" data-action="practice">
    <h2>Карточка по теме «${escapeHtml(heading.title)}»</h2>
    <p>Выберите фрагмент, который разрешено использовать. На уроке модель получит цель, вопрос, критерий и выбранные факты. Проверьте, что в них нет личных данных. Эта практика не даёт зачёт.</p>
    <label>Материал<select name="excerpt" required><option value="">Выберите фрагмент</option>
      ${choices.map(({source,topic})=>`<option value="${escapeHtml(JSON.stringify([source.id,topic.id]))}">${escapeHtml(source.title)} · ${escapeHtml(topic.title)}</option>`).join("")}</select></label>
    <p data-preview aria-live="polite"></p>
    <label>Страница или раздел<input name="location" required maxlength="180"></label>
    <label>Цель занятия<input name="goal" required maxlength="180"></label>
    <label>Вопрос ученику<input name="question" required maxlength="180"></label>
    <label>Что должно быть в ответе<input name="criterion" required maxlength="180"></label>
    <p role="alert"></p>
    <button class="btn" type="submit">Сохранить отдельную карточку</button>
  </form>`;
}

function selectedExcerpt(form: HTMLFormElement) {
  const choice = new FormData(form).get("excerpt");
  return excerpts(modules()).find(({source,topic})=>JSON.stringify([source.id,topic.id]) === choice);
}

root?.addEventListener("change", event => {
  const field = event.target;
  if (!(field instanceof HTMLSelectElement) || field.name !== "excerpt" || !field.form) return;
  const preview = field.form.querySelector("[data-preview]");
  const choice = selectedExcerpt(field.form);
  if (preview) preview.textContent = choice ? choice.topic.facts.slice(0,6).join(" ") : "";
});

function linkedNote(note: string): string {
  return escapeHtml(note).replace(/https:\/\/[^\s<>"']+?(?=[.,;)]?(?:\s|$))/g,
    url => `<a href="${url}" target="_blank" rel="noreferrer">${url}</a>`);
}

function renderTopic(): string {
  if (screen.name !== "topic") return "";
  const hits = searchTopics(screen.module, screen.query);
  const shown = screen.query.trim() ? hits : listTopics(screen.module).slice(0, 12);
  return `<section class="screen">${topbar(screen.module.title)}
    <p class="back-row"><button class="btn back" type="button" data-go="library">← Назад к программе</button></p>
    ${screen.module.sourceNote ? `<p class="hint-line">${linkedNote(screen.module.sourceNote)}</p>` : ""}
    <p class="hint-line">Какую тему проходим? Выберите из списка или скажите название.</p>
    <form class="composer" data-action="find">
      <input name="query" value="${escapeHtml(screen.query)}" placeholder="Например: фотосинтез или уравнение" />
      <button class="btn" type="submit">Найти</button>
    </form>
    <p class="error">${escapeHtml(screen.notice)}</p>
    ${screen.heading ? sourceForm(screen.heading) : ""}
    <div class="stack">${shown.map((hit) => `<button class="choice" type="button" data-topic="${escapeHtml(hit.topic.id)}"><b>${escapeHtml(hit.topic.title)}</b><small>${escapeHtml(hit.chapterTitle)} · ${escapeHtml(hit.paragraphTitle)}</small></button>`).join("") || `<p class="panel">В модуле нет такой формулировки. Выберите тему из списка или скажите иначе.</p>`}</div>
    <button class="btn ghost small" type="button" data-go="library">К модулям</button>
    ${serverGate() || (accessGate ? connectionBox("account", accessGate) : linkGate ? connectionBox("down") : "")}
  </section>`;
}

function deskLevel(desk: Desk): string {
  const grade = desk.module.level || activeStudent()?.grade || "";
  const courseLevel = /^(?:[1-9]|1[01]|[1-6]-[2-7]|infant|all)$/.test(grade) ? catalogGradeLabel(grade) : grade;
  return courseLevel || profileById(desk.profileId)?.title || "";
}

function deskContext(desk: Desk): LessonContext {
  const hit = listTopics(desk.module).find(item => item.topic.id === desk.topic.id);
  return { subject: desk.module.subject, level: deskLevel(desk), chapter: hit?.chapterTitle, section: hit?.paragraphTitle,
    module: desk.module.title };
}

function outlineNote(desk: Desk): string {
  if (!outlineOnly(desk.topic) || desk.module.demo) return "";
  return `<aside class="outline-note" role="note"><p>Занятие идёт по теме программы без прикреплённого учебника: репетитор объясняет тему по названию, разделу и возрасту, без ссылок на страницы. Ответы не засчитываются.</p>
    ${desk.module.outline ? '<button class="btn ghost small" type="button" data-action="attach-source">Подключить свою методичку по этой теме</button>' : ""}</aside>`;
}

function renderDesk(): string {
  if (screen.name !== "desk") return "";
  const desk = screen.desk;
  const { topic, reply } = desk;
  const student = activeStudent();
  const mode = lessonMode(student ?? desk);
  const context = [desk.module.subject, deskLevel(desk), topic.title].filter(Boolean);
  const blocks = reply?.board.length ? reply.board : topicBoard(topic, desk.step, topic.questions.length);
  const heading = blocks.find(block => block.type === "title")?.text || topic.title;
  const content = blocks.filter(block => block.type !== "title" && block.type !== "kicker");
  const lead = blocks.find(block => block.type === "kicker")?.text || topic.goals[0];
  if (!reply?.done && !content.some(block => block.type === "equation")) {
    const lines = topic.boardLines?.length ? [topic.boardTitle, ...topic.boardLines].filter(Boolean) : topic.facts.slice(0, 1);
    if (lines.length) content.unshift({ type: "equation", lines });
  }
  if (!personal && desk.step && !desk.module.demo && !explicitDemo && !content.some(block => block.type === "result")) {
    content.push({ type: "result", ok: true, text: `Верных ответов по теме: ${desk.step}.` });
  }
  const phases = content.find(block => block.type === "steps" &&
    block.items.map(item => item.text).join("|") === "объяснение|вопросы|задания|проверка|итог");
  const tasks = content.filter(block => block.type === "choice" || block.type === "fill");
  const notes = content.filter(block => block !== phases && block.type !== "choice" && block.type !== "fill" &&
    !(block.type === "text" && tasks.some(task => task.prompt === block.text)));
  const length = lessonLength();
  const left = desk.paused === "break" ? desk.breakLeftMs : length - (desk.activeMs % length);
  const showLog = mode !== "play" && !desk.transcriptClosed;
  const available = activeDesk(desk);
  const disabled = available && !desk.pending ? "" : "disabled";
  const composer = `<form class="composer lesson-composer" data-action="send">
    <label class="visually-hidden" for="draft">Ответ текстом</label>
    <input id="draft" name="draft" value="${escapeHtml(desk.draft)}" placeholder="Написать ответ или вопрос…" autocomplete="off" maxlength="500" />
    <button class="btn small" type="submit" ${disabled}>Отправить</button></form>`;
  return `<section class="screen desk-screen" data-mode="${mode}">${topbar("Учебный лист")}
    ${showLog ? `<nav class="lesson-tabs" aria-label="Раздел урока">
      ${(["board", "log"] as const).map(pane => `<button type="button" class="btn ghost small" data-pane="${pane}" aria-pressed="${desk.lessonPane === pane}">${pane === "board" ? "Доска" : "Разговор"}</button>`).join("")}</nav>` : ""}
    <main class="workspace" data-log="${showLog}" data-pane="${desk.lessonPane}">
      <article class="board" aria-labelledby="sheet-title">
        <div class="sheet-heading"><p class="board-kicker">${escapeHtml(stripStress(context.join(" · ")))}</p>
        <h1 id="sheet-title" class="board-title">${escapeHtml(stripStress(heading))}</h1>
        ${lead ? `<p class="sheet-lead">${escapeHtml(stripStress(lead))}</p>` : ""}
        </div>
        ${phases ? `<div class="lesson-progress">${renderBoard([phases])}</div>` : ""}
        <div class="sheet-material" tabindex="0">${outlineNote(desk)}${renderBoard(notes, mode === "play")}</div>
        <fieldset class="board-content" ${disabled}>${renderBoard(tasks, mode === "play", Boolean(reply?.done))}</fieldset>
        <div class="chips">${(reply?.chips ?? []).map(chip => `<button class="chip-btn" type="button" data-chip="${escapeHtml(chip)}" ${disabled}>${escapeHtml(chip)}</button>`).join("")}</div>
        ${showLog ? "" : composer}
      </article>
      ${showLog ? `<aside id="lesson-log" aria-labelledby="log-title"><h2 id="log-title">Стенограмма урока</h2>
        <div class="transcript" role="log" aria-live="off">${desk.history.slice(-40).map(turn => `<div class="bubble ${turn.role}"><b>${turn.role === "user" ? "Вы" : "Репетитор"}</b>${escapeHtml(stripStress(turn.text))}</div>`).join("")}
        ${desk.pending ? `<div class="bubble tutor" id="stream-turn" ${desk.tutorPartial ? "" : "hidden"}><b>Репетитор</b><span>${escapeHtml(stripStress(desk.tutorPartial))}</span></div>` : ""}
        </div>${composer}</aside>` : ""}
    </main>
    <p class="visually-hidden" aria-live="polite">${escapeHtml(reply?.say ?? "")}</p>
    <footer class="voice-dock">
      <button aria-pressed="${desk.micEnabled}" class="orb" type="button" data-action="mic" ${available && personal?.speech !== "text" ? "" : "disabled"} aria-label="${voice.mode === "hold" ? "Удерживайте и говорите" : "Включить или выключить микрофон"}"><span class="eq" aria-hidden="true"><i></i><i></i><i></i><i></i></span></button>
      <div class="voice-info"><strong class="voice-state" role="status"></strong>
        ${mode === "adult" ? '<label class="mic-meter">Микрофон <meter id="mic-level" min="0" max="1" value="0"></meter></label>' : ""}
        <p class="subtitle">${escapeHtml(stripStress(desk.interim || (!showLog ? desk.tutorPartial || reply?.say || "" : "")))}</p></div>
      <button class="btn ghost small interrupt" type="button" data-action="interrupt" hidden>Перебить</button>
      <div class="voice-tools"><span class="timer">${desk.paused === "break" ? "Перемена" : "До звонка"}: ${formatClock(left)}</span>
        <button class="btn ghost small" type="button" data-action="pause" ${available ? "" : "disabled"}>Пауза</button>
        <details class="voice-options" ${personal?.speech === "text" ? "hidden" : ""}><summary>Настройки голоса</summary><div>
          <div class="mode-switch">${(["hold", "free"] as const).map(mode => `<button type="button" data-listen-mode="${mode}" aria-pressed="${voice.mode === mode}">${mode === "hold" ? "Удерживать" : "Без рук"}</button>`).join("")}</div>
          <button class="btn small ghost" type="button" data-action="mute">${localStorage.getItem(MUTE_KEY) === "1" ? "Включить голос" : "Без озвучки"}</button>
          <button type="button" class="btn ghost small" data-action="browser-speech">Выбрать речь браузера</button>
          <p class="model-note">${escapeHtml(modelLine(desk))}</p></div></details>
        <small class="hotkeys"><kbd>Пробел</kbd> говорить / перебить · <kbd>R</kbd> повторить · <kbd>Esc</kbd> пауза</small></div>
      ${desk.speechNote ? `<p class="speech-note" role="status">${escapeHtml(desk.speechNote)}</p>` : ""}
    </footer>${overlay()}</section>`;
}

function syncVoice(desk: Desk) {
  const processing = desk.pending || desk.transcribing || queuedSpeech > 0;
  const state = desk.speaking ? "speaking" : processing ? "thinking" : desk.capturing ? "listening" : "idle";
  const orb = root?.querySelector<HTMLElement>(".orb");
  if (orb) { orb.dataset.state = state; orb.setAttribute("aria-pressed",String(desk.micEnabled || desk.capturing)); }
  const label = root?.querySelector(".voice-state");
  const status = personal?.speech === "text" ? (desk.pending ? "Думаю" : "Ответ текстом") : { speaking: "Говорю", thinking: desk.transcribing ? "Распознаю ответ" : queuedSpeech ? "Готовлю озвучку" : "Думаю", listening: "Слушаю", idle: desk.autoMicBlocked || (!desk.micEnabled && voice.mode === "free") ? "Микрофон выключен" : desk.listening ? "Включаю микрофон" : voice.mode === "hold" ? "Удерживайте сферу" : "Жду ответа" }[state];
  if (label && label.textContent !== status) label.textContent = status;
  const interrupt = root?.querySelector<HTMLButtonElement>(".interrupt");
  if (interrupt) interrupt.hidden = !desk.speaking;
}

function overlay(): string {
  if (screen.name !== "desk") return "";
  const desk = screen.desk;
  if (serverSettings) return serverGate();
  if (exitAsk) return "";
  if (desk.accessError && !desk.speaking && !desk.pending) return connectionBox("account", desk.accessError);
  if (desk.paused === "break") {
    return `<div class="overlay"><div class="paper pay"><h2>Перемена</h2><p>${escapeHtml(LOCAL_LINES.break)}</p><p class="timer">${formatClock(desk.breakLeftMs)}</p></div></div>`;
  }
  if (desk.paused) {
    return `<div class="overlay"><div class="paper pay"><h2>Пауза</h2><p>${escapeHtml(desk.paused === "link" ? desk.pauseLine || LOCAL_LINES.link : desk.paused === "hidden" ? LOCAL_LINES.hidden : desk.reply?.done && desk.speechNote ? desk.speechNote : "Продолжим с этого же вопроса.")}</p><button class="btn" type="button" data-action="resume">Я на месте</button>${desk.reply?.done && onlineStudent ? '<button class="btn ghost" data-action="account-student">Закончить занятие</button>' : ""}</div></div>`;
  }
  if (desk.linkDown) return connectionBox("down");
  if (desk.offerDemo) return connectionBox("offer", desk.offerDemo);
  return "";
}

function renderHomework(): string {
  const pending = homeworkAttempt?.pending === true;
  return `<section class="screen">${topbar("Продлёнка")}
    <p class="back-row"><button class="btn back" type="button" data-go="profile">← Назад</button></p>
    <p class="hint-line">Готовый ответ не даём. Сфотографируйте задание или напечатайте условие. Дальше — только наводящие вопросы.</p>
    ${accessGate ? connectionBox("account",accessGate) : ""}
    <p class="error">${escapeHtml(homeworkNote)}</p>
    ${health?.visionReady ? `<form class="panel import-row" data-action="homework-photo">
      <label class="btn small">Камера или файл<input class="visually-hidden" type="file" name="photo" accept="image/*" capture="environment" /></label>
      <button class="btn" type="submit" ${pending ? "disabled" : ""}>Прочитать фото</button>
    </form>` : "<p>Распознавание фото DeepSeek недоступно. Напечатайте условие.</p>"}
    <form class="panel" data-action="homework-send">
      <label>Условие<textarea name="task" rows="3" maxlength="1200" required ${pending ? "readonly" : ""}>${escapeHtml(homeworkTask)}</textarea></label>
      <label>Ваш ответ или следующий шаг<textarea name="answer" rows="3" maxlength="500" required ${pending ? "readonly" : ""}>${escapeHtml(homeworkDraft)}</textarea></label>
      <button class="btn" type="submit" ${pending ? "disabled" : ""}>${pending ? "Проверяю…" : "Проверить шаг"}</button>
    </form>
    ${!onlineStudent ? '<button class="btn small" type="button" data-action="homework-report">Отчёт родителю</button>' : ""}
    <button class="btn ghost small" type="button" data-go="library">К модулям</button>
  </section>`;
}

function renderReports(): string {
  const lines = students.flatMap((student) => student.reports.map((report) => `<article class="panel"><b>${escapeHtml(student.name)}</b><p>${escapeHtml(report.summary)}</p><p>${escapeHtml(new Date(report.at).toLocaleString("ru-RU"))}</p></article>`));
  return `<section class="screen">${topbar("Отчёты родителю")}
    <p class="back-row"><button class="btn back" type="button" data-go="profile">← Назад</button></p>
    <div class="stack">${lines.join("") || `<p class="panel">Отчётов пока нет.</p>`}</div>
  </section>`;
}

function renderCabinet(): string {
  if (screen.name !== "cabinet") return "";
  const base = serverBase();
  const role = accountRole(base);
  const parent = screen.role === "parent";
  return `<section class="screen">${topbar(parent ? "Кабинет родителя" : "Кабинет ученика")}
    <p><button class="btn" type="button" data-go="profile">К парте</button></p>
    <p class="hint-line" role="status">${escapeHtml(accountBusy ? "Загрузка…" : cabinetMessage)}</p>
    ${parent ? role !== "parent" ? accountForm(accountRegister, recovery, accountLogin, accountBusy) : selectedStats ?
      `<button class="btn ghost small" type="button" data-action="account-students">К ученикам</button>${studentCabinet(selectedStats)}` :
      parentView ? parentCabinet(parentView, catalogGrade === "all" ? "" : catalogGrade, parentPinFields(), importPlan) : "" :
      studentView && role === "student" ? `<div class="cabinet-actions">
        <button class="btn small" type="button" data-action="continue-student">${studentView.stats.place ? "Продолжить урок" : "К занятиям"}</button>
        <button class="btn ghost small" type="button" data-action="homework">Продлёнка</button>
        <button class="btn ghost small" type="button" data-action="account-parent">Кабинет родителя</button>
      </div>${studentCabinet(studentView)}` :
      '<button class="btn small" type="button" data-action="account-parent">Кабинет родителя</button>'}
  </section>`;
}

function renderPinSettings(): string {
  return `<div class="overlay" role="dialog"><form class="paper pay" data-action="pin-settings">
    <h2>Родительский ПИН</h2><p class="error" role="alert">${escapeHtml(pinSettingsError)}</p>
    ${shell.pinSet ? '<label>Текущий ПИН<input name="current" type="password" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" required /></label>' : ""}
    <label>Новый ПИН<input name="pin" type="password" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" required /></label>
    <label>Повторите ПИН<input name="confirm" type="password" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" required /></label>
    <button class="btn" type="submit">Сохранить</button>
    <button class="btn back" type="button" data-action="pin-settings-close">← Назад</button></form></div>`;
}

function lessonLength() {
  return !explicitDemo && studentView?.access?.billing?.lessonMs || LESSON_MS;
}

function finishRestriction(desk: Desk) {
  if (!desk.accessError || desk.speaking || desk.pending) return;
  stopDesk();
  paint();
}

async function showRestriction(message:string) {
  const view = screen;
  closeActivity();
  const cabinet = await accountRequest<StudentCabinet>(serverBase(),"student","student/cabinet").catch(()=>null);
  if (view !== screen) return;
  if (cabinet && validStudent(cabinet)) studentView = cabinet;
  if (screen.name === "desk") {
    screen.desk.accessError = message;
    voice.stopListen();
    return finishRestriction(screen.desk);
  } else if (screen.name === "homework") {
    homeworkAttention = -Infinity;
    accessGate = message;
  }
  stopDesk();
  paint();
}

function pulseStudy(at: number): void {
  const base = serverBase();
  if (accountRole(base) !== "student") return;
  activity ??= { base, id: crypto.randomUUID(), nextAt: -Infinity };
  if (at < activity.nextAt) return;
  activity.nextAt = at + 15000;
  const current = activity;
  void accountRequest<AccountAccess>(base, "student", "student/activity", { activityId: activity.id }).then(({billing})=>{
    if (current === activity && billing?.slotMs) current.nextAt = at + billing.slotMs;
  }).catch(error => {
    if (current !== activity || !(error instanceof AccountRequestError) || ![401,403].includes(error.status)) return;
    void showRestriction(error.message);
  });
}

function closeActivity(): void {
  if (activity) stopStudy(activity.base, activity.id);
  activity = undefined;
}

function resetOnlineStudent(): void {
  onlineStudent = null;
  const local = activeStudent();
  catalogGrade = initialCatalogGrade(local?.grade ?? sessionStorage.getItem("airf-grade") ?? "", local?.profileId);
  catalogPage = 0;
  parentView = null;
  pendingOrders.clear();
  importPlan = null;
  studentView = null;
  selectedStats = null;
  homeworkTask = "";
  homeworkDraft = "";
  homeworkNote = "";
  homeworkAttempt = undefined;
}

function rememberOnlineStudent(cabinet: StudentCabinet): void {
  if (!validStudent(cabinet)) throw new Error("Проверьте данные кабинета ученика.");
  if (onlineStudent?.id !== cabinet.student.id) {
    catalogGrade = initialCatalogGrade(cabinet.student.grade, cabinet.student.profileId);
    catalogPage = 0;
  }
  studentView = cabinet;
  const place = cabinet.stats.place;
  onlineStudent = {
    ...cabinet.student, place, reports: [], modules: [], updatedAt: Date.now(),
    history: place ? [{ topicId: place.topicId, title: place.title, status: "current", note: place.note, at: 0 }] : [],
  };
}

async function cabinetWork(work: (base: string) => Promise<void>, showBusy = true): Promise<void> {
  if (accountBusy) return;
  accountBusy = true;
  cabinetMessage = "";
  if (showBusy) paint();
  try {
    await work(serverBase());
  } catch (error) {
    if (accountRole(serverBase()) === "student" && screen.name === "cabinet" && screen.role === "parent") {
      resetOnlineStudent();
      screen = { name: "cabinet", role: "student" };
    }
    cabinetMessage = error instanceof Error ? error.message : "Не удалось открыть кабинет.";
  } finally {
    accountBusy = false;
    paint();
  }
}

function openCabinet(role: "parent" | "student"): void {
  screen = { name: "cabinet", role };
  selectedStats = null;
  cabinetMessage = "";
  const base = serverBase();
  if (accountRole(base) !== role) {
    paint();
    return;
  }
  void cabinetWork(async (base) => {
    if (role === "parent") parentView = await accountRequest<ParentCabinet>(base, role, "account/cabinet");
    else rememberOnlineStudent(await accountRequest<StudentCabinet>(base, role, "student/cabinet"));
  });
}

async function continueStudent(): Promise<void> {
  const student = onlineStudent;
  if (!student) return;
  if (accountRole(serverBase()) !== "student") {
    openCabinet("parent");
    return;
  }
  explicitDemo = false;
  const place = student.place;
  const level = studentView?.stats.place?.level ?? "confident";
  let module = place && modules().find(item => item.id === place.moduleId);
  if (place && !module) {
    const opening = openLibrary(student.profileId, level, "Ищем программу последнего урока…");
    const library = screen;
    await opening;
    if (screen !== library || student !== onlineStudent) return;
    const demo = manifest?.demos.find(item => item.id === place.moduleId);
    if (demo) await connectFile(demo.file);
    else if (programRows.some(row => row.id === place.moduleId && row.access === "download")) await downloadProgram(place.moduleId, false);
    if (screen !== library || student !== onlineStudent) return;
    module = modules().find(item => item.id === place.moduleId);
  }
  if (module && place) {
    const current = listTopics(module).find(item => item.topic.id === place.topicId);
    const completed = place.phase === "completed";
    const hit = completed ? followingTopic(module, place.topicId) : current;
    if (hit) {
      screen = { name: "topic", profileId: student.profileId, level, module, query: "", notice: "" };
      await beginTopic(hit);
      return;
    }
    if (current && completed) {
      await openLibrary(student.profileId, level, "Модуль пройден! Выбери новый.");
      return;
    }
  }
  await openLibrary(student.profileId, level, place ? "Подключите файл с последней темой, чтобы продолжить." : "");
}

function cancelLegacyImport(): void {
  importPlan = null;
  clearParentSession();
}

async function legacyImport(base: string, selection?: FormDataEntryValue[]): Promise<void> {
  const token = legacyAuthorization(base, hwid);
  if (!token) {
    cancelLegacyImport();
    throw new Error("Сеанс переноса истёк. Подтвердите ПИН заново.");
  }
  const snapshot = legacyImportState(base, hwid);
  const body = { ...snapshot, legacyAuthorization: token };
  const headers = { "X-Hwid": hwid };
  if (selection === undefined) {
    const plan = await accountRequest<ImportPlan>(base, "parent", "account/import", { ...body, preview: true }, headers);
    importPlan = plan;
    return;
  }
  const imported = await accountRequest<Pick<ParentCabinet, "students"> & { transferred: number; skipped: number }>(
    base, "parent", "account/import", { ...body, ids: selection }, headers);
  if (parentView) parentView.students = imported.students;
  cabinetMessage = `Перенесено: ${imported.transferred}. Пропущено: ${imported.skipped}.`;
  cancelLegacyImport();
}

async function submitAccount(action: string, values: FormData): Promise<void> {
  await cabinetWork(async (base) => {
    if (action.startsWith("account-reset-")) {
      accountLogin = String(values.get("login") ?? "");
      if (action === "account-reset-request") {
        await passwordReset(base, accountLogin);
        recovery = "confirm";
        cabinetMessage = "Если такой аккаунт есть, письмо с кодом отправлено. Проверьте также папку «Спам».";
      } else {
        await passwordReset(base, accountLogin, { code: String(values.get("code")), password: String(values.get("password")) });
        recovery = "";
        accountRegister = false;
        cabinetMessage = "Пароль изменён. Войдите с новым паролем.";
      }
    } else if (action === "account-login") {
      accountLogin = String(values.get("login") ?? "");
      await enterAccount(base, accountRegister ? "register" : "login", accountLogin, String(values.get("password") ?? ""), values.has("remember"));
      resetOnlineStudent();
      const registered = accountRegister;
      accountRegister = false;
      parentView = await accountRequest<ParentCabinet>(base, "parent", "account/cabinet");
      if (registered && !parentView.verified) {
        await accountRequest(base,"parent","account/contact/request",{});
        cabinetMessage = "Введите код из письма в течение 15 минут.";
      } else if (tourNeeded()) showTour();
    } else if (action === "account-contact" || action === "account-confirm") {
      const confirm = action === "account-confirm";
      await accountRequest(base, "parent", "account/contact/" + (confirm ? "confirm" : "request"),
        confirm ? { code: values.get("code") } : { login: values.get("login") });
      cabinetMessage = confirm ? "Контакт подтверждён." : "Проверьте почту и введите код в течение 15 минут.";
      parentView = await accountRequest<ParentCabinet>(base, "parent", "account/cabinet");
    } else if (action === "account-interest") {
      const result = await accountRequest<{bonusMinutes:number}>(base,"parent","account/subscription-request",
        {...Object.fromEntries(values),consent:values.has("consent")});
      cabinetMessage = result.bonusMinutes
        ? `Спасибо, мы свяжемся с вами, пока продлили вам пробный доступ на ${result.bonusMinutes} мин.`
        : "Спасибо, мы получили вашу заявку и свяжемся с вами.";
      parentView = await accountRequest<ParentCabinet>(base,"parent","account/cabinet").catch(()=>parentView);
    } else if (action === "account-buy" || action === "account-order" || action === "account-resume") {
      const buy = action === "account-buy";
      const plan = String(values.get("plan"));
      const operation = pendingOrders.get(plan) || crypto.randomUUID();
      if (buy) pendingOrders.set(plan,operation);
      const result = await accountRequest<{confirmation?:string;state:string}>(base,"parent",
        buy || action === "account-resume" ? "account/checkout" : "account/payment/status", buy ? {plan,operation} : {order:values.get("order")});
      parentView = await accountRequest<ParentCabinet>(base,"parent","account/cabinet");
      if (result.confirmation && /^https:\/\/(?:[a-z0-9-]+\.)*yookassa\.ru\//.test(result.confirmation))
        parentView.confirmation = result.confirmation;
      if (buy && ["succeeded","refunded","canceled"].includes(result.state)) pendingOrders.delete(plan);
      cabinetMessage = result.state === "succeeded" ? "Оплата подтверждена." : "Статус заказа обновлён.";
    } else if (action === "account-promo") {
      const access = await accountRequest<AccountAccess>(base, "parent", "account/promo", { code: values.get("code") });
      if (parentView) parentView.access = access;
      cabinetMessage = "Промокод активирован.";
    } else if (action === "account-create-student") {
      const { student } = await accountRequest<{ student: ParentCabinet["students"][number] }>(base, "parent", "account/students", {
        name: values.get("name"), profileId: values.get("profileId"), grade: values.get("grade"),
      });
      parentView?.students.push(student);
    } else if (action === "account-import") {
      await confirmParentPin(values);
      const legacyPin = String(values.get("legacy-pin") ?? "").trim();
      const result = await openParentSession(base, hwid, legacyPin, String(values.get("enrollment") ?? ""), new AbortController().signal);
      if (!result.ok) {
        throw new Error([result.error, result.enrollmentRequired ? `Идентификатор для оператора ${hwid}.` : ""].filter(Boolean).join(" "));
      }
      try {
        await legacyImport(base);
      } finally {
        if (!importPlan) clearParentSession();
      }
    } else if (action === "account-import-selection" && importPlan) {
      const selection = values.getAll("legacy-id");
      try {
        await legacyImport(base, selection);
      } catch (error) {
        cancelLegacyImport();
        throw error;
      }
    }
  }, !action.startsWith("account-reset-"));
  if (action === "account-interest") root?.querySelector(".hint-line[role=status]")?.scrollIntoView({block:"center"});
}

let returnFocus = "";
function modalFocus(container: HTMLElement, previous: Element | null): void {
  const panel = container.querySelector<HTMLElement>(".overlay:last-of-type") ?? container.querySelector<HTMLElement>(".overlay");
  if (panel) {
    panel.role = "dialog";
    panel.setAttribute("aria-modal","true");
    panel.tabIndex = -1;
    if (!returnFocus && previous instanceof HTMLElement) returnFocus = previous.dataset.action ?? "";
    (panel.querySelector<HTMLElement>("input:not(:disabled),button:not(:disabled)") ?? panel).focus();
  } else if (returnFocus) {
    container.querySelector<HTMLElement>('[data-action="' + CSS.escape(returnFocus) + '"]')?.focus();
    returnFocus = "";
  }
}
document.addEventListener("keydown", event => {
  if (document.querySelector(".mode-picker[open]") || event.key !== "Tab") return;
  const panel = Array.from(document.querySelectorAll<HTMLElement>(".overlay")).at(-1);
  if (!panel) return;
  const nodes = [...panel.querySelectorAll<HTMLElement>("input,button,select,textarea,a[href]")].filter(x => !x.matches(":disabled") && x.getClientRects().length);
  if (!nodes.length || !panel.contains(document.activeElement) || document.activeElement === (event.shiftKey ? nodes[0] : nodes.at(-1))) {
    event.preventDefault();
    (event.shiftKey ? nodes.at(-1) : nodes[0])?.focus();
  }
}, true);

function paint(): void {
  if (exitAsk || pinSettings || pinAsk || serverSettings) stopDesk();
  ensureCatalog();
  if (screen.name !== "library") importController?.abort();
  if (programRequest && (programRequest.from !== screen || programRequest.base !== serverBase())) {
    programRequest.controller.abort();
    programRequest = undefined;
    catalogNotice = "";
  }
  // Keep the press-and-hold button mounted until pointer capture ends.
  if (!root || holding) return;
  document.body.classList.toggle("kiosk", shell.kiosk);
  const mustChoose = requiresServerChoice() && (!shell.tauri || shell.pinSet) && screen.name !== "pin";
  if (mustChoose) serverSettings = true;
  const content = mustChoose ? serverGate() :
    screen.name === "welcome" ? renderWelcome() : screen.name === "pin"
      ? renderPin()
      : screen.name === "setup"
        ? renderSetup()
        : screen.name === "profile"
        ? renderProfile()
        : screen.name === "level"
          ? renderLevel()
          : screen.name === "library"
            ? renderLibrary()
            : screen.name === "topic"
              ? renderTopic()
              : screen.name === "homework"
                ? renderHomework()
                : screen.name === "reports"
                  ? renderReports()
                  : screen.name === "cabinet" ? renderCabinet() : renderDesk();
  const previousInput = document.activeElement;
  const draftFocused = screen.name === "desk" && previousInput instanceof HTMLInputElement && previousInput.id === "draft";
  const hadOffers = root.querySelector("[data-interest]");
  root.innerHTML = content + (exitAsk ? exitGate() : pinSettings ? renderPinSettings() : "");
  if (!hadOffers && root.querySelector("[data-interest]")) {
    const role = accountRole(serverBase());
    if (role) void accountRequest(serverBase(),role,role==="parent" ? "account/demand-event" : "student/paywall",
      {event:"paywall_views"}).catch(()=>{});
  }
  if (pendingPlan && !accountBusy) showInterest(pendingPlan,true);
  if (screen.name === "desk") {
    if (draftFocused && activeDesk()) {
      const input = root.querySelector<HTMLInputElement>("#draft");
      input?.focus({ preventScroll: true });
      input?.setSelectionRange(previousInput.selectionStart, previousInput.selectionEnd);
    }
    syncVoice(screen.desk);
    const log = root.querySelector(".transcript");
    if (log) log.scrollTop = log.scrollHeight;
  }
  if (exitAsk || pinSettings) root.firstElementChild?.setAttribute("inert", "");
  modalFocus(root, previousInput);
}

const catalog = createCatalog(import.meta.env.BASE_URL, (data, rows) => {
  manifest = data;
  programRows = rows;
});
function ensureCatalog() {
  if (catalog.state !== "idle" || !["profile","library","level","topic"].includes(screen.name)) return;
  const from = screen;
  void catalog.load().then(() => { if (screen === from && ["profile","library"].includes(screen.name)) paint(); });
}

async function openLibrary(profileId: string, level: LevelId, notice = ""): Promise<void> {
  linkGate = null;
  const from = screen = { name: "library", profileId, level, notice };
  paint();
  await catalog.load();
  if (screen === from) paint();
}

async function connectFile(url: string): Promise<void> {
  if (screen.name !== "library") return;
  try {
    const from = screen;
    const response = await fetch(import.meta.env.BASE_URL + url, { redirect: "error", signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error("Файл модуля не скачался.");
    const parsed: unknown = await response.json();
    if (screen !== from) return;
    if (!isEduModule(parsed)) throw new Error("Файл не похож на модуль.");
    install(libraryScope(), parsed);
    screen.notice = parsed.demo ? "Демо-модуль подключён на этот компьютер." : "Модуль подключён.";
  } catch (error) {
    screen.notice = error instanceof Error ? error.message : "Не удалось подключить модуль.";
  }
  paint();
}

function openModule(module: EduModule): void {
  const profileId = screen.name === "library" || screen.name === "topic" || screen.name === "level" ? screen.profileId : activeStudent()?.profileId ?? "primary";
  const level = screen.name === "library" || screen.name === "topic" ? screen.level : profileId === "preschool" || profileId === "primary" ? "starter" : "confident";
  screen = { name: "topic", profileId, level, module, query: "", notice: "" };
  paint();
}

function emptyDesk(profileId: string, level: LevelId, module: EduModule, topic: EduTopic, place?: Place): Desk {
  return {
    voiceTurns: new VoiceTurns(),
    lessonId: crypto.randomUUID(),
    profileId,
    level,
    module,
    topic,
    step: place?.step ?? 0,
    reply: null,
    draft: "",
    interim: "",
    tutorPartial: "",
    previousTopic: "",
    lessonPane: "board",
    transcriptClosed: false,
    capturing: false,
    transcribing: false,
    listening: false,
    micEnabled: personal?.speech !== "text" && voice.mode === "free",
    autoMicBlocked: false,
    speaking: false,
    speechNote: place ? "Место урока сохранено." : "",
    paused: place?.paused ?? "",
    activeMs: place?.activeMs ?? 0,
    breakLeftMs: place?.breakLeftMs ?? 0,
    attentionAt: performance.now(),
    remindedAt: -1,
    quietUntil: 0,
    pending: false,
    history: [],
    demoNote: "",
    needText: false,
    linkDown: false,
    offerDemo: "",
    accessError: "",
    phase: "",
  };
}

async function retryLink(): Promise<void> {
  const from = screen;
  const base = serverBase();
  const probed = await fetchHealth(base);
  if (screen !== from || serverBase() !== base || serverSettings || exitAsk) return;
  if (!probed?.ok) {
    if (screen.name === "desk") screen.desk.linkDown = true;
    paint();
    return;
  }
  health = probed;
  explicitDemo = false;
  voice.setRoute(serverBase(), probed.speechReady, () => hwid);
  if (screen.name === "desk") {
    screen.desk.linkDown = false;
    screen.desk.offerDemo = "";
    await pull("");
    return;
  }
  if (screen.name === "topic" && linkGate) {
    const hit = linkGate;
    linkGate = null;
    await beginTopic(hit);
    return;
  }
  paint();
}

async function beginTopic(hit: TopicHit, previous?: Desk): Promise<void> {
  if (screen.name !== "topic") return;
  const from = screen;
  const base = serverBase();
  if (!explicitDemo) {
    if (!personal && accountRole(base) !== "student") {
      linkGate = hit;
      accessGate = "Войдите в кабинет родителя и выберите ученика.";
      paint();
      return;
    }
    const probed = await fetchHealth(base);
    if (screen !== from || serverBase() !== base || serverSettings) return;
    if (lessonRoute({ healthOk: probed?.ok === true, explicitDemo: false }) !== "live" || !probed) {
      linkGate = hit;
      paint();
      return;
    }
    health = probed;
      voice.setRoute(serverBase(), probed.speechReady, () => hwid);
  }
  linkGate = null;
  accessGate = "";
  if (document.hidden) return;
  const { profileId, level, module } = screen;
  const desk = emptyDesk(profileId, level, module, hit.topic);
  if (previous) {
    desk.micEnabled = previous.micEnabled;
    desk.activeMs = previous.activeMs;
    desk.previousTopic = previous.topic.title;
  }
  const saved = activeStudent()?.place;
  if (saved?.moduleId === module.id && (onlineStudent || saved.revision === module.revision) && saved.level === level && saved.topicId === hit.topic.id && saved.phase !== "completed") {
    desk.step = saved.step;
    desk.phase = saved.phase;
  }
  screen = { name: "desk", desk };
  savePlace();
  paint();
  await pull("");
}

function remember(desk: Desk, userText: string, say: string, board: TutorReply["board"] = []): void {
  if (userText.trim()) desk.history.push({ role: "user", text: userText.trim() });
  if (desk.history.length > 100) desk.history.splice(0, desk.history.length - 100);
  if (say.trim()) {
    const exercise = board.flatMap(block => block.type === "choice" ? [block.prompt + " " + block.options.join(" / ")] :
      block.type === "fill" ? [block.prompt] : []).join(" ");
    desk.history.push({ role: "tutor", text: say.trim(), ...(exercise ? { exercise } : {}) });
  }
}

async function localReply(desk: Desk, userText: string): Promise<void> {
  const turned = demoTurn(desk.topic, desk.step, userText, addressOf(desk.profileId), desk.level);
  if (!activeDesk(desk)) return;
  desk.step = turned.step;
  if (!userText && !desk.history.length && activeStudent()?.name) {
    if (lessonMode(activeStudent() ?? desk) === "adult") turned.reply.say = `Здравствуйте, ${activeStudent()?.name}. ${turned.reply.say}`;
    else turned.reply.say = `Привет, ${activeStudent()?.name}! Как настроение? Готовы начать? ${turned.reply.say}`;
  }
  if (lessonMode(activeStudent() ?? desk) === "adult") turned.reply.say = adultInstruction(turned.reply.say);
  if (turned.reply.done) {
    turned.reply.say = `Разобрали тему «${desk.topic.title}».${desk.topic.facts[0] ? " " + desk.topic.facts[0] : ""}`;
    offerContinuation(desk, turned.reply);
  }
  turned.reply.say = stripStress(turned.reply.say);
  remember(desk, "", turned.reply.say);
  desk.reply = turned.reply;
  desk.demoNote = "Демо: ответы не проверяются";
  rememberStudent(desk, turned.reply.say, turned.reply.done);
  desk.pending = false;
  desk.interim = "";
  savePlace();
  paint();
  speak(turned.reply.say);
}

async function pull(userText: string): Promise<void> {
  if (screen.name !== "desk") return;
  const desk = screen.desk;
  if (!activeDesk(desk) || lessonAbort) return;
  const retry = !explicitDemo && desk.retry && (!userText || userText === desk.retry.text) ? desk.retry : undefined;
  if (retry) userText = retry.text;
  if (!desk.quietUntil) autoListen(desk);
  desk.linkDown = false;
  desk.offerDemo = "";
  if (desk.quietUntil || !desk.needText) desk.speechNote = "";
  desk.quietUntil = 0;
  const history = retry?.history ?? desk.history.slice(-8);
  if (!history.length && desk.previousTopic) history.push({ role: "tutor", text: `Мы закончили тему «${desk.previousTopic}». Ученик выбрал продолжить.` });
  const snapshot = retry ?? { id: crypto.randomUUID(), text: userText, history, step: desk.step, exerciseId: desk.exerciseId, version: desk.version };
  if (!explicitDemo) desk.retry = snapshot;
  if (userText && !retry) remember(desk, userText, "");
  desk.pending = true;
  desk.attentionAt = performance.now();
  desk.interim = "";
  paint();
  if (explicitDemo) {
    voice.setRoute(serverBase(), false, () => hwid);
    await localReply(desk, userText);
    drainVoice(desk);
    return;
  }
  const controller = new AbortController();
  lessonAbort = controller;
  let streamed = "";
  let phrases = 0;
  const started = performance.now();
  function showPartial() {
    desk.tutorPartial = streamed;
    const bubble = root?.querySelector<HTMLElement>("#stream-turn");
    const node = bubble?.querySelector("span") ?? root?.querySelector(".subtitle");
    if (node) node.textContent = stripStress(streamed);
    if (bubble) {
      bubble.hidden = false;
      const log = bubble.parentElement;
      if (log) log.scrollTop = log.scrollHeight;
    }
  }
  try {
    const base = serverBase();
    const authorization = await studentAuthorization(base);
    if (controller.signal.aborted) return;
    const topicIds = [...new Set(listTopics(desk.module).map(({ topic }) => topic.id))];
    const result = await streamLesson({
      base,
      signal: controller.signal,
      authorization,
      turnId: snapshot.id, expectedVersion: snapshot.version, exerciseId: snapshot.exerciseId,
      study: { lessonId: desk.lessonId, moduleId: desk.module.id, topicId: desk.topic.id, moduleTitle: desk.module.title.slice(0,160),
        moduleTopicCount: topicIds.length,
        moduleTopicIds: topicIds.length <= 500 && JSON.stringify(topicIds).length <= 10_000 ? topicIds : undefined },
      address: addressOf(desk.profileId),
      level: desk.level,
      topic: desk.topic,
      context: outlineOnly(desk.topic) ? deskContext(desk) : undefined,
      history,
      userText,
      step: snapshot.step,
      plan: !desk.module.demo,
      resumeNote: userText ? "" : [desk.phase, activeStudent()?.history.find(item => item.topicId === desk.topic.id && item.moduleId === desk.module.id && item.level === desk.level && item.revision === desk.module.revision)?.note].filter(Boolean).join(". "),
      onPhrase(text) {
        if (lessonAbort !== controller || !activeDesk(desk)) return;
        streamed = [streamed, text].filter(Boolean).join(" ");
        const first = phrases++ === 0;
        speak(text, !first, first ? () => console.info("voice_timing", {
          stage: "transcript_to_first_sound", ms: Math.round(performance.now() - started),
        }) : undefined);
        showPartial();
      },
      onToken(chunk) {
        if (phrases) return;
        streamed += chunk;
        if (lessonAbort !== controller || !activeDesk(desk)) return;
        showPartial();
      },
    });
    if (lessonAbort !== controller || !activeDesk(desk)) return;
    desk.tutorPartial = "";
    if (!result.failed) desk.retry = undefined;
    if (result.version !== undefined) {
      desk.version = result.version;
      desk.exerciseId = result.exerciseId;
    }
    if (result.failed) {
      enterPause("link", result.say || LOCAL_LINES.link);
      return;
    }
    if (result.pause) {
      desk.pending = false;
      if (result.quietMs) { waitForThought(desk); return; }
      enterPause("user", result.say || LOCAL_LINES.pause);
      return;
    }
    if (result.repeat) {
      desk.pending = false;
      desk.interim = "";
      remember(desk, "", result.say);
      paint();
      speak(result.say);
      return;
    }
    if (result.demo) {
      stopDesk();
      desk.offerDemo = result.say;
      paint();
      return;
    }
    desk.step = result.step ?? desk.step;
    desk.phase = result.done ? "completed" : result.phase ?? desk.phase;
    if (onlineStudent && !explicitDemo) {
      onlineStudent.place = { level: desk.level, moduleId: desk.module.id, topicId: desk.topic.id, step: desk.step, phase: desk.phase };
      onlineStudent.history = [{ topicId: desk.topic.id, title: desk.topic.title,
        status: result.done ? "done" : "current", note: result.say.slice(0, 180), at: Date.now() }];
    }
    desk.reply = {
      say: result.say,
      board: result.board?.length ? result.board : topicBoard(desk.topic, desk.step, Math.max(desk.topic.questions.length, 1)),
      chips: result.chips ?? [],
      stepLabel: result.stepLabel,
      done: result.done || Boolean(result.practiceFinished),
    };
    if (result.practiceFinished) {
      desk.reply.chips = ["Выбрать модуль", "Отдохнём"];
      desk.reply.say += " Практика завершена. Выберем модуль или отдохнём?";
    } else if (result.done) offerContinuation(desk, desk.reply);
    remember(desk, "", desk.reply.say, desk.reply.board);
    rememberStudent(desk, desk.reply.say, result.done);
    desk.pending = false;
    desk.interim = "";
    savePlace();
    paint();
    if (!phrases) speak(desk.reply.say);
    else if (desk.reply.say.startsWith(result.say)) speak(desk.reply.say.slice(result.say.length).trim(), true);
  } catch (error) {
    if (lessonAbort !== controller || !activeDesk(desk)) return;
    desk.pending = false;
    if (error instanceof LessonError && (error.code === "rate" || error.code === "pending")) {
      enterPause("link", error.message);
      return;
    }
    if ((error instanceof LessonError && (error.code === "account" || error.code === "access")) ||
        (error instanceof AccountRequestError && error.status === 401)) {
      void showRestriction(error.message);
      return;
    }
    if (streamed.trim()) {
      enterPause("link", LOCAL_LINES.link);
      return;
    }
    stopDesk("retry");
    desk.linkDown = true;
    desk.speechNote = "Нет связи с сервером урока";
    paint();
  } finally {
    if (lessonAbort === controller) {
      lessonAbort = null;
      if (desk.accessError) {
        desk.pending = false;
        finishRestriction(desk);
      } else if (!desk.retry) drainVoice(desk);
    }
  }
}

function drainVoice(desk: Desk) {
  if (!explicitDemo && !navigator.onLine && serverBase() !== PRIVATE && desk.voiceTurns.hasWaiting) {
    enterPause("link", LOCAL_LINES.link);
    return;
  }
  desk.voiceTurns.drain(() => !activeDesk(desk) || desk.pending || !!lessonAbort, askVoice);
}

function askVoice(text: string) {
  ask(text, true);
}

function activeDesk(desk?: Desk): boolean {
  return screen.name === "desk" && (!desk || screen.desk === desk) && !document.hidden &&
    !screen.desk.paused && !screen.desk.linkDown && !screen.desk.offerDemo &&
    !exitAsk && !serverSettings && !pinSettings && !pinAsk && !screen.desk.accessError;
}

function stopSpeaking(): void {
  queuedSpeech = 0;
  voice.stopSpeak();
  if (screen.name === "desk") {
    screen.desk.speaking = false;
    syncVoice(screen.desk);
  }
}

function stopDesk(reason: "cancel" | "retry" = "cancel"): void {
  if (screen.name === "desk") screen.desk.voiceTurns.stop(reason);
  closeActivity();
  lessonAbort?.abort();
  lessonAbort = null;
  holding = false;
  voice.stopListen();
  stopSpeaking();
  if (screen.name !== "desk") return;
  finishPartial(screen.desk);
  screen.desk.pending = false;
  // A pause releases the stream but preserves the pupil’s microphone choice.
  screen.desk.listening = false;
  screen.desk.transcribing = false;
  screen.desk.capturing = false;
  screen.desk.interim = "";
}

function enterPause(kind: Exclude<Desk["paused"], "">, line = LOCAL_LINES.pause): void {
  if (screen.name !== "desk") return;
  stopDesk(kind === "link" ? "retry" : "cancel");
  screen.desk.pauseLine = line;
  if (kind === "user" && line === LOCAL_LINES.pause) {
    line = "Хорошо, подожду.";
    screen.desk.quietUntil = performance.now() + 60_000;
  }
  screen.desk.paused = kind;
  savePlace();
  paint();
  if (!document.hidden && !exitAsk && !serverSettings) speak(line);
}

function resume(afterBreak = false): void {
  if (screen.name !== "desk" || document.hidden || exitAsk || serverSettings) return;
  const desk = screen.desk;
  if (!desk.paused || (desk.paused === "break" && !afterBreak)) return;
  stopSpeaking();
  desk.paused = "";
  desk.quietUntil = 0;
  desk.attentionAt = performance.now();
  savePlace();
  paint();
  if (desk.retry && activeDesk(desk)) void pull("");
  else if (desk.voiceTurns.hasWaiting) drainVoice(desk);
  else if (desk.reply) speak(desk.reply.say);
  else if (activeDesk(desk)) void pull("");
}

function autoListen(desk: Desk) {
  if (personal?.speech === "text") return;
  if (!desk.micEnabled || voice.mode !== "free" || !activeDesk(desk) || desk.autoMicBlocked ||
      desk.listening || desk.transcribing || desk.quietUntil > performance.now()) return;
  desk.listening = true;
  syncVoice(desk);
  void voice.freeStart(speechHandlers(desk));
}

// Unlock Web Audio on the gesture entering the lesson, before the health request or TTS.
function prepareLessonAudio() {
  if ((["topic", "desk", "profile", "pin", "cabinet", "library"].includes(screen.name)) &&
      typeof AudioContext !== "undefined") voice.prepareAudio();
}
document.addEventListener("click", prepareLessonAudio, true);
document.addEventListener("keydown", prepareLessonAudio, true);

let queuedSpeech = 0;

function speak(text: string, append = false, onStart?: () => void): void {
  if (!text || document.hidden || exitAsk || serverSettings || pinSettings || pinAsk) return;
  const desk = screen.name === "desk" ? screen.desk : undefined;
  if (personal?.speech === "text" || localStorage.getItem(MUTE_KEY) === "1") {
    if (desk) autoListen(desk);
    return;
  }
  if (!append) {
    queuedSpeech = 0;
    if (desk) desk.speaking = false;
  }
  queuedSpeech++;
  if (desk) { autoListen(desk); syncVoice(desk); }
  const mode = lessonMode(activeStudent() ?? desk);
  voice.speak(text, { onStart() {
    if (desk) { desk.speaking = true; autoListen(desk); syncVoice(desk); }
    onStart?.();
  }, onUnavailable() {
    if (desk && activeDesk(desk) && !desk.needText) {
      desk.speechNote = "Не удалось озвучить ответ привычным голосом. Прочитайте его на экране.";
      paint();
    }
  }, onEnd() {
    queuedSpeech--;
    if (screen.name === "desk" && screen.desk === desk) {
      desk.speaking = false;
      if (desk.accessError) return finishRestriction(desk);
      if (queuedSpeech === 0) autoListen(desk);
      syncVoice(desk);
    }
  } }, append, { play: 0.96, school: 1.02, adult: 1.07 }[mode]);
}

function finishPartial(desk: Desk) {
  desk.tutorPartial = "";
}

function waitForThought(desk: Desk): void {
  stopDesk();
  desk.quietUntil = performance.now() + 60_000;
  desk.speechNote = "Хорошо, подожду.";
  paint();
  speak(desk.speechNote);
}

function speechHandlers(desk: Desk): SpeechHandlers {
  return {
    onCapture(capturing) {
      desk.capturing = capturing;
      if (capturing && desk.needText) {
        desk.needText = false;
        desk.autoMicBlocked = false;
        desk.speechNote = "";
        root?.querySelector(".speech-note")?.remove();
      }
      syncVoice(desk);
    },
    onTranscribe(busy) { desk.transcribing = busy; syncVoice(desk); },
    onLevel: lessonMode(activeStudent() ?? desk) === "adult" ? level => {
      const meter = root?.querySelector<HTMLMeterElement>("#mic-level");
      if (meter) meter.value = level;
    } : undefined,
    onInterim(text) {
      if (!activeDesk(desk)) return;
      desk.attentionAt = performance.now();
      desk.interim = text;
      const node = document.querySelector(".subtitle");
      if (node) node.textContent = text;
    },
    onFinal(text, reliable = true) {
      if (!activeDesk(desk)) return;
      desk.interim = "";
      const pause = classifyUtterance(text, desk.topic, desk.history, lessonMode(activeStudent() ?? desk)) === "pause";
      if (!reliable && pause) {
        desk.speechNote = "Не удалось разобрать просьбу. Повторите, пожалуйста.";
        paint();
        autoListen(desk);
        return;
      }
      const offline = !explicitDemo && !navigator.onLine && serverBase() !== PRIVATE;
      desk.voiceTurns.submit(text, desk.pending || !!lessonAbort || offline, pause, askVoice);
      if (!pause && offline) { enterPause("link", LOCAL_LINES.link); return; }
      autoListen(desk);
    },
    onEmpty() {
      if (activeDesk(desk)) autoListen(desk);
    },
    onError(message, recoverable) {
      if (!activeDesk(desk)) return;
      if (recoverable && voice.mode === "free") {
        desk.speechNote = message;
        paint();
        return;
      }
      desk.autoMicBlocked = true;
      desk.micEnabled = false;
      desk.speechNote = message;
      desk.needText = true;
      desk.capturing = false;
      holding = false;
      paint();
      focusAnswer(desk);
    },
    onBarge() {
      if (activeDesk(desk)) desk.voiceTurns.barge(queuedSpeech > 0, stopSpeaking);
    },
    onEnd() {
      if (!activeDesk(desk)) return;
      const repaint = holding;
      if (voice.mode === "hold") holding = false;
      desk.listening = false;
      desk.interim = "";
      desk.transcribing = false;
      desk.capturing = false;
      if (repaint) paint();
      else syncVoice(desk);
      // Let the synchronous final/error handler decide whether to pause or block.
      void Promise.resolve().then(() => autoListen(desk));
    },
  };
}

function offerContinuation(desk: Desk, reply: TutorReply): void {
  const next = followingTopic(desk.module, desk.topic.id);
  const name = activeStudent()?.name;
  if (lessonMode(activeStudent() ?? desk) === "adult") reply.say += next ? " Перейдём к следующей теме?" : " Модуль завершён. Выберем следующий?";
  else reply.say += ` ${name ? name + ", о" : "О"}тличная работа! ${next ? "Продолжим следующую тему или отдохнём?" : "Модуль пройден! Выберем новый или отдохнём?"}`;
  reply.chips = [next ? "Следующая тема" : "Выбрать модуль", "Отдохнём"];
}

function chooseContinuation(desk: Desk, text: string): void {
  if (text === "Выбрать модуль") {
    stopDesk();
    void openLibrary(desk.profileId, desk.level);
    return;
  }
  const choice = continuationChoice(text);
  const name = activeStudent()?.name;
  if (choice === "rest") {
    const farewell = `До встречи${name ? ", " + name : ""}! Мы закончили тему «${desk.topic.title}». Когда вернёшься, продолжим.`;
    desk.speechNote = farewell;
    enterPause("user", farewell);
  } else if (choice === "next") {
    stopDesk();
    const next = followingTopic(desk.module, desk.topic.id);
    if (!next) { void openLibrary(desk.profileId, desk.level, "Модуль пройден!"); return; }
    screen = { name: "topic", module: desk.module, profileId: desk.profileId, level: desk.level, query: "", notice: "" };
    void beginTopic(next, desk);
  } else speak(desk.reply!.say);
}

function ask(text: string, spoken = false): void {
  if (screen.name !== "desk" || !activeDesk()) return;
  const desk = screen.desk;
  if (desk.reply?.done && (!["pause", "injection"].includes(classifyUtterance(text)) || /устал/i.test(text))) {
    chooseContinuation(desk, text);
    return;
  }
  const intent = classifyLessonInput(text, desk.pending, desk.topic, desk.history, lessonMode(activeStudent() ?? desk));
  if (!intent) return;
  if (intent === "pause") {
    desk.draft = "";
    if (thinkingPause(text)) { waitForThought(desk); return; }
    enterPause("user");
    return;
  }
  if (explicitDemo && ["injection", "offtopic", "repeat", "hint", "clarify"].includes(intent)) {
    const last = desk.history.at(-1)?.text;
    let say = lessonReminder(desk.topic, desk.history, desk.step);
    if (intent === "clarify") say = clarifyTask(desk.topic, desk.history, desk.step);
    if (intent === "repeat" && last) say = last;
    if (intent === "injection" && last !== LOCAL_LINES.injection) say = LOCAL_LINES.injection;
    if (lessonMode(activeStudent() ?? desk) === "adult") say = adultInstruction(say);
    remember(desk, text, say);
    paint();
    speak(say);
    return;
  }
  if (!explicitDemo && !navigator.onLine && serverBase() !== PRIVATE) {
    desk.draft = text;
    enterPause("link", LOCAL_LINES.link);
    return;
  }
  const exerciseAnswer = desk.reply?.board.some(block =>
    (block.type === "fill" && block.kind === "letter" && /^[а-яёa-z]$/i.test(text.trim())) ||
    (block.type === "choice" && block.options.some(option => stripStress(option) === text.trim())));
  if (!acceptsLessonText(text) && !exerciseAnswer && !(spoken && /^\p{L}$/u.test(text.trim()))) {
    desk.needText = true;
    desk.speechNote = "Напишите ответ текстом в поле ниже.";
    paint();
    focusAnswer(desk);
    return;
  }
  stopSpeaking();
  desk.draft = "";
  void pull(text.trim());
}

function focusAnswer(desk: Desk) {
  selectPane(root,desk,"log",true);
}

let lastTick = performance.now();
function tick(): void {
  for (const el of document.querySelectorAll<HTMLElement>("[data-trial]"))
    el.textContent = trialCountdown(Number(el.dataset.trial)-Date.now());
  const steady = performance.now();
  const elapsed = Math.min(3000, Math.round(steady - lastTick));
  lastTick = steady;
  const now = steady;
  if (screen.name === "homework") {
    if (!document.hidden && !exitAsk && !explicitDemo && health?.modelReady && !homeworkAttempt?.pending && now - homeworkAttention < 90_000) pulseStudy(now);
    else closeActivity();
    return;
  }
  if (screen.name !== "desk") return;
  const desk = screen.desk;
  if (exitAsk || serverSettings || pinSettings || pinAsk || document.hidden) return;
  if (desk.paused === "break") {
    desk.breakLeftMs = Math.max(0, desk.breakLeftMs - elapsed * tempo);
    if (desk.breakLeftMs === 0) resume(true);
    else {
      savePlace();
      const timer = document.querySelector(".overlay .timer");
      if (timer) timer.textContent = formatClock(desk.breakLeftMs);
    }
    return;
  }
  if (!activeDesk(desk)) return;
  if (desk.quietUntil && now >= desk.quietUntil) {
    desk.quietUntil = 0;
    autoListen(desk);
  }
  const { active:attentive, remind } = attention(now,desk,tempo);
  if (attentive) desk.activeMs += elapsed * tempo;
  if (attentive && !explicitDemo && health?.modelReady) pulseStudy(now);
  else closeActivity();
  const length = lessonLength();
  if (desk.activeMs > 0 && attentive && desk.activeMs % length < elapsed * tempo && desk.activeMs >= length) {
    desk.breakLeftMs = BREAK_MS;
    enterPause("break", LOCAL_LINES.break);
    chime();
    return;
  }
  if (remind) {
    desk.remindedAt = now;
    speak(lessonMode(activeStudent() ?? desk) === "adult" ? "Готовы продолжить работу над вопросом?" : LOCAL_LINES.attention);
    return;
  }
  savePlace();
  const node = document.querySelector(".timer");
  if (node) {
    node.textContent = `До звонка: ${formatClock(length - (desk.activeMs % length))}`;
  }
}

function chime(): void {
  const Ctx = window.AudioContext;
  if (!Ctx) return;
  const audio = new Ctx();
  [523, 659].forEach((freq, index) => {
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.frequency.value = freq;
    osc.connect(gain);
    gain.connect(audio.destination);
    gain.gain.value = 0.03;
    osc.start(audio.currentTime + index * 0.22);
    osc.stop(audio.currentTime + index * 0.22 + 0.35);
    if (index === 1) osc.onended = () => { void audio.close(); };
  });
}

async function submitPin(): Promise<void> {
  if (screen.name !== "pin") return;
  const opening = screen;
  const pin = opening.digits;
  if (pin.length !== 4) return;
  try {
    const ok = shell.tauri ? await checkParentPin(pin) : pin === DEMO_PIN;
    if (screen !== opening || screen.digits !== pin) return;
    if (ok) {
      sessionStorage.setItem(AUTH_KEY, "1");
      if (!personal && tourNeeded()) showTour();
      if (personal) { screen = { name:"profile" }; paint(); return; }
      if (!shell.kiosk && await openRememberedCabinet()) return;
      if (selectable && !shell.kiosk) { openCabinet("parent"); return; }
      if (!shell.kiosk && restorePlace()) return;
      screen = { name: "profile" };
    } else opening.error = shell.tauri ? "ПИН не подошёл." : `ПИН для входа в парту — ${DEMO_PIN}.`;
  } catch (error) {
    if (screen !== opening) return;
    opening.error = error instanceof Error ? error.message : String(error);
  }
  if (screen === opening) opening.digits = "";
  paint();
}

function restorePlace(): boolean {
  const raw = sessionStorage.getItem(PLACE_KEY + libraryScope());
  if (!raw) return false;
  try {
    const place = JSON.parse(raw) as Place;
    const module = modules().find((item) => item.id === place.moduleId);
    const topic = module ? listTopics(module).find((hit) => hit.topic.id === place.topicId)?.topic : undefined;
    if (!module || !topic) return false;
    screen = { name: "desk", desk: emptyDesk(place.profileId, place.level, module, topic, place) };
    paint();
    if (activeDesk()) void pull("");
    return true;
  } catch {
    return false;
  }
}

function pushDigit(digit: string): void {
  if ((screen.name !== "pin" && screen.name !== "setup") || screen.digits.length >= 4) return;
  screen.digits += digit;
  screen.error = "";
  paint();
  if (screen.digits.length < 4) return;
  if (screen.name === "pin") void submitPin();
  if (screen.name === "setup") void submitSetup();
}

async function submitSetup(): Promise<void> {
  if (screen.name !== "setup" || screen.digits.length !== 4) return;
  if (screen.stage === "enter") {
    screen = { name: "setup", stage: "repeat", confirm: screen.digits, digits: "", error: "" };
    paint();
    return;
  }
  if (screen.digits !== screen.confirm) {
    screen = { name: "setup", stage: "enter", digits: "", confirm: "", error: "Цифры не совпали. Задайте ПИН ещё раз." };
    paint();
    return;
  }
  const saved = await setParentPin(screen.digits);
  if (!saved) {
    screen.error = "Не удалось сохранить ПИН.";
    paint();
    return;
  }
  shell.pinSet = true;
  if (selectable && !personal) { sessionStorage.setItem(AUTH_KEY, "1"); openCabinet("parent"); return; }
  if (!personal && tourNeeded()) showTour();
  sessionStorage.setItem(AUTH_KEY, "1");
  screen = { name: "profile" };
  paint();
}

function exitGate(): string {
  return `<div class="overlay" role="dialog"><form class="paper pay" data-action="exit-pin">
    <h2>ПИН для выхода из киоска</h2><p class="error" role="alert">${escapeHtml(exitError)}</p>
    <label>Родительский ПИН<input name="pin" type="password" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" required /></label>
    <button class="btn" type="submit">Выйти</button>
    <button class="btn back" type="button" data-action="stay">← Назад</button></form></div>`;
}

function leave(home: boolean, cabinet?: "parent" | "student"): void {
  stopDesk();
  exitTarget = cabinet ?? (home ? "home" : "pin");
  if (shell.kiosk && !cabinet) {
    exitAsk = true;
    exitError = "";
    savePlace();
    paint();
  } else void finishLeave().catch(() => {
    screen = { name: "cabinet", role: "parent" };
    cabinetMessage = "Не удалось очистить запомненный вход. Повторите выход.";
    paint();
  });
}

async function finishLeave(): Promise<void> {
  closeParentGate();
  clearParentSession();
  naming = false;
  linkGate = null;
  accessGate = "";
  serverSettings = false;
  if (exitTarget === "parent" || exitTarget === "student") {
    openCabinet(exitTarget);
    return;
  }
  if (exitTarget === "pin") sessionStorage.removeItem(PLACE_KEY + libraryScope());
  recovery = "";
  accountLogin = "";
  resetOnlineStudent();
  sessionStorage.removeItem(AUTH_KEY);
  if (exitTarget === "pin") {
    const base = serverBase();
    const revocation = clearAccount(base);
    // Drop private screens immediately, even when the network is unavailable.
    screen = shell.tauri ? { name:"pin",digits:"",error:"" } : personal ? { name:"profile" } : { name:"welcome" };
    const locked = screen;
    paint();
    try { await revocation; } catch {
      if (screen !== locked) return;
      screen = { name:"cabinet",role:"parent" };
      cabinetMessage = "Сеанс закрыт локально. Отзыв на сервере не подтверждён. Повторите выход при подключении.";
      paint();
    }
    return;
  }
  closeAccountPage();
  location.href = import.meta.env.BASE_URL;
}

function stay(): void {
  exitAsk = false;
  paint();
  if (screen.name === "desk" && !screen.desk.reply && activeDesk()) void pull("");
}

root?.addEventListener("click", (event) => {
  const target = event.target;
  if (!(target instanceof Element)) return;
  if (accountBusy && screen.name === "cabinet") {
    event.preventDefault();
    return;
  }
  const interest = target.closest<HTMLElement>("[data-interest]")?.dataset.interest;
  if (interest) {
    if (accountRole(serverBase())==="parent") showInterest(interest);
    else {
      pendingPlan = interest;
      void accountRequest(serverBase(),"student","student/paywall",{event:"interest_clicks"}).catch(()=>{});
      leave(false,"parent");
    }
    return;
  }
  if (target.closest("[data-leave]")) {
    event.preventDefault();
    leave(true);
    return;
  }
  const digit = target.closest<HTMLElement>("[data-digit]")?.dataset.digit;
  if (digit) pushDigit(digit);
  const entry = target.closest<HTMLElement>("[data-entry]")?.dataset.entry;
  if (entry) { recovery = ""; accountRegister = entry === "register"; openCabinet("parent"); return; }
  const action = target.closest<HTMLElement>("[data-action]")?.dataset.action;
  if (selectable && (action === "mode" || action === "server-settings")) {
    if (!shell.kiosk) {
      if (screen.name === "desk" && activeDesk()) { enterPause("user", ""); stopSpeaking(); }
      chooseMode(true);
    }
    return;
  }
  if (action === "catalog-retry") {
    catalog.retry();
    if (screen.name === "library") void openLibrary(screen.profileId,screen.level);
    else paint();
    return;
  }
  if (action === "account-parent" || action === "account-student") {
    leave(false, action === "account-parent" ? "parent" : "student");
    return;
  }
  const pane = target.closest<HTMLElement>("button[data-pane]")?.dataset.pane;
  if ((pane === "board" || pane === "log") && screen.name === "desk") {
    selectPane(root,screen.desk,pane);
    return;
  }
  if (action === "transcript" && screen.name === "desk") {
    screen.desk.transcriptClosed = !screen.desk.transcriptClosed;
    paint();
    root?.querySelector<HTMLButtonElement>('[data-action="transcript"]')?.focus();
    return;
  }
  if (action === "interrupt" && screen.name === "desk" && activeDesk()) {
    interruptPlayback(screen.desk);
    root?.querySelector<HTMLButtonElement>(".orb")?.focus();
    return;
  }
  if (action === "tour") {
    if (activeDesk()) enterPause("user");
    showTour();
    return;
  }
  if (action === "reset-start" || action === "reset-have-code" || action === "reset-back") {
    accountLogin = target.closest("form")?.querySelector<HTMLInputElement>('[name="login"]')?.value || "";
    recovery = action === "reset-start" ? "request" : action === "reset-have-code" ? "confirm" : "";
    accountRegister = false;
    cabinetMessage = "";
    paint();
    return;
  }
  if (action === "account-toggle") {
    accountRegister = !accountRegister;
    cabinetMessage = "";
    paint();
  }
  if (action === "account-import-cancel") {
    cancelLegacyImport();
    paint();
  }
  if (action === "account-students") {
    selectedStats = null;
    paint();
  }
  if (action === "continue-student") void continueStudent();
  if (action === "open-pin-settings" || action === "pin-settings-close") {
    pinSettings = action === "open-pin-settings";
    pinSettingsError = "";
    paint();
  }
  const removeModule = target.closest<HTMLElement>("[data-remove-module]")?.dataset.removeModule;
  if (removeModule && screen.name === "library" && confirm("Удалить этот модуль с устройства?")) {
    localStorage.removeItem(libraryScope() + removeModule);
    paint();
  }
  const startId = target.closest<HTMLElement>("[data-start-student]")?.dataset.startStudent;
  if (startId) void cabinetWork(async (base) => {
    cancelLegacyImport();
    const cabinet = await startStudent(base, startId);
    sessionStorage.removeItem(AUTH_KEY);
    resetOnlineStudent();
    rememberOnlineStudent(cabinet);
    screen = { name: "cabinet", role: "student" };
  });
  const statsPage = target.closest<HTMLElement>("[data-stats-page]")?.dataset.statsPage;
  if (statsPage && screen.name === "cabinet" && /^\d{1,5}$/.test(statsPage)) {
    const view = screen;
    const owner = view.role === "parent" ? selectedStats : studentView;
    if (owner) void cabinetWork(async base => {
      const route = view.role === "parent" ? `account/student?id=${encodeURIComponent(owner.student.id)}&page=${statsPage}`
        : `student/cabinet?page=${statsPage}`;
      const result = await accountRequest<StudentCabinet>(base,view.role,route);
      if (view !== screen || base !== serverBase() || owner !== (view.role === "parent" ? selectedStats : studentView)) return;
      if (!validStudent(result) || result.student.id !== owner.student.id) throw new Error("Проверьте данные кабинета.");
      if (view.role === "parent") selectedStats = result;
      else studentView = result;
    });
  }
  const statsId = target.closest<HTMLElement>("[data-student-stats]")?.dataset.studentStats;
  if (statsId) void cabinetWork(async (base) => {
    selectedStats = await accountRequest<StudentCabinet>(base, "parent", `account/student?id=${encodeURIComponent(statsId)}`);
  });
  const deleteStudentId = target.closest<HTMLElement>("[data-delete-student]")?.dataset.deleteStudent;
  if (deleteStudentId && window.confirm("Удалить профиль ученика и его статистику?")) {
    void cabinetWork(async (base) => {
      await accountRequest(base, "parent", "account/student/delete", { id: deleteStudentId });
      for (const key of localStorage.keys()) {
        if (key.startsWith(libraryKey(base || location.origin, deleteStudentId, true))) localStorage.removeItem(key);
      }
      if (parentView) parentView.students = parentView.students.filter((student) => student.id !== deleteStudentId);
    });
  }
  if (action === "pin-back") leavePinScreen();
  if (action === "pin-clear" && screen.name === "pin") {
    screen = { name: "pin", digits: "", error: "" };
    paint();
  }
  if (action === "pin-clear" && screen.name === "setup") {
    screen = { ...screen, digits: "", error: "" };
    paint();
  }
  if (action === "pin-ok" && screen.name === "pin") void submitPin();
  if (action === "pin-ok" && screen.name === "setup") void submitSetup();
  if (action === "logout") leave(false);
  if (action === "kiosk" && screen.name === "desk") {
    if (!shell.tauri && !shell.pinSet) {
      pinSettings = true;
      pinSettingsError = "";
      paint();
      return;
    }
    if (shell.tauri && !confirm("Этот режим ограничивает окно парты до ввода ПИН. Он не блокирует Windows, другие экраны и завершение процесса. Включить?")) return;
    const enable = shell.tauri ? setKiosk(true, "") : enterBrowserKiosk(document.documentElement);
    void enable.then(() => {
      shell.kiosk = shell.tauri || document.fullscreenElement === document.documentElement;
      paint();
    }).catch((error: unknown) => {
      if (shell.tauri) void loadShell().then(state => {
        if (state.kiosk) { shell.kiosk = true; exitAsk = true; exitTarget = "pin"; paint(); }
      }).catch(() => undefined);
      if (screen.name === "desk") screen.desk.speechNote = String(error);
      paint();
    });
  }
  if (action === "browser-speech" && screen.name === "desk" && activeDesk()) {
    if (window.confirm("Браузер может передавать запись своему сервису распознавания. Для озвучки будет использован только локальный голос. Включить до конца урока?")) {
      stopDesk();
      voice.useBrowserSpeech();
      screen.desk.speechNote = "Выбрана речь браузера. Нажмите сферу для начала записи.";
      paint();
    }
  }
  if (action === "retry-link") void retryLink();
  if (action === "demo-lesson" && !exitAsk && !serverSettings) {
    explicitDemo = true;
    accessGate = "";
    closeActivity();
    voice.setRoute(serverBase(), false, () => hwid);
    const hit = linkGate;
    linkGate = null;
    if (screen.name === "topic" && hit) {
      void beginTopic(hit);
    } else if (screen.name === "desk") {
      screen.desk.voiceTurns.stop("cancel");
      screen.desk.linkDown = false;
      screen.desk.offerDemo = "";
      screen.desk.accessError = "";
      void localReply(screen.desk, "");
    }
  }
  if (action === "pause" && activeDesk()) enterPause("user");
  if (action === "resume") resume();
  if (action === "stay" && !exitBusy) stay();
  if (action === "mute") {
    localStorage.setItem(MUTE_KEY, localStorage.getItem(MUTE_KEY) === "1" ? "0" : "1");
    stopSpeaking();
    paint();
  }
  const profile = target.closest<HTMLElement>("[data-profile]")?.dataset.profile;
  if (profile) {
    if (naming) {
      const name = (document.querySelector("#student-name") as HTMLInputElement | null)?.value.trim() ?? "";
      if (!name) {
        pinError = "Сначала запишите имя.";
        paint();
        return;
      }
      createNamedStudent(name, profile);
      return;
    }
    const picked = profile === "preschool" || profile === "primary" ? "starter" : "confident";
    void openLibrary(profile, picked);
  }
  const student = target.closest<HTMLElement>("[data-student]")?.dataset.student;
  if (student) openStudent(student);
  const removeId = target.closest<HTMLElement>("[data-delete]")?.dataset.delete;
  if (removeId) {
    closeParentGate();
    deleteId = removeId;
    pinAsk = "delete";
    pinError = "";
    paint();
  }
  if (action === "new-student") {
    closeParentGate();
    pinError = "";
    pinAsk = "create";
    paint();
  }
  if (action === "open-reports") {
    closeParentGate();
    pinAsk = "reports";
    pinError = "";
    paint();
  }
  if (action === "pin-cancel") {
    closeParentGate();
    paint();
  }
  if (screen.name === "library" && action === "claim-materials" && shell.pinSet && activeStudent()) {
    closeParentGate();
    pinAsk = "materials";
    paint();
  }
  if (screen.name === "library" && action === "clear-broken" && confirm("Удалить повреждённые записи только этого профиля?")) {
    for (const key of brokenMaterials(libraryScope())) localStorage.removeItem(key);
    paint();
  }
  if (action === "sync-profiles") {
    closeParentGate();
    pinAsk = "sync";
    paint();
  }
  if (action === "server-settings") {
    closeParentGate();
    stopDesk();
    serverDraft = serverBase();
    serverError = "";
    serverSettings = true;
    paint();
  }
  if (action === "server-cancel" && !savingServer) {
    serverSettings = false;
    paint();
  }
  if (action === "attach-source" && screen.name === "desk" && screen.desk.module.outline) {
    const desk = screen.desk;
    stopDesk();
    savePlace();
    screen = { name: "topic", profileId: desk.profileId, level: desk.level, module: desk.module, query: "", notice: "", heading: desk.topic };
    paint();
    return;
  }
  if (action === "homework") {
    stopDesk();
    const student = activeStudent();
    screen = student ? { name: "homework" } : { name: "profile" };
    homeworkAttention = performance.now();
    if (!student) pinError = "Сначала выберите ученика.";
    paint();
  }
  if (action === "homework-report" && !onlineStudent) {
    const student = activeStudent();
    if (!student) {
      homeworkNote = "Сначала выберите ученика на экране «Кто занимается».";
      paint();
      return;
    }
    student.reports.unshift({
      at: Date.now(),
      task: homeworkTask.slice(0, 240),
      struggles: homeworkNote.slice(0, 240),
      summary: `Делали: ${homeworkTask.slice(0, 140) || "задание"}. Где было трудно: ${homeworkNote.slice(0, 180) || "без пометки"}.`,
    });
    students = [student, ...students.filter((item) => item.id !== student.id)];
    pushStudent(serverBase(), hwid, student);
    homeworkNote = "Отчёт сохранён. Родитель откроет его по ПИН.";
    paint();
  }
  const programId = target.closest<HTMLElement>("[data-program]")?.dataset.program;
  if (programId) void downloadProgram(programId);
  const page = target.closest<HTMLButtonElement>("[data-catalog-page]");
  if (page && !page.disabled) {
    catalogPage = Number(page.dataset.catalogPage);
    paint();
    document.querySelector(".program-catalog")?.scrollIntoView({ block: "start" });
  }
  const level = target.closest<HTMLElement>("[data-level]")?.dataset.level as LevelId | undefined;
  if (level && screen.name === "level") void openLibrary(screen.profileId, level);
  const back = target.closest<HTMLElement>("[data-go]")?.dataset.go;
  if (back === "profile") {
    if (!personal && !shell.tauri && !accountRole(serverBase())) { screen = { name: "welcome" }; paint(); return; }
    closeActivity();
    if (accountRole(serverBase()) === "parent") {
      clearParentSession();
      resetOnlineStudent();
    }
    screen = { name: "profile" };
  }
  if (back === "level" && (screen.name === "library" || screen.name === "topic")) {
    screen = { name: "level", profileId: screen.profileId };
  }
  if (back === "library" && screen.name === "topic") {
    void openLibrary(screen.profileId, screen.level);
    return;
  }
  if (back === "library" && screen.name === "homework") {
    closeActivity();
    const student = activeStudent();
    void openLibrary(student?.profileId ?? "primary", "confident");
    return;
  }
  if (back) paint();
  const file = target.closest<HTMLElement>("[data-download]")?.dataset.download;
  if (file) void connectFile(file);
  const openId = target.closest<HTMLElement>("[data-open]")?.dataset.open;
  if (openId && (screen.name === "library" || screen.name === "profile")) {
    const module = modules().find((item) => item.id === openId);
    if (module) openModule(module);
  }
  const topicId = target.closest<HTMLElement>("[data-topic]")?.dataset.topic;
  if (topicId && screen.name === "topic") {
    const hit = listTopics(screen.module).find((item) => item.topic.id === topicId);
    if (hit) void beginTopic(hit);
  }
  const modeButton = target.closest<HTMLElement>("[data-listen-mode]");
  const nextMode = modeButton?.dataset.listenMode;
  if ((nextMode === "hold" || nextMode === "free") && activeDesk()) {
    holding = false;
    localStorage.setItem(LISTEN_MODE_KEY, nextMode);
    voice.setMode(nextMode);
    if (screen.name === "desk") {
      screen.desk.listening = false;
      screen.desk.capturing = false;
      screen.desk.transcribing = false;
      screen.desk.micEnabled = nextMode === "free";
      screen.desk.autoMicBlocked = false;
      autoListen(screen.desk);
      screen.desk.speechNote = nextMode === "hold" ? "Удерживайте сферу и говорите." : "Без рук: говорите, пауза в конце фразы отправит ответ.";
      paint();
    }
    return;
  }
  const answer = target.closest<HTMLButtonElement>("[data-answer]");
  if (answer && !answer.matches(":disabled")) ask(answer.dataset.answer!);
  const chip = target.closest<HTMLElement>("[data-chip]")?.dataset.chip;
  if (chip) ask(chip);
  if (action === "mic" && event.detail === 0 && screen.name === "desk" && activeDesk()) startMicToggle(screen.desk);
});

function interruptPlayback(desk: Desk): void {
  if (voice.mode === "hold" && !desk.listening) { startHold(desk); return; }
  stopSpeaking();
  if (voice.mode === "free") {
    desk.micEnabled = true;
    desk.autoMicBlocked = false;
    desk.quietUntil = 0;
    autoListen(desk);
  }
}

function startMicToggle(desk: Desk): void {
  if (voice.mode === "free") { toggleFreeMic(desk); return; }
  if (desk.listening && !queuedSpeech && !desk.pending) {
    voice.holdEnd();
    desk.listening = false;
    return;
  }
  startHold(desk);
}

function startHold(desk: Desk) {
  stopSpeaking();
  desk.autoMicBlocked = false;
  desk.quietUntil = 0;
  desk.micEnabled = voice.mode === "free";
  desk.listening = true;
  desk.attentionAt = performance.now();
  syncVoice(desk);
  void voice.holdStart(speechHandlers(desk));
}

function toggleFreeMic(desk: Desk): void {
  if (desk.micEnabled || desk.listening) {
    desk.micEnabled = false;
    desk.autoMicBlocked = true;
    voice.stopListen();
    desk.capturing = false;
    desk.transcribing = false;
    desk.listening = false;
    desk.interim = "";
    paint();
    return;
  }
  stopSpeaking();
  desk.autoMicBlocked = false;
  desk.quietUntil = 0;
  desk.micEnabled = voice.mode === "free";
  desk.listening = true;
  desk.attentionAt = performance.now();
  paint();
  void voice.freeStart(speechHandlers(desk));
}

root?.addEventListener("pointerdown", (event) => {
  const target = event.target;
  if (!(target instanceof Element)) return;
  const mic = target.closest<HTMLButtonElement>("[data-action=mic]");
  if (!mic || mic.disabled || holding || screen.name !== "desk" || !activeDesk()) return;
  if (voice.mode === "free") { toggleFreeMic(screen.desk); return; }
  if (screen.desk.listening && !queuedSpeech && !screen.desk.pending) {
    startMicToggle(screen.desk);
    return;
  }
  event.preventDefault();
  holding = true;
  mic.setPointerCapture?.(event.pointerId);
  startHold(screen.desk);
});

function endHold() {
  if (!holding) return;
  holding = false;
  voice.holdEnd();
  if (screen.name === "desk") {
    screen.desk.listening = false;
    paint();
  }
}
window.addEventListener("pointerup", () => { if (!spaceHeld) endHold(); });

function cancelHold(): void {
  if (!holding) return;
  holding = false;
  voice.stopListen();
  if (screen.name === "desk") {
    screen.desk.listening = false;
    screen.desk.interim = "";
    paint();
  }
}

window.addEventListener("pointercancel", cancelHold);
document.addEventListener("lostpointercapture", cancelHold);

root?.addEventListener("submit", (event) => {
  const form = event.target;
  if (!(form instanceof HTMLFormElement)) return;
  event.preventDefault();
  const action = form.dataset.action ?? "";
  if (screen.name === "cabinet" && action.startsWith("account-")) {
    if (accountBusy) return;
    const values = new FormData(form);
    if (action === "account-import-selection" && importPlan) {
      const count = values.getAll("legacy-id").length;
      if (!count || count > importPlan.available) {
        const input = form.querySelector<HTMLInputElement>("[name=legacy-id]");
        input?.setCustomValidity(`Выберите от 1 до ${importPlan.available} профилей.`);
        input?.reportValidity();
        input?.setCustomValidity("");
        return;
      }
    }
    void submitAccount(action, values);
    return;
  }
  if (action === "pin-settings" && pinSettings) {
    const values = new FormData(form);
    const pin = String(values.get("pin") ?? "");
    void (async () => {
      try {
        if (pin !== values.get("confirm")) throw new Error("ПИН и подтверждение не совпали.");
        await changeParentPin(pin, String(values.get("current") ?? ""));
        shell.pinSet = true;
        pinSettings = false;
      } catch (error) {
        pinSettingsError = error instanceof Error ? error.message : String(error);
      }
      paint();
    })();
    return;
  }
  if (action === "fill" && screen.name === "desk" && !screen.desk.pending && form.reportValidity()) {
    ask(String(new FormData(form).get("answer") ?? ""));
    return;
  }
  if (form.dataset.action === "send" && screen.name === "desk") {
    const draft = String(new FormData(form).get("draft") ?? "");
    ask(draft);
  }
  if (action === "practice" && screen.name === "topic" && screen.heading) {
    const from = screen;
    const scope = libraryScope();
    const choice = selectedExcerpt(form);
    const alert = form.querySelector<HTMLElement>("[role=alert]")!;
    if (!choice) { alert.textContent = "Выберите доступный фрагмент."; return; }
    const values = new FormData(form);
    const field = (name:string) => String(values.get(name) ?? "").trim();
    void practiceCard(screen.module, screen.heading, choice.source, choice.topic, field("location"),
      field("goal"), field("question"), field("criterion")).then(card => {
        if (screen !== from || scope !== libraryScope() || !form.isConnected) return;
        install(scope,card);
        openModule(card);
      }).catch(error => { alert.textContent = error.message || "Не удалось создать карточку."; });
    return;
  }
  if (form.dataset.action === "find" && screen.name === "topic") {
    screen.heading = undefined;
    screen.query = String(new FormData(form).get("query") ?? "");
    const hits = searchTopics(screen.module, screen.query);
    if (hits.length === 1 && hits[0]) {
      void beginTopic(hits[0]);
      return;
    }
    screen.notice = hits.length ? "Нашёл несколько тем. Выберите нужную." : "Точного совпадения нет. Выберите тему ниже или сформулируйте иначе.";
    paint();
  }
  if (form.dataset.action === "import" && screen.name === "library") {
    if (!personal && !activeStudent()) { screen.notice = "Сначала выберите профиль ученика для личного файла."; paint(); return; }
    const file = new FormData(form).get("module");
    if (!(file instanceof File) || !file.size) {
      screen.notice = "Выберите файл методички или JSON модуля.";
      paint();
      return;
    }
    const from = screen;
    const owner = activeStudent()?.id;
    const part = Number(new FormData(form).get("start"));
    const base = serverBase();
    importController?.abort();
    const controller = importController = new AbortController();
    void import("../modules/import-file.ts").then(({ moduleFromFile }) => moduleFromFile(file, part, controller.signal))
      .then((module) => {
        if (screen !== from || controller.signal.aborted || serverBase() !== base || activeStudent()?.id !== owner) return;
        install(libraryScope(), module);
        if (screen.name === "library") {
          screen.notice = module.sourceNote;
          paint();
        }
      })
      .catch((error: unknown) => {
        if (screen.name === "library") {
          screen.notice = error instanceof Error ? error.message : "Файл не разобрался.";
          paint();
        }
      });
  }
  if (form.dataset.action === "parent-pin" && pinAsk) void submitParent(form);
  if (form.dataset.action === "homework-photo" && screen.name === "homework" && !homeworkAttempt?.pending) {
    const file = new FormData(form).get("photo");
    if (!(file instanceof File) || !file.size) {
      homeworkNote = "Выберите фото задания.";
      paint();
      return;
    }
    const from = screen;
    const base = serverBase();
    homeworkAttention = performance.now();
    const generation = ++photoGeneration;
    const owner = activeStudent()?.id;
    const draft = homeworkTask;
    const valid = () => generation === photoGeneration && screen === from && serverBase() === base &&
      owner === activeStudent()?.id && !homeworkAttempt?.pending && draft === homeworkTask;
    void cropPhoto(file).then(async image => {
      if (!image || !valid()) return;
      const authorization = await studentAuthorization(base);
      if (!valid()) return;
      const response = await studentFetch(base, `${base}/api/homework/photo`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(authorization ? { Authorization: authorization } : {}) },
        body: JSON.stringify({ image }), signal: AbortSignal.timeout(45_000),
        redirect: "error",
      });
      const body = (await response.json()) as { ok?: boolean; text?: string; message?: string; error?: string };
      if (!valid()) return;
      if (response.status === 403) return showRestriction(body.error || "Доступ ограничен.");
      if (body.ok && typeof body.text === "string" && body.text) {
        homeworkTask = body.text;
        homeworkNote = "Условие прочитано. Скажите, что уже известно, и какой первый шаг.";
      } else homeworkNote = body.error || body.message || "Фото не разобралось. Напечатайте условие.";
      if (screen.name === "homework") paint();
    }).catch(error => {
      if (!valid()) return;
      homeworkNote = error instanceof Error && /4 МБ|12 Мп/.test(error.message) ? error.message : "Сервер не смог прочитать фото. Напечатайте условие.";
      if (screen.name === "homework") paint();
    });
  }
  if (action === "homework-send" && screen.name === "homework" && !homeworkAttempt?.pending) {
    void submitHomework(new FormData(form));
  }
  if (form.dataset.action === "server" && serverSettings && !savingServer) void submitServer(form);
  if (form.dataset.action === "exit-pin" && exitAsk) void submitExit(form);

});

root?.addEventListener("change", (event) => {
  const target = event.target;
  if (!(target instanceof HTMLSelectElement) || target.id !== "grade") return;
  catalogGrade = target.value;
  catalogPage = 0;
  if (!onlineStudent) sessionStorage.setItem("airf-grade", catalogGrade);
  paint();
});

root?.addEventListener("input", (event) => {
  const input = event.target;
  if (input instanceof HTMLTextAreaElement && screen.name === "homework") {
    if (input.name === "task") homeworkTask = input.value;
    if (input.name === "answer") homeworkDraft = input.value;
    homeworkAttention = performance.now();
  }
  if (!(input instanceof HTMLInputElement)) return;
  if (input.id === "draft" && screen.name === "desk") {
    screen.desk.draft = input.value;
    screen.desk.attentionAt = performance.now();
  }

});

let spaceHeld = false;
window.addEventListener("keyup", event => {
  if (event.code === "Space" && spaceHeld) { spaceHeld = false; endHold(); }
});
window.addEventListener("blur", () => { if (spaceHeld) { spaceHeld = false; cancelHold(); } });

document.addEventListener("keydown", (event) => {
  if (document.querySelector(".mode-picker[open]")) return;
  if (event.isComposing || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
  const target = event.target instanceof Element ? event.target : null;
  if (screen.name === "desk" && activeDesk() && !document.querySelector("dialog[open]")) {
    if (target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return;
    if (personal?.speech !== "text" && event.code === "Space" && (!target?.closest("button, a, summary") || target.closest("[data-action=mic]"))) {
      event.preventDefault();
      if (event.repeat || holding) return;
      if (voice.mode === "hold") {
        if (screen.desk.listening && !queuedSpeech && !screen.desk.pending) startMicToggle(screen.desk);
        else { spaceHeld = true; holding = true; startHold(screen.desk); }
      }
      else toggleFreeMic(screen.desk);
      return;
    }
    if (event.code === "KeyR" && !event.repeat && !screen.desk.pending) {
      event.preventDefault();
      const last = [...screen.desk.history].reverse().find(turn => turn.role === "tutor");
      if (last) speak(last.text);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      enterPause("user");
      return;
    }
  }
  if (event.key === "Escape") {
    if (serverSettings) {
      if (!savingServer && !requiresServerChoice()) {
        serverSettings = false;
        paint();
      }
      return;
    }
    if (pinAsk) {
      closeParentGate();
      paint();
      return;
    }
    if (pinSettings) {
      pinSettings = false;
      paint();
      return;
    }
    if (exitAsk) {
      if (!exitBusy) stay();
      return;
    }
    if (screen.name === "pin" || screen.name === "setup") {
      event.preventDefault();
      leavePinScreen();
    }
    return;
  }
  if (exitAsk || pinSettings || (screen.name !== "pin" && screen.name !== "setup")) return;
  if (event.key >= "0" && event.key <= "9") pushDigit(event.key);
  if (event.key === "Backspace") {
    screen.digits = screen.digits.slice(0, -1);
    paint();
  }
});

window.addEventListener("offline", () => {
  if (screen.name === "desk" && !screen.desk.paused) enterPause("link", LOCAL_LINES.link);
});

document.addEventListener("fullscreenchange", () => {
  if (shell.tauri) return;
  shell.kiosk = shell.pinSet && document.fullscreenElement === document.documentElement;
  paint();
});

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) return;
  if (screen.name === "desk" && !screen.desk.paused && !exitAsk && !serverSettings && !screen.desk.linkDown && !screen.desk.offerDemo) {
    enterPause("hidden", LOCAL_LINES.hidden);
  } else stopDesk();
});

window.addEventListener("pagehide", () => {
  stopDesk();
  clearParentSession();
  parentAbort?.abort();
});

window.setInterval(tick, 1000);
if (!localStorage.getItem(QUOTA_KEY)) saveQuota(blankQuota(Date.now()));

async function confirmParentPin(values: FormData): Promise<string> {
  const pin = String(values.get("pin") ?? "");
  if (!shell.tauri && !shell.pinSet) {
    if (pin !== values.get("confirm-pin")) throw new Error("ПИН и подтверждение не совпали.");
    if (!await setParentPin(pin)) throw new Error("Не удалось задать родительский ПИН.");
    shell.pinSet = true;
  } else if (!await checkParentPin(pin)) throw new Error("ПИН родителя не подошёл.");
  return pin;
}

async function submitParent(form: HTMLFormElement): Promise<void> {
  if (parentAbort) return;
  const request = new AbortController();
  parentAbort = request;
  const { signal } = request;
  const values = new FormData(form);
  const intent = pinAsk;
  const base = serverBase();
  try {
    await confirmParentPin(values);
    if (signal.aborted) return;
    if (intent === "materials" && screen.name === "library") {
      const owner = activeStudent();
      if (!owner) throw new Error("Сначала выберите ученика.");
      const count = claimMaterials(libraryScope(), title => confirm(
        `Передать «${title}» ученику ${owner.name} для сервера ${base || location.origin}? Отмена оставит материал без изменений.`));
      screen.notice = `Перенесено материалов — ${count}.`;
    }
    if (intent === "sync") {
      const result = await openParentSession(base, hwid, String(values.get("legacy-pin") ?? ""), String(values.get("enrollment") ?? ""), signal);
      if (signal.aborted) return;
      if (!result.ok) {
        pinError = result.error || "";
        enrollmentRequired = result.enrollmentRequired === true;
        paint();
        return;
      }
      const synced = await syncStudents(base, hwid);
      if (signal.aborted) return;
      students = synced;
    }
    closeParentGate();
    if (intent === "create") naming = true;
    if (intent === "delete" && deleteId) {
      for (const key of localStorage.keys()) {
        if (key.startsWith(libraryKey(base || location.origin, hwid + "/" + deleteId, false))) localStorage.removeItem(key);
      }
      removeStudent(base, hwid, deleteId);
      students = readStudents(base, hwid);
      if (studentId === deleteId) {
        studentId = "";
        sessionStorage.removeItem("airf-student");
      }
      deleteId = "";
    }
    if (intent === "reports") screen = { name: "reports" };
    paint();
  } catch (error) {
    if (signal.aborted) return;
    pinError = error instanceof Error ? error.message : "Проверка ПИН не удалась.";
    paint();
  } finally {
    if (parentAbort === request) parentAbort = null;
  }
}

async function submitServer(form: HTMLFormElement): Promise<void> {
  const values = new FormData(form);
  serverDraft = String(values.get("server") ?? "");
  const url = normalizeServerUrl(serverDraft);
  if (url === null) {
    serverError = "Укажите HTTPS-адрес сервера. HTTP разрешён для localhost и 127.0.0.1.";
    paint();
    return;
  }
  savingServer = true;
  serverError = "";
  paint();
  try {
    const pin = !shell.tauri && !shell.pinSet ? await confirmParentPin(values) : String(values.get("pin") ?? "");
    await saveServerUrl(url, pin);
    const previous = serverBase();
    if (shell.tauri) {
      shell = await loadShell();
      if (!shell.serverChosen || shell.serverUrl !== url) throw new Error("Сервер не подтверждён.");
      hwid = shell.hwid;
    } else {
      shell.serverUrl = url;
      shell.serverChosen = true;
    }
    const base = serverBase();
    if (base !== previous) {
      clearParentSession();
      students = readStudents(base, hwid);
      studentId = "";
      naming = false;
      sessionStorage.removeItem("airf-student");
      if (previous || !shell.tauri) await clearAccount(previous);
      resetOnlineStudent();
    }
    health = await fetchHealth(base);
    voice.setRoute(base, Boolean(health?.speechReady), () => hwid);
    serverSettings = false;
    if (health?.ok && (linkGate || (screen.name === "desk" && (screen.desk.linkDown || screen.desk.offerDemo)))) {
      await retryLink();
    }
  } catch (error) {
    serverError = error instanceof Error ? error.message : String(error);
  } finally {
    savingServer = false;
    paint();
  }
}

async function submitHomework(values: FormData): Promise<void> {
  const base = serverBase();
  const task = String(values.get("task") ?? "").trim();
  const answer = String(values.get("answer") ?? "").trim();
  if (!homeworkAttempt || homeworkAttempt.task !== task || homeworkAttempt.answer !== answer) {
    homeworkAttempt = { id: crypto.randomUUID(), task, answer, pending: false };
  }
  const attempt = homeworkAttempt;
  homeworkTask = task;
  homeworkDraft = answer;
  homeworkAttention = performance.now();
  attempt.pending = true;
  paint();
  try {
    const authorization = await studentAuthorization(base);
    if (homeworkAttempt !== attempt || base !== serverBase()) return;
    const response = await studentFetch(base, `${base}/api/homework/turn`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(authorization ? { Authorization: authorization } : {}) },
      body: JSON.stringify({ task, userText: answer, attemptId: attempt.id }),
      redirect: "error",
      signal: AbortSignal.timeout(105_000),
    });
    const body = (await response.json()) as { say?: string; error?: string; status?: string };
    if (homeworkAttempt !== attempt || base !== serverBase()) return;
    if (!body || (response.ok ? typeof body.say !== "string" || !body.say.trim() || body.say.length > 1800 :
      typeof body.error !== "string" || body.error.length > 2000)) throw new Error("invalid homework response");
    if (response.status === 403) return await showRestriction(body.error!);
    homeworkNote = response.ok ? body.say! : body.error!;
    if (response.ok && body.status === "succeeded") homeworkDraft = "";
    if (response.ok || (response.status === 502 && body.status === "failed")) homeworkAttempt = undefined;
    if (body.status === "unknown") homeworkNote += " Для новой попытки измените ответ или условие.";
  } catch (error) {
    if (homeworkAttempt === attempt) {
      homeworkNote = error instanceof AccountRequestError ? error.message : "Сервер продлёнки не ответил. Повторите отправку.";
    }
  } finally {
    attempt.pending = false;
    if (screen.name === "homework") paint();
  }
}

async function submitExit(form: HTMLFormElement): Promise<void> {
  if (exitBusy) return;
  exitBusy = true;
  try {
    const values = new FormData(form);
    const pin = String(values.get("pin") ?? "");
    if (shell.tauri) await setKiosk(false, pin);
    else {
      if (!await checkParentPin(pin)) throw new Error("ПИН родителя не подошёл.");
      if (document.fullscreenElement === document.documentElement) await document.exitFullscreen();
    }
    exitAsk = false;
    shell.kiosk = false;
    await finishLeave();
  } catch (error) {
    exitError = error instanceof Error ? error.message : String(error);
    paint();
  } finally {
    exitBusy = false;
  }
}

function createNamedStudent(name: string, profileId: string): void {
  const student: StudentProfile = {
    id: crypto.randomUUID().replace(/-/g, "").slice(0, 16),
    name,
    profileId,
    grade: catalogGrade === "all" ? "" : catalogGrade,
    modules: [],
    place: null,
    history: [],
    reports: [],
    updatedAt: Date.now(),
  };
  const saved = pushStudent(serverBase(), hwid, student);
  students = [saved, ...students.filter((item) => item.id !== saved.id)];
  studentId = saved.id;
  sessionStorage.setItem("airf-student", saved.id);
  naming = false;
  screen = { name: "level", profileId };
  paint();
}

function openStudent(id: string): void {
  const student = students.find((item) => item.id === id);
  if (!student) return;
  studentId = id;
  sessionStorage.setItem("airf-student", id);
  catalogGrade = initialCatalogGrade(student.grade, student.profileId);
  catalogPage = 0;
  const installed = student.place ? modules().find((item) => item.id === student.place?.moduleId) : undefined;
  const hit = installed && student.place ? listTopics(installed).find((item) => item.topic.id === student.place?.topicId) : undefined;
  if (installed && hit) {
    screen = { name: "topic", profileId: student.profileId, level: student.place?.level ?? "confident", module: installed, query: "", notice: "" };
    void beginTopic(hit);
    return;
  }
  void openLibrary(student.profileId, "confident", "Какую тему проходим? Скачайте программу или откройте свою методичку.");
}

async function downloadProgram(id: string, open = true): Promise<void> {
  if (personal) return;
  const row = programRows.find((item) => item.id === id);
  if (programRequest || row?.access !== "download" || (screen.name !== "library" && screen.name !== "profile")) return;
  const from = screen;
  const base = serverBase();
  const request = { from, base, controller: new AbortController() };
  programRequest = request;
  catalogNotice = "Разбираю темы программы. Сервер кэширует извлечённый текст на 30 минут.";
  paint();
  try {
    const response = await fetch(`${base}/api/modules/parse`, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.any([request.controller.signal, AbortSignal.timeout(75000)]),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: row.url,
        id: row.id,
        title: `${row.subject}, ${row.level}`,
        level: row.level,
        subject: row.subject,
        pageUrl: row.pageUrl,
      }),
    });
    const body = (await response.json()) as { module?: EduModule; error?: string };
    if (screen !== from || serverBase() !== base) return;
    if (!response.ok || !body.module || !isEduModule(body.module)) {
      catalogNotice = body.error || (response.ok
        ? "Сервер вернул программу в неподдерживаемом формате. Обновите страницу и повторите загрузку."
        : "Программу разобрать не удалось.");
      return;
    }
    const previous = modules().find(item => item.id === body.module?.id);
    if (previous && previous.revision !== body.module.revision) {
      body.module.id += "-" + body.module.revision?.slice(0,12);
      body.module.title += " (новая редакция)";
    }
    install(libraryScope(), body.module);
    const student = activeStudent();
    if (student && !onlineStudent && !student.modules.includes(body.module.id)) {
      student.modules.unshift(body.module.id);
      pushStudent(serverBase(), hwid, student);
    }
    programRequest = undefined;
    catalogNotice = "";
    if (open) openModule(body.module);
    return;
  } catch {
    if (!request.controller.signal.aborted && screen === from && serverBase() === base) {
      catalogNotice = "Официальный сайт или сервер не ответили.";
    }
  } finally {
    if (programRequest === request) {
      programRequest = undefined;
      paint();
    }
  }
}

function closeSessionView() {
  stopDesk();
  resetOnlineStudent();
  cancelLegacyImport();
  sessionStorage.removeItem(AUTH_KEY);
  screen = { name: "cabinet", role: "parent" };
  cabinetMessage = "Сеанс завершён. Войдите заново.";
  paint();
}
window.addEventListener("account-closed", closeSessionView);
let lastInput = Date.now();
for (const event of ["pointerdown", "keydown"]) window.addEventListener(event, () => { lastInput = Date.now(); });
window.setInterval(() => {
  if (accountRole(serverBase()) === "parent" && Date.now() - lastInput >= 10 * 60000) {
    void clearAccount().catch(() => undefined);
    closeSessionView();
  }
}, 5000);

async function boot(): Promise<void> {
  shell = await loadShell();
  if (!await initializeMode()) return;
  if (!personal && import.meta.env.PROD && !shell.tauri) watchClientVersion(import.meta.env.BASE_URL, __BUILD_ID__, () => clientMayReload({
    queuedSpeech,
    screen: screen.name,
    accountRole: accountRole(serverBase()) ?? "",
    formPending: Boolean(pinAsk || naming || serverSettings || pinSettings || exitAsk || recovery || accountBusy),
  }));
  if (shell.kiosk) {
    exitAsk = true;
    exitTarget = "pin";
  }
  void onKioskCloseRequested(() => {
    if (shell.kiosk && !exitAsk) leave(false);
  }).catch(() => undefined);
  if (!shell.tauri) screen = personal ? { name:"profile" } : { name: "welcome" };
  if (shell.hwid) hwid = shell.hwid;
  if (shell.tauri && !shell.pinSet) screen = { name: "setup", digits: "", confirm: "", error: "", stage: "enter" };
  students = personal ? [] : readStudents(serverBase(), hwid, true);
  studentId = sessionStorage.getItem("airf-student") ?? "";
  if (!students.some(item => item.id === studentId)) studentId = "";
  voice.setRoute(serverBase(), false, () => hwid);
  if (requiresServerChoice() || (shell.tauri && !shell.pinSet)) {
    if (!shell.tauri) serverError = "Прежний адрес больше не разрешён. Выберите получателя данных.";
    paint();
    return;
  }
  if (!personal && !shell.kiosk && (!shell.tauri || screen.name === "profile")) {
    if (!await openRememberedCabinet() && selectable) openCabinet("parent");
  }
  paint();
  const bootBase = serverBase();
  const initialHealth = await fetchHealth(bootBase);
  if (bootBase !== serverBase() || screen.name === "desk") return;
  health = initialHealth;
  voice.setRoute(serverBase(), Boolean(health?.speechReady), () => hwid);
  const student = activeStudent();
  catalogGrade = initialCatalogGrade(student?.grade ?? sessionStorage.getItem("airf-grade") ?? "", student?.profileId);
  ensureCatalog();
  if (screen.name !== "cabinet") paint();
}

async function openRememberedCabinet(): Promise<boolean> {
  const initial = screen;
  try {
    const role = await restoreAccount(serverBase());
    if (!role || screen !== initial) return false;
    openCabinet(role);
    return true;
  } catch (error) {
    if (screen !== initial || initial.name === "pin") return false;
    screen = { name: "cabinet", role: "parent" };
    cabinetMessage = error instanceof Error ? error.message : "Не удалось восстановить сеанс.";
    paint();
    return true;
  }
}

void boot().catch(() => {
  if (root) root.textContent = "Не удалось открыть настройки парты. Перезапустите приложение.";
});
