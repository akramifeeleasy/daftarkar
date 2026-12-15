import { createApi } from "./src/api.js";
import { openD1 } from "./src/db-d1.js";
import { configureSms } from "./src/sms.js";
import { configurePush } from "./src/push.js";

/**
 * Cloudflare Worker entry: /api/* runs the same code as the local Bun server,
 * everything else is served from the static assets in public/.
 */
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);

    configureSms(env);
    configurePush(env);
    if (!env.DB) {
      return new Response(JSON.stringify({ error: "اتصال دیتابیس تنظیم نشده است." }), {
        status: 500,
        headers: { "content-type": "application/json; charset=utf-8" },
      });
    }
    try {
      const db = await openD1(env.DB);
      const api = createApi(db);
      const res = await api(request, url);
      return (
        res ??
        new Response(JSON.stringify({ error: "مسیر یافت نشد." }), {
          status: 404,
          headers: { "content-type": "application/json; charset=utf-8" },
        })
      );
    } catch (error) {
      console.error("worker error:", error);
      return new Response(JSON.stringify({ error: "خطای داخلی سرور رخ داد." }), {
        status: 500,
        headers: { "content-type": "application/json; charset=utf-8" },
      });
    }
  },
};
