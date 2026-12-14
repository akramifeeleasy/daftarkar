import { hashPin } from "./auth.js";
import { todayISO, addDays } from "../public/jalali.js";

/** Create one sample company on first run only. */
export async function seed(db) {
  const done = await db.query("SELECT value FROM app_meta WHERE key = 'seeded'").get();
  if (done) return;
  const ts = new Date().toISOString();
  const today = todayISO();
  const pin = await hashPin("1234");

  await db.query("INSERT INTO companies (name, petty_cash_limit, created_at) VALUES (?, ?, ?)").run("نمونه شرکت", 50000000, ts);
  const companyId = Number((await db.query("SELECT last_insert_rowid() AS id").get()).id);

  await db.query("INSERT INTO offices (company_id, name, created_at) VALUES (?, ?, ?)").run(companyId, "دفتر اصلی", ts);
  const officeId = Number((await db.query("SELECT last_insert_rowid() AS id").get()).id);

  const insertUser = "INSERT INTO users (company_id, role, name, phone, pin_hash, office_id, permissions, active, created_at, updated_at) VALUES (?,?,?,?,?,?,?,1,?,?)";
  await db.query(insertUser).run(companyId, "owner", "علی رضایی", "09120000000", pin, null, "appointments,tasks,contacts,cash,team", ts, ts);
  const ownerId = Number((await db.query("SELECT last_insert_rowid() AS id").get()).id);
  await db.query(insertUser).run(companyId, "office_manager", "سارا محمدی", "09120000001", pin, officeId, "appointments,tasks,contacts,cash,team", ts, ts);
  await db.query(insertUser).run(companyId, "team", "رضا کریمی", "09120000002", pin, officeId, "appointments,tasks", ts, ts);
  await db.query(insertUser).run(companyId, "team", "مهدی احمدی", "09120000003", pin, officeId, "appointments,tasks", ts, ts);

  await db
    .query("INSERT INTO contacts (company_id, office_id, name, phone, company_name, note, created_by_user_id, created_at) VALUES (?,?,?,?,?,?,?,?)")
    .run(companyId, officeId, "خانم تهرانی", "09351234567", "بازرگانی آریا", "همکاری در پروژهٔ فروش", ownerId, ts);

  await db
    .query("INSERT INTO appointments (company_id, office_id, title, date, start_time, end_time, status, note, created_by_user_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
    .run(companyId, officeId, "جلسهٔ هیئت مدیره", today, "10:00", "11:00", "confirmed", "سالن جلسات", ownerId, ts, ts);

  await db
    .query("INSERT INTO tasks (company_id, office_id, title, note, due_date, priority, status, created_by_user_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
    .run(companyId, officeId, "ارسال گزارش فروش به مدیرعامل", null, today, "high", "todo", ownerId, ts, ts);

  await db
    .query("INSERT INTO petty_cash_deposits (company_id, amount, note, date, created_by_user_id, created_at) VALUES (?,?,?,?,?,?)")
    .run(companyId, 30000000, "واریز اولیهٔ تنخواه", today, ownerId, ts);

  await db
    .query("INSERT INTO petty_cash_expenses (company_id, office_id, amount, category, note, date, created_by_user_id, created_at) VALUES (?,?,?,?,?,?,?,?)")
    .run(companyId, officeId, 4500000, "خرید لوازم‌التحریر", "خرید کاغذ و پوشه", addDays(today, -1), ownerId, ts);

  await db.query("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('seeded', '1')").run();
}
