import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { migrate } from "./migrate.js";
import { seed } from "./seed.js";

/**
 * Local Bun storage with the same async interface as the D1 adapter,
 * so the API layer runs unchanged on the server and on Cloudflare.
 */
function wrapDatabase(raw) {
  return {
    async exec(sql) {
      raw.exec(sql);
    },
    query(sql) {
      const stmt = raw.query(sql);
      return {
        async all(...params) {
          return stmt.all(...params);
        },
        async get(...params) {
          return stmt.get(...params) ?? null;
        },
        async run(...params) {
          const info = stmt.run(...params);
          return { lastInsertRowid: Number(info.lastInsertRowid ?? 0), changes: Number(info.changes ?? 0) };
        },
      };
    },
  };
}

export async function openDb(file = process.env.DB_FILE || join(import.meta.dir, "..", "data", "daftarkar.sqlite")) {
  if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
  const raw = new Database(file, { create: true });
  if (file !== ":memory:") raw.exec("PRAGMA journal_mode = WAL;");
  raw.exec("PRAGMA busy_timeout = 5000;");
  const db = wrapDatabase(raw);
  await migrate(db);
  await seed(db);
  return db;
}
