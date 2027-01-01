import { local } from "./storage.ts";
import { isEduModule, type EduModule } from "../modules/schema.ts";

export function libraryKey(origin: string, owner: string, account: boolean) {
  return "airf-library-v2:" + JSON.stringify([origin, account ? "student" : "local", owner]) + ":";
}

export function library(scope: string): EduModule[] {
  const result: EduModule[] = [];
  for (const key of local.keys()) {
    if (!key.startsWith(scope)) continue;
    try {
      const row = JSON.parse(local.getItem(key) ?? "null");
      if (row && Number.isFinite(row.until) && row.until <= Date.now()) local.removeItem(key);
      else if (Number.isFinite(row?.until) && isEduModule(row?.module) && key === scope + row.module.id) result.push(row.module);
    } catch { /* isolate damaged records */ }
  }
  return result;
}

export function install(scope: string, item: EduModule) {
  if (!isEduModule(item)) throw new Error("Проверьте поля и размер модуля.");
  const previous = library(scope).find(x => x.id === item.id);
  if (previous && JSON.stringify(previous) !== JSON.stringify(item))
    throw new Error("Этот идентификатор уже занят. Удалите прежний модуль или измените идентификатор.");
  if (!previous && local.getItem(scope + item.id)) throw new Error("Сначала удалите повреждённую запись модуля.");
  const saved = local.setItem(scope + item.id, JSON.stringify({ module: item, until: Date.now() + 90 * 86400000 }));
  if (!saved) throw new Error("Модуль доступен до закрытия страницы. Освободите место для постоянного хранения.");
}

const legacyKey = "airf-modules-v1";
export const hasLegacy = () => local.getItem(legacyKey) !== null;

// Called after local parent authentication. Never publish a list of titles
// outside the decision dialog and never infer an owner from the active tab.
export function claimMaterials(scope: string, choose: (title: string) => boolean) {
  const snapshot = local.getItem(legacyKey);
  if (!snapshot) return 0;
  let rows: unknown;
  try { rows = JSON.parse(snapshot); } catch { rows = null; }
  if (!Array.isArray(rows) || rows.length > 200) throw new Error("Старая библиотека повреждена. Исходная запись сохранена.");
  let count = 0;
  const keep: unknown[] = [];
  for (const row of rows) {
    if (!isEduModule(row) || !choose(row.title)) { keep.push(row); continue; }
    install(scope,row);
    count++;
  }
  if (local.getItem(legacyKey) !== snapshot) throw new Error("Библиотека изменилась в другом окне.");
  if (keep.length) local.required(legacyKey,JSON.stringify(keep));
  else local.removeItem(legacyKey);
  return count;
}

export function brokenMaterials(scope: string) {
  return local.keys().filter(key => {
    if (!key.startsWith(scope)) return false;
    try {
      const row = JSON.parse(local.getItem(key) ?? "null");
      return !Number.isFinite(row?.until) || !isEduModule(row?.module) || key !== scope + row.module.id;
    } catch { return true; }
  });
}
