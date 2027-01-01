import { invoke, isTauri } from "./shell.ts";

export const CLOUD = "https://ai-repetitor.83-217-214-6.sslip.io";
export const PRIVATE = "own:";
const key = "airf-mode-v1";
export interface Personal {
  base: string; model: string; token: string;
  speech: "text" | "browser" | "local" | "yandex";
  whisper: string; piper: string; yandex: string; folder: string;
}
export function allowsChoice(desktop: boolean, flag: string | undefined, host: string) {
  return desktop || (flag === "true" && !official(host));
}
function official(host: string) {
  const name = host.toLowerCase().replace(/\.+$/, "");
  return [new URL(CLOUD).hostname, new URL("https://ai-репетитор.рф").hostname,
    new URL("https://аи-репетитор.рф").hostname, "83.217.214.6"].some(h => name === h || name.endsWith("." + h));
}
export const selectable = allowsChoice(isTauri(), import.meta.env?.VITE_ALLOW_OWN_KEYS, globalThis.location?.hostname ?? "");
export let personal: Personal | undefined;
export function endpoint(value: string, local = false) {
  let url: URL;
  try { url = new URL(value); } catch { throw Error("Неверный адрес API."); }
  const loop = ["localhost","127.0.0.1","[::1]"].includes(url.hostname);
  if (/[?#\\]/.test(value) || official(url.hostname) || url.username || url.password || url.search || url.hash ||
      (local && !loop) || !(url.protocol === "https:" || loop && url.protocol === "http:")) throw Error();
  return url.href.replace(/\/$/, "");
}
export function validate(p: Personal): Personal {
  if (!p.model || !p.token || !/^[!-~]+$/.test(p.token) || !["text","browser","local","yandex"].includes(p.speech)) throw Error();
  p.base = endpoint(p.base);
  if (p.speech === "local") {
    p.whisper = endpoint(p.whisper,true);
    p.piper = endpoint(p.piper,true);
  } else p.whisper = p.piper = "";
  if (p.speech === "yandex") {
    if (!p.yandex || !p.folder || !/^[!-~]+$/.test(p.yandex) || !/^[\w-]+$/.test(p.folder)) throw Error();
  } else p.yandex = p.folder = "";
  return p;
}

export async function saveMode(value: Personal | "cloud" | null) {
  const data = value && JSON.stringify(value === "cloud" ? value : validate(value));
  if (isTauri()) await invoke("save_mode", { data });
  else if (data) sessionStorage.setItem(key,data);
  else sessionStorage.removeItem(key);
}
export async function readMode(): Promise<Personal | "cloud" | null> {
  const data = isTauri() ? await invoke<string | null>("load_mode") : sessionStorage.getItem(key);
  if (!data) return null;
  const value = JSON.parse(data);
  return value === "cloud" ? value : validate(value);
}

export async function initializeMode() {
  if (!selectable) return true;
  const saved = await readMode().catch(() => null);
  if (!saved) { chooseMode(false); return false; }
  personal = saved === "cloud" ? undefined : saved;
  return true;
}

export function chooseMode(settings: boolean) {
  const box = document.createElement("dialog");
  box.className = "paper mode-picker";
  box.setAttribute("aria-label","Режим работы");
  box.innerHTML = `<p class="eyebrow">AI Репетитор.РФ</p><h1>Как будем заниматься?</h1>
    <button class="btn" id="cloud">Войти в AI Репетитор</button>
    <p>Рекомендуем · Семейный кабинет, 5 минут бесплатно каждые 24 часа и заявка на подписку.</p>
    <button class="btn ghost" id="personal">Свои ключи</button>
    <p>Бесплатно для личного использования. Провайдеры могут брать плату за ИИ и речь.</p>
    <form method="dialog" hidden autocomplete="off">
      <p>Тема и диалог уйдут выбранному провайдеру. Проверьте адрес перед вводом ключа.</p>
      <label>Базовый URL API<input type="url" required name="base" value="https://api.deepseek.com"></label>
      <label>Модель<input name="model" required value="deepseek-flash"></label>
      <label>Ключ DeepSeek или совместимого API<input name="token" type="password" autocomplete="new-password" required></label>
      <label>Речь<select name="speech"><option value="text">Только текст</option><option value="browser">Речь браузера</option><option value="local">Локально · Whisper и Piper</option><option value="yandex">Yandex SpeechKit</option></select></label>
      <p>Браузер может передавать звук своей службе распознавания. В режиме «Только текст» микрофон выключен.</p>
      <div hidden id="local"><label>Whisper URL<input name="whisper" value="http://127.0.0.1:8791"></label>
      <label>Piper URL<input name="piper" value="http://127.0.0.1:8792"></label></div>
      <div hidden id="yandex"><label>Ключ SpeechKit<input name="yandex" type="password" autocomplete="new-password"></label>
      <label>Folder ID<input name="folder"></label></div>
      <p>${isTauri() ? "Ключи сохраняются на устройстве." : "Ключи доступны скриптам этого сайта до закрытия вкладки. Используйте только доверенную сборку."}</p>
      <button class="btn">Сохранить и начать</button>
    </form>
    ${personal ? "<p>При смене режима ключи удалятся. Для изменения введите их заново.</p><button class='btn ghost' id='clear'>Очистить ключи</button>" : ""}
    <p role="alert"></p>${settings ? '<button class="btn back" id="cancel">Назад</button>' : ""}`;
  document.body.append(box);
  const form = box.querySelector("form")!;
  const speech = form.querySelector("select")!;
  speech.onchange = () => {
    for (const id of ["local","yandex"]) form.querySelector<HTMLElement>("#"+id)!.hidden = speech.value !== id;
  };
  if (personal) {
    for (const field of ["base","model","speech","whisper","piper","folder"] as const)
      if (personal[field]) (form.elements.namedItem(field) as HTMLInputElement).value = personal[field];
    speech.dispatchEvent(new Event("change"));
    form.hidden = false;
  }
  let busy = false;
  async function commit(value: Personal | "cloud" | null) {
    if (busy) return;
    busy = true;
    try {
      await saveMode(value);
      form.reset();
      location.reload();
    } catch {
      busy = false;
      box.querySelector('[role="alert"]')!.textContent = "Проверьте адреса, ключи и доступ к хранилищу. Разрешены HTTPS и локальный HTTP.";
    }
  }
  box.querySelector("#personal")!.addEventListener("click", () => { form.hidden = false; form.querySelector("input")!.focus(); });
  box.querySelector("#cloud")!.addEventListener("click", () => void commit("cloud"));
  box.querySelector("#clear")?.addEventListener("click", () => void commit(null));
  box.querySelector("#cancel")?.addEventListener("click", () => box.close());
  box.oncancel = e => { if (!settings || busy) e.preventDefault(); };
  box.onclose = () => box.remove();
  form.onsubmit = event => {
    event.preventDefault();
    void commit(Object.fromEntries(Array.from(new FormData(form), ([k,v]) => [k,String(v).trim()])) as unknown as Personal);
  };
  box.showModal();
}
