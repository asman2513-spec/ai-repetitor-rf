// Accessing the Storage property itself can throw in a restricted webview.
export function storage(kind: "localStorage" | "sessionStorage") {
  const pending = new Map<string, string | null>();
  let failed = false;
  function warn() {
    failed = true;
    if (typeof document === "undefined" || !document.body || document.getElementById("storage-lost")) return;
    const note = document.createElement("p");
    note.id = "storage-lost";
    note.className = "error";
    note.setAttribute("role", "alert");
    note.textContent = "Хранилище недоступно или заполнено. Изменения могут исчезнуть при закрытии окна. Освободите место или разрешите хранение данных.";
    document.body.prepend(note);
  }
  return {
    get failed() { return failed; },
    keys() {
      const all = new Set(pending.keys());
      try { for (const key of Object.keys(globalThis[kind])) all.add(key); } catch { warn(); }
      return [...all].filter(key => pending.get(key) !== null);
    },
    getItem(key: string) {
      if (pending.has(key)) return pending.get(key) ?? null;
      try { return globalThis[kind].getItem(key); } catch { warn(); return null; }
    },
    setItem(key: string, value: string) {
      try { globalThis[kind].setItem(key, value); pending.delete(key); return true; }
      catch { warn(); pending.set(key, value); return false; }
    },
    removeItem(key: string) {
      try { globalThis[kind].removeItem(key); pending.delete(key); return true; }
      catch { warn(); pending.set(key, null); return false; }
    },
    required(key: string, value: string) {
      try { globalThis[kind].setItem(key, value); pending.delete(key); }
      catch { warn(); throw new Error("Не удалось сохранить защищённые настройки."); }
    },
  };
}

export const local = storage("localStorage");
export const tab = storage("sessionStorage");
