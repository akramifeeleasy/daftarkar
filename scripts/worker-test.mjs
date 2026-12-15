import { Database } from "bun:sqlite";
import worker from "../worker.js";

/** Fake D1 binding over bun:sqlite, so we can run the Worker entry locally. */
function fakeD1() {
  const raw = new Database(":memory:");
  const prepare = (sql) => {
    const make = (params) => ({
      async run() {
        const info = raw.query(sql).run(...params);
        return { success: true, meta: { last_row_id: Number(info.lastInsertRowid ?? 0), changes: Number(info.changes ?? 0) } };
      },
      async all() {
        return { success: true, results: raw.query(sql).all(...params) };
      },
    });
    const stmt = make([]);
    stmt.bind = (...params) => make(params);
    return stmt;
  };
  return { prepare };
}

const ASSETS = {
  fetch: () => new Response("<html>index</html>", { headers: { "content-type": "text/html" } }),
};

const env = { DB: fakeD1(), ASSETS };
let cookie = "";
const checks = [];
const check = (name, ok, extra = "") => {
  checks.push({ name, ok, extra });
  console.log(`${ok ? "  ✓" : "  ✗"} ${name}${ok || !extra ? "" : ` — ${extra}`}`);
};

async function call(path, { method = "GET", body } = {}) {
  const res = await worker.fetch(
    new Request(`http://local${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        ...(cookie ? { cookie } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    }),
    env,
  );
  const set = res.headers.get("set-cookie");
  if (set) cookie = set.split(";")[0];
  const text = await res.text();
  let data = {};
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }
  return { status: res.status, data };
}

// 1) login with the seeded owner, created by the Worker's own migrate + seed
let r = await call("/api/auth/login", { method: "POST", body: { phone: "09120000000", pin: "1234" } });
check("ورود مدیر روی Worker + D1", r.status === 200 && r.data.user?.role === "owner", `status=${r.status} ${JSON.stringify(r.data)}`);

r = await call("/api/dashboard");
check("داشبورد با دادهٔ نمونه", r.status === 200 && r.data.today_appointments.length === 1);
check("تنخواه از واریز و هزینه محاسبه می‌شود", r.data.cash?.balance === 25500000, String(r.data.cash?.balance));

// 2) create a company from scratch (insert + last_row_id path)
cookie = "";
r = await call("/api/auth/companies", {
  method: "POST",
  body: { company_name: "شرکت دیپلوی", owner_name: "مدیر تازه", phone: "09129990000", pin: "4321" },
});
check("ساخت شرکت تازه", r.status === 200 && r.data.user?.role === "owner", `status=${r.status}`);
const newCompanyId = r.data.company?.id;

r = await call("/api/offices");
const officeId = r.data.offices?.[0]?.id;
check("دفتر پیش‌فرض ساخته شد", Boolean(officeId));

// 3) add a member with chosen permissions
r = await call(`/api/offices/${officeId}/members`, {
  method: "POST",
  body: { name: "همکار تازه", phone: "09129990001", temp_pin: "1111", role: "team", permissions: ["tasks"] },
});
const memberId = r.data.member?.id;
check("عضو با دسترسی انتخاب‌شده", r.status === 200 && JSON.stringify(r.data.member?.permissions) === '["tasks"]', JSON.stringify(r.data));

// 4) tasks + appointments + cash on the new company
r = await call("/api/tasks", { method: "POST", body: { title: "کار تست", office_id: officeId, priority: "high" } });
check("ثبت وظیفه", r.status === 200 && Boolean(r.data.task?.id), `status=${r.status}`);

r = await call("/api/petty-cash/deposits", { method: "POST", body: { amount: "1000000" } });
check("واریز تنخواه", r.status === 200 && r.data.summary?.balance === 1000000, JSON.stringify(r.data).slice(0, 120));

r = await call("/api/petty-cash/expenses", { method: "POST", body: { amount: "2000000", category: "تست", office_id: officeId } });
check("رد هزینهٔ بیشتر از موجودی", r.status === 400, `status=${r.status}`);

r = await call("/api/dashboard");
check("داشبورد شرکت تازه", r.status === 200 && r.data.dashboard === undefined, `status=${r.status}`);

// 5) the member logs in and sees only the tasks feature
cookie = "";
r = await call("/api/auth/login", { method: "POST", body: { phone: "09129990001", pin: "1111" } });
check("ورود عضو", r.status === 200);
r = await call("/api/me");
check("دسترسی عضو فقط وظایف", JSON.stringify(r.data.features) === '["tasks"]', JSON.stringify(r.data.features));
r = await call("/api/contacts");
check("مخاطبین برای این عضو بسته است", r.status === 403);

// 6) static files go to ASSETS
const page = await worker.fetch(new Request("http://local/"), env);
check("صفحهٔ اصلی از assets", (await page.text()).includes("index"));

const failed = checks.filter((c) => !c.ok);
console.log(`\n${failed.length ? "❌" : "✅"} ${checks.length - failed.length}/${checks.length} بررسی Worker`);
process.exit(failed.length ? 1 : 0);
