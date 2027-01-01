import { local as localStorage } from "./storage.ts";
import { normalizeServerUrl, webServers } from "../lesson/link.ts";

const SERVER_KEY = "airf-parent-server";
const PIN_KEY = "airf-parent-pin";
const ROUNDS = 300_000;

export interface ShellInfo {
  tauri: boolean;
  kiosk: boolean;
  pinSet: boolean;
  serverUrl: string;
  serverChosen: boolean;
  hwid: string;
  servers?: string[];
}

interface WebPin {
  salt: string;
  hash: string;
  rounds: number;
  failed: number;
  retryAt: number;
}

type ShellBridge = {
  core: { invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> };
  event: { listen(name: string, callback: () => void): Promise<() => void> };
};

function bridge(): ShellBridge {
  return (window as unknown as { __TAURI__: ShellBridge }).__TAURI__;
}

export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const call = bridge().core.invoke;
  try {
    return await call<T>(command, args);
  } catch (error) {
    throw new Error(String(error));
  }
}

export async function loadShell(): Promise<ShellInfo> {
  if (!isTauri()) {
    const url = localStorage.getItem(SERVER_KEY);
    const servers = webServers(import.meta.env?.VITE_API_ORIGINS);
    return {
      tauri: false,
      kiosk: false,
      pinSet: localStorage.getItem(PIN_KEY) !== null,
      serverUrl: url ?? "",
      serverChosen: url !== null && (!url || servers.includes(url)),
      servers,
      hwid: "",
    };
  }
  const state = await invoke<Omit<ShellInfo, "tauri">>("shell_state");
  return { ...state, tauri: true };
}

export async function onKioskCloseRequested(callback: () => void): Promise<void> {
  if (!isTauri()) return;
  const { listen } = bridge().event;
  await listen("kiosk-exit-requested", callback);
}

export async function saveServerUrl(url: string, pin: string): Promise<void> {
  const normalized = normalizeServerUrl(url);
  if (normalized === null) throw new Error("Укажите HTTPS-адрес сервера. HTTP разрешён для localhost и 127.0.0.1.");
  if (isTauri()) {
    await invoke("set_server_url", { url: normalized, pin });
  } else {
    if (normalized && !webServers(import.meta.env?.VITE_API_ORIGINS).includes(normalized))
      throw new Error("Сервер отсутствует в списке адресов этой сборки.");
    if (!await checkParentPin(pin)) throw new Error("ПИН родителя не подошёл.");
    localStorage.required(SERVER_KEY, normalized);
  }
}

function readWebPin(): WebPin | null {
  const saved = localStorage.getItem(PIN_KEY);
  if (localStorage.failed) throw new Error("Для проверки ПИН нужно доступное хранилище.");
  if (saved === null) return null;
  if (saved.startsWith("{")) {
    const data = JSON.parse(saved);
    if (data?.rounds !== ROUNDS || typeof data.salt !== "string" || !/^[0-9a-f]{64}$/.test(data.hash)
        || !Number.isSafeInteger(data.failed) || !Number.isSafeInteger(data.retryAt)) throw new Error("Повреждены настройки ПИН.");
    return data;
  }
  const [salt, hash] = saved.split(":");
  return { salt, hash, rounds: 0, failed: 0, retryAt: 0 };
}

async function webPinHash(pin: string, salt: string, rounds: number): Promise<string> {
  const encoder = new TextEncoder();
  const bytes = rounds === 0
    ? await crypto.subtle.digest("SHA-256", encoder.encode(`${salt}:${pin}`))
    : await crypto.subtle.deriveBits({ name: "PBKDF2", salt: encoder.encode(salt), iterations: rounds, hash: "SHA-256" },
      await crypto.subtle.importKey("raw", encoder.encode(pin), "PBKDF2", false, ["deriveBits"]), 256);
  return Array.from(new Uint8Array(bytes), (part) => part.toString(16).padStart(2, "0")).join("");
}

async function saveWebPin(pin: string): Promise<void> {
  const salt = crypto.randomUUID();
  const hash = await webPinHash(pin, salt, ROUNDS);
  localStorage.required(PIN_KEY, JSON.stringify({ salt, hash, rounds: ROUNDS, failed: 0, retryAt: 0 }));
}

function cooldown(retryAt: number): void {
  const seconds = Math.ceil((retryAt - Date.now()) / 1000);
  if (seconds > 0) throw new Error(`Слишком много попыток. Повторите через ${seconds} с.`);
}

async function verifyWebPin(pin: string, saved: WebPin): Promise<boolean> {
  cooldown(saved.retryAt);
  if (/^\d{4}$/.test(pin) && await webPinHash(pin, saved.salt, saved.rounds) === saved.hash) {
    if (saved.rounds === 0) await saveWebPin(pin);
    else if (saved.failed) localStorage.required(PIN_KEY, JSON.stringify({ ...saved, failed: 0, retryAt: 0 }));
    return true;
  }
  saved.failed += 1;
  if (saved.failed >= 5) saved.retryAt = Date.now() + Math.min(300_000, 30_000 * 2 ** Math.min(saved.failed - 5, 4));
  localStorage.required(PIN_KEY, JSON.stringify(saved));
  cooldown(saved.retryAt);
  return false;
}

let pinQueue = Promise.resolve();
async function withPinLock<T>(work: () => Promise<T>): Promise<T> {
  if (navigator.locks) return await navigator.locks.request(PIN_KEY, work);
  const next = pinQueue.then(work);
  pinQueue = next.then(() => undefined, () => undefined);
  return next;
}

export async function checkParentPin(pin: string): Promise<boolean> {
  if (isTauri()) return invoke<boolean>("check_pin", { pin });
  return withPinLock(async () => {
    const saved = readWebPin();
    return saved ? verifyWebPin(pin, saved) : false;
  });
}

export async function changeParentPin(pin: string, current: string): Promise<void> {
  if (!/^\d{4}$/.test(pin)) throw new Error("ПИН — четыре цифры.");
  if (isTauri()) return invoke("set_pin", { pin, current });
  await withPinLock(async () => {
    const saved = readWebPin();
    if (saved && !await verifyWebPin(current, saved)) throw new Error("Текущий ПИН не подошёл.");
    await saveWebPin(pin);
  });
}

export async function setParentPin(pin: string): Promise<boolean> {
  try {
    await changeParentPin(pin, "");
    return true;
  } catch {
    return false;
  }
}

export async function enterBrowserKiosk(root: Pick<HTMLElement, "requestFullscreen">): Promise<void> {
  if (!readWebPin()?.hash) throw new Error("Сначала задайте родительский ПИН.");
  if (!root.requestFullscreen) throw new Error("Браузер не поддерживает полноэкранный режим.");
  await root.requestFullscreen();
}

export async function setKiosk(on: boolean, pin: string): Promise<void> {
  await invoke("set_kiosk", { on, pin });
}
