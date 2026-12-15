import { join, normalize, extname } from "node:path";
import { openDb } from "./src/db.js";
import { createApi } from "./src/api.js";

const PUBLIC_DIR = join(import.meta.dir, "public");
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "127.0.0.1";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

const db = await openDb();
const api = createApi(db);

const server = Bun.serve({
  port: PORT,
  hostname: HOST,
  async fetch(req) {
    const url = new URL(req.url);

    if (url.pathname.startsWith("/api/")) {
      const res = await api(req, url);
      return res ?? new Response(JSON.stringify({ error: "مسیر یافت نشد." }), {
        status: 404,
        headers: { "content-type": "application/json; charset=utf-8" },
      });
    }

    let pathname = decodeURIComponent(url.pathname);
    if (pathname === "/") pathname = "/index.html";
    const filePath = normalize(join(PUBLIC_DIR, pathname));
    if (!filePath.startsWith(PUBLIC_DIR)) return new Response("Not found", { status: 404 });

    const file = Bun.file(filePath);
    if (await file.exists()) {
      const type = MIME[extname(filePath).toLowerCase()] || "application/octet-stream";
      return new Response(file, {
        headers: { "content-type": type, "cache-control": "no-cache" },
      });
    }
    // SPA fallback
    const index = Bun.file(join(PUBLIC_DIR, "index.html"));
    return new Response(index, { headers: { "content-type": MIME[".html"], "cache-control": "no-cache" } });
  },
});

console.log(`دفتر کار من running at http://${HOST}:${server.port}`);
