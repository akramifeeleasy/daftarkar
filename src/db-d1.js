import { migrate } from "./migrate.js";
import { seed } from "./seed.js";

/** Shape the data the same way the local adapter does. */
function normalizeRows(rows) {
  return Array.isArray(rows) ? rows : [];
}

async function prepareOnce(d1) {
  const cache = (globalThis.__daftarkarDb ??= new Map());
  const key = "__schema_ready__";
  if (cache.has(key)) return cache.get(key);
  const ready = (async () => {
    const db = wrap(d1);
    await migrate(db);
    await seed(db);
    return db;
  })();
  cache.set(key, ready);
  return ready;
}

export function wrap(d1) {
  return {
    async exec(sql) {
      await d1.prepare(sql).run();
    },
    query(sql) {
      return {
        async all(...params) {
          const res = await d1.prepare(sql).bind(...params).all();
          return normalizeRows(res.results);
        },
        async get(...params) {
          const res = await d1.prepare(sql).bind(...params).all();
          return normalizeRows(res.results)[0] ?? null;
        },
        async run(...params) {
          const res = await d1.prepare(sql).bind(...params).run();
          return { lastInsertRowid: Number(res.meta?.last_row_id ?? 0), changes: Number(res.meta?.changes ?? 0) };
        },
      };
    },
  };
}

/** D1 database for Cloudflare Workers (env.DB). */
export async function openD1(d1) {
  if (!d1) throw new Error("D1 binding DB is missing.");
  return prepareOnce(d1);
}
