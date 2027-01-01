import { readFileSync, writeFileSync, existsSync, statSync } from "node:fs";
import { AccountError } from "./accounts.mjs";
import { transaction } from "./database.mjs";

export const isAccountStudentId = id => /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);

export function createProfiles(file, deviceId, db) {
  const snapshot = db.prepare("SELECT * FROM legacy_profiles WHERE device=? ORDER BY id");
  const lookup = db.prepare("SELECT * FROM legacy_profiles WHERE device=? AND id=?");
  const write = db.prepare("INSERT OR REPLACE INTO legacy_profiles VALUES(?,?,?,?)");
  const list = hwid => snapshot.all(deviceId(hwid)).filter(x => x.payload).map(x => ({ ...JSON.parse(x.payload), revision: x.revision }));
  if (existsSync(file) && !db.prepare("SELECT 1 FROM legacy_imported WHERE source='profiles'").get()) {
    try {
      if (statSync(file).size > 32_000_000) throw new Error();
      const { devices } = JSON.parse(readFileSync(file, "utf8"));
      if (!devices || typeof devices !== "object" || Array.isArray(devices)) throw new Error();
      transaction(db, () => {
        for (const [device, profiles] of Object.entries(devices)) {
          if (!Array.isArray(profiles) || profiles.length > 200) throw new Error();
          for (const item of profiles) {
            if (isAccountStudentId(item?.id)) continue;
            if (typeof item?.id !== "string" || !item.id || !item.name || lookup.get(device, item.id)) throw new Error();
            write.run(device, item.id, 1, JSON.stringify(item));
          }
        }
        db.prepare("INSERT INTO legacy_imported VALUES ('profiles', ?)").run(Date.now());
      });
    } catch {
      try {
        if (statSync(file).size <= 32_000_000)
          writeFileSync(file + ".recovery", readFileSync(file), { flag: "wx", mode: 0o600, flush: true });
      } catch { /* the original is always preserved */ }
      throw new Error("Старые профили повреждены. Восстановите profiles.json из резервной копии.");
    }
  }

  function change(hwid, id, revision, profile) {
    if (isAccountStudentId(id) || !id || id.length > 64) throw new AccountError(400,"Недопустимый профиль.");
    const device = deviceId(hwid);
    return transaction(db, () => {
      const row = lookup.get(device, id);
      if (row && (!row.payload || row.revision !== revision))
        throw new AccountError(409, "Профиль удалён или изменён. Выберите серверную копию или создайте новый профиль.");
      if (!row && db.prepare("SELECT count(*) n FROM legacy_profiles WHERE device=?").get(device).n >= 200)
        throw new AccountError(422,"Лимит старых профилей.");
      const next = { ...profile, revision: (row?.revision ?? 0)+1, updatedAt: Date.now() };
      write.run(device,id,next.revision,profile ? JSON.stringify(next) : null);
      return next;
    });
  }
  return {
    list,
    deleted: hwid => snapshot.all(deviceId(hwid)).filter(x => !x.payload).map(x => x.id),
    save: (hwid, profile) => change(hwid,profile.id,profile.revision,profile),
    remove(hwid, id, revision) { change(hwid,id,revision,null); return list(hwid); },
  };
}
