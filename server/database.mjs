import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const directory = new URL("./migrations/", import.meta.url);
export const migrations = readdirSync(directory).filter(name => name.endsWith(".sql")).sort();

export function transaction(db, work) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function openDatabase(file) {
  if (file !== ":memory:") mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(file);
  try {
    db.exec("PRAGMA busy_timeout = 150; PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL");
    transaction(db, () => {
      db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY)");
      if (!db.prepare("PRAGMA table_info(schema_migrations)").all().some(row => row.name === "digest")) {
        db.exec("ALTER TABLE schema_migrations ADD COLUMN digest TEXT");
      }
      const applied = db.prepare("SELECT version,digest FROM schema_migrations ORDER BY version").all();
      if (applied.some((row, i) => row.version !== migrations[i])) throw new Error("Неизвестная версия базы или пропуск миграции");
      for (const [i, version] of migrations.entries()) {
        if (!version.startsWith(String(i + 1).padStart(3, "0") + "-")) throw new Error("Неверная последовательность миграций");
        const sql = readFileSync(new URL(version, directory), "utf8").replaceAll("\r\n", "\n");
        const hash = createHash("sha256").update(sql).digest("hex");
        if (applied[i]) {
          if (applied[i].digest === null && i < 6) db.prepare("UPDATE schema_migrations SET digest=? WHERE version=?").run(hash, version);
          else if (applied[i].digest !== hash) throw new Error("Миграция была изменена");
        } else {
          db.exec(sql);
          db.prepare("INSERT INTO schema_migrations VALUES (?, ?)").run(version, hash);
        }
      }
    });
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
