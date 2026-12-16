// Full flow test: register → offices/team → contact/appointment/task → petty cash → notifications.
import { rm } from "node:fs/promises";
import { join } from "node:path";

const PORT = Number(process.env.TEST_PORT || 4399);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_FILE = join(import.meta.dir, "..", "data", `test-${Date.now()}.sqlite`);

let cookie = "";
let passed = 0;

function ok(condition, label, extra = "") {
  if (!condition) throw new Error(`FAIL: ${label} ${extra}`);
  passed += 1;
  console.log(`  ✓ ${label}`);
}

function todayISO() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tehran", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date());
}

async function request(path, { method = "GET", body, useCookie = true } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      ...(body ? { "content-type": "application/json" } : {}),
      ...(useCookie && cookie ? { cookie } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const setCookie = res.headers.get("set-cookie");
  if (setCookie) cookie = setCookie.split(";")[0];
  let data = {};
  try {
    data = await res.json();
  } catch {
    data = {};
  }
  return { status: res.status, data };
}

const server = Bun.spawn(["bun", "server.js"], {
  cwd: join(import.meta.dir, ".."),
  env: { ...process.env, PORT: String(PORT), DB_FILE },
  stdout: "pipe",
  stderr: "pipe",
});

async function waitForServer() {
  for (let i = 0; i < 60; i += 1) {
    try {
      const res = await fetch(`${BASE}/api/me`);
      if (res.status === 401 || res.status === 200) return;
    } catch {
      /* not ready */
    }
    await Bun.sleep(150);
  }
  throw new Error("server did not start");
}

try {
  await waitForServer();

  console.log("۱) ثبت‌نام شرکت و ورود مدیر");
  const phone = "09125557777";
  let res = await request("/api/auth/companies", {
    method: "POST",
    body: { company_name: "شرکت آزمایشی", owner_name: "مدیر آزمون", phone, pin: "1234" },
  });
  ok(res.status === 200, "ثبت‌نام شرکت", JSON.stringify(res.data));
  ok(res.data.user.role === "owner", "نقش مدیر شرکت");

  res = await request("/api/me");
  ok(res.status === 200 && res.data.company.name === "شرکت آزمایشی", "دریافت اطلاعات کاربر");
  ok(res.data.offices.length === 1 && res.data.offices[0].name === "دفتر اصلی", "دفتر اصلی ساخته شد");
  const mainOffice = res.data.offices[0].id;

  const loginBad = await request("/api/auth/login", { method: "POST", body: { phone, pin: "9999" } });
  ok(loginBad.status === 401, "رمز اشتباه رد می‌شود");

  console.log("۲) دفاتر و تیم");
  res = await request("/api/offices", { method: "POST", body: { name: "دفتر فروش" } });
  ok(res.status === 200, "ساخت دفتر دوم", JSON.stringify(res.data));
  const salesOffice = res.data.office.id;

  res = await request(`/api/offices/${salesOffice}/members`, {
    method: "POST",
    body: { name: "سارا رئیسی", phone: "09125557771", temp_pin: "1111", role: "office_manager" },
  });
  ok(res.status === 200 && res.data.member.role === "office_manager", "ساخت رئیس دفتر", JSON.stringify(res.data));
  const managerId = res.data.member.id;

  res = await request(`/api/offices/${salesOffice}/members`, {
    method: "POST",
    body: { name: "رضا همکار", phone: "09125557772", temp_pin: "2222", role: "team" },
  });
  ok(res.status === 200 && res.data.member.role === "team", "ساخت همکار");
  const memberId = res.data.member.id;

  const dupPhone = await request(`/api/offices/${salesOffice}/members`, {
    method: "POST",
    body: { name: "تکراری", phone: "09125557772", temp_pin: "3333", role: "team" },
  });
  ok(dupPhone.status === 409, "موبایل تکراری رد می‌شود");

  res = await request(`/api/offices/${mainOffice}/manager`, { method: "PATCH", body: { user_id: managerId } });
  ok(res.status === 200, "انتقال رئیس دفتر به دفتر اصلی");

  res = await request("/api/offices", { method: "DELETE" });
  const emptyOffice = await request("/api/offices", { method: "POST", body: { name: "دفتر خالی" } });
  const emptyId = emptyOffice.data.office.id;
  res = await request(`/api/offices/${emptyId}`, { method: "DELETE" });
  ok(res.status === 200, "حذف دفتر بدون داده");

  console.log("۳) مخاطب، نوبت و وظیفه");
  res = await request("/api/contacts", {
    method: "POST",
    body: { name: "آقای امینی", phone: "09121230000", company_name: "پخش آفتاب", office_id: mainOffice },
  });
  ok(res.status === 200, "ساخت مخاطب", JSON.stringify(res.data));
  const contactId = res.data.contact.id;

  res = await request("/api/contacts?q=آفتاب");
  ok(res.status === 200 && res.data.contacts.length === 1, "جست‌وجوی مخاطب");

  res = await request("/api/appointments", {
    method: "POST",
    body: { title: "جلسهٔ قرارداد", office_id: mainOffice, date: todayISO(), start_time: "10:00", end_time: "11:00", contact_id: contactId, location: "ساختمان مرکزی، طبقهٔ ۳" },
  });
  ok(res.status === 200 && res.data.appointment.status === "confirmed", "ساخت جلسه بدون نیاز به تأیید", JSON.stringify(res.data));
  ok(res.data.appointment.location === "ساختمان مرکزی، طبقهٔ ۳", "مکان جلسه ذخیره می‌شود", JSON.stringify(res.data));
  const apptId = res.data.appointment.id;

  const badTransition = await request(`/api/appointments/${apptId}`, { method: "PATCH", body: { status: "no_show" } });
  ok(badTransition.status === 200, "جلسهٔ تأییدشده به no_show می‌رود");
  const secondTransition = await request(`/api/appointments/${apptId}`, { method: "PATCH", body: { status: "confirmed" } });
  ok(secondTransition.status === 400, "گذر نامعتبر وضعیت رد می‌شود");
  await request(`/api/appointments/${apptId}`, { method: "PATCH", body: { status: "cancelled" } });

  res = await request("/api/appointments", {
    method: "POST",
    body: { title: "جلسهٔ دوم", date: todayISO(), start_time: "12:00" },
  });
  ok(res.status === 200, "ساخت نوبت دوم بدون انتخاب دفتر", JSON.stringify(res.data));

  res = await request("/api/tasks", {
    method: "POST",
    body: { title: "ارسال فاکتور", office_id: mainOffice, due_date: todayISO(), priority: "high", assignee_user_id: memberId },
  });
  ok(res.status === 200, "ساخت وظیفه", JSON.stringify(res.data));
  const taskId = res.data.task.id;

  res = await request(`/api/tasks/${taskId}`, { method: "PATCH", body: { status: "in_progress" } });
  ok(res.status === 200 && res.data.task.status === "in_progress", "تغییر وضعیت وظیفه");

  res = await request("/api/tasks?mine=1&status=open");
  ok(res.status === 200, "فهرست وظایف با فیلتر");

  console.log("۴) تنخواه");
  res = await request("/api/petty-cash/deposits", { method: "POST", body: { amount: 5000000, note: "شارژ اولیه", date: todayISO() } });
  ok(res.status === 200 && res.data.summary.balance === 5000000, "واریز تنخواه", JSON.stringify(res.data.summary));

  res = await request("/api/petty-cash/expenses", {
    method: "POST",
    body: { amount: 1200000, category: "پذیرایی", office_id: mainOffice, date: todayISO(), receipt_image: "data:image/jpeg;base64,AAAA" },
  });
  ok(res.status === 200 && res.data.summary.balance === 3800000, "ثبت هزینه و کسر موجودی", JSON.stringify(res.data.summary));

  const futureDate = await request("/api/petty-cash/expenses", {
    method: "POST",
    body: { amount: 100000, category: "آینده", office_id: mainOffice, date: "2999-01-01" },
  });
  ok(futureDate.status === 400, "تاریخ آیندهٔ هزینه رد می‌شود");

  const tooMuch = await request("/api/petty-cash/expenses", {
    method: "POST",
    body: { amount: 99000000, category: "بیش از موجودی", office_id: mainOffice, date: todayISO() },
  });
  ok(tooMuch.status === 400, "هزینه بیش از موجودی رد می‌شود");

  res = await request("/api/petty-cash/expenses");
  const expenseId = res.data.expenses[0].id;
  res = await request(`/api/petty-cash/expenses/${expenseId}/receipt`);
  ok(res.status === 200 && res.data.image.startsWith("data:image"), "دریافت رسید تصویری");

  res = await request("/api/petty-cash/balance");
  ok(res.status === 200 && res.data.balance === 3800000, "موجودی درست");

  console.log("۵) اعلان‌ها");
  res = await request("/api/dashboard");
  ok(res.status === 200, "داشبورد");
  ok(res.data.today_appointments.length >= 1, "جلسات امروز در داشبورد");
  ok(res.data.due_tasks.length >= 1, "وظایف سررسیده در داشبورد");

  res = await request("/api/notifications");
  ok(res.status === 200 && res.data.notifications.length >= 1, "اعلان‌های درون‌اپ ساخته شدند", JSON.stringify(res.data.notifications.map((n) => n.kind)));

  const readAll = await request("/api/notifications/read-all", { method: "POST" });
  ok(readAll.status === 200, "همه خوانده شد");
  res = await request("/api/notifications");
  ok(res.data.unread === 0, "شمارندهٔ خوانده‌نشده صفر شد");

  console.log("۶) دسترسی نقش‌ها");
  const ownerCookie = cookie;
  cookie = "";
  res = await request("/api/auth/login", { method: "POST", body: { phone: "09125557771", pin: "1111" } });
  ok(res.status === 200 && res.data.user.role === "office_manager", "ورود رئیس دفتر");
  res = await request(`/api/offices/${mainOffice}/members`, {
    method: "POST",
    body: { name: "همکار دوم", phone: "09125557779", temp_pin: "4444", role: "team" },
  });
  ok(res.status === 200, "رئیس دفتر همکار می‌سازد", JSON.stringify(res.data));
  res = await request(`/api/offices/${mainOffice}/manager`, { method: "PATCH", body: { user_id: managerId } });
  ok(res.status === 403, "رئیس دفتر نمی‌تواند رئیس تعیین کند");
  res = await request("/api/offices", { method: "POST", body: { name: "دفتر غیرمجاز" } });
  ok(res.status === 403, "رئیس دفتر نمی‌تواند دفتر بسازد");
  res = await request("/api/dashboard");
  ok(res.status === 200, "داشبورد رئیس دفتر", JSON.stringify(res.data).slice(0, 120));

  res = await request("/api/appointments", { method: "POST", body: { title: "جلسهٔ نیازمند تأیید", date: todayISO(), start_time: "14:00", end_time: "15:00", needs_approval: true } });
  ok(res.status === 200 && res.data.appointment.status === "scheduled" && res.data.appointment.needs_approval === 1, "جلسهٔ نیازمند تأیید رزرو می‌شود", JSON.stringify(res.data));
  const approvalId = res.data.appointment.id;
  res = await request(`/api/appointments/${approvalId}/approval`, { method: "POST", body: { approve: true } });
  ok(res.status === 403, "رئیس دفتر خودش تأیید نمی‌کند");
  res = await request("/api/appointments", { method: "POST", body: { title: "جلسهٔ بی‌نیاز از تأیید", date: todayISO(), start_time: "16:00", needs_approval: false } });
  ok(res.status === 200 && res.data.appointment.status === "confirmed", "جلسهٔ بی‌نیاز از تأیید مستقیم تأیید می‌شود");

  cookie = ownerCookie;
  res = await request("/api/notifications");
  ok(res.data.notifications.find((n) => n.appointment_id === approvalId)?.actionable === true, "اعلان تأیید با دکمه برای مدیر");
  res = await request(`/api/appointments/${approvalId}/approval`, { method: "POST", body: { approve: true } });
  ok(res.status === 200 && res.data.status === "confirmed", "مدیر جلسه را تأیید می‌کند", JSON.stringify(res.data));
  res = await request("/api/notifications");
  ok(res.data.notifications.find((n) => n.appointment_id === approvalId)?.actionable === false, "دکمهٔ تأیید بعد از تصمیم برداشته می‌شود");
  res = await request(`/api/users/${memberId}`, { method: "PATCH", body: { active: 0 } });
  ok(res.status === 200 && res.data.member.active === 0, "بستن کاربر");

  cookie = "";
  const closedLogin = await request("/api/auth/login", { method: "POST", body: { phone: "09125557772", pin: "2222" } });
  ok(closedLogin.status === 403, "کاربر بسته نمی‌تواند وارد شود");

  console.log("۷) همکار دفتر");
  cookie = "";
  res = await request("/api/auth/login", { method: "POST", body: { phone: "09125557779", pin: "4444" } });
  ok(res.status === 200 && res.data.user.role === "team", "ورود همکار دفتر");
  res = await request("/api/dashboard");
  ok(res.status === 200, "داشبورد همکار دفتر");
  ok(res.data.cash === null || res.data.cash === undefined, "موجودی تنخواه به همکار نشان داده نمی‌شود");
  res = await request("/api/petty-cash/balance");
  ok(res.status === 403, "همکار به تنخواه دسترسی ندارد");
  res = await request("/api/contacts");
  ok(res.status === 403, "همکار به مخاطبین دسترسی ندارد");
  res = await request("/api/appointments", { method: "POST", body: { title: "غیرمجاز", office_id: mainOffice, date: todayISO(), start_time: "09:00" } });
  ok(res.status === 403, "همکار نمی‌تواند نوبت بسازد");

  console.log("۸) فراموشی رمز");
  cookie = "";
  res = await request("/api/auth/forgot", { method: "POST", body: { phone: "09125557771" } });
  ok(res.status === 200 && /^\d{4}$/.test(res.data.code), "کد بازیابی در حالت آزمایشی");
  res = await request("/api/auth/reset", { method: "POST", body: { phone: "09125557771", code: res.data.code, new_pin: "4321" } });
  ok(res.status === 200, "تعیین رمز جدید");
  const relogin = await request("/api/auth/login", { method: "POST", body: { phone: "09125557771", pin: "4321" } });
  ok(relogin.status === 200, "ورود با رمز جدید");

  console.log("۹) جست‌وجو، گزارش ماهانه و پیوست‌ها");
  res = await request("/api/tasks?q=فاکتور&priority=high");
  ok(res.status === 200 && res.data.tasks.some((t) => t.id === taskId), "جست‌وجوی وظیفه با اولویت", JSON.stringify(res.data));
  res = await request("/api/tasks?q=چیزی‌که‌نیست");
  ok(res.status === 200 && res.data.tasks.length === 0, "جست‌وجوی وظیفهٔ ناموجود");
  res = await request(`/api/appointments?from=${todayISO()}&to=${todayISO()}&q=قرارداد`);
  ok(res.status === 200 && res.data.appointments.some((a) => a.id === apptId), "جست‌وجوی جلسه با عنوان", JSON.stringify(res.data));
  res = await request(`/api/appointments?from=${todayISO()}&to=${todayISO()}&status=cancelled`);
  ok(res.status === 200 && res.data.appointments.every((a) => a.status === "cancelled"), "فیلتر وضعیت جلسه");

  res = await request(`/api/reports/expenses?from=${todayISO()}&to=${todayISO()}`);
  ok(res.status === 200 && res.data.total === 1200000 && res.data.count >= 1, "گزارش هزینه‌های ماه", JSON.stringify(res.data).slice(0, 160));
  ok(res.data.by_category.length === 1 && res.data.by_category[0].category === "پذیرایی", "گزارش بر اساس موضوع");

  res = await request("/api/attachments", {
    method: "POST",
    body: { owner_type: "expense", owner_id: expenseId, name: "receipt.jpg", mime: "image/jpeg", data: "data:image/jpeg;base64,AAAA" },
  });
  ok(res.status === 200 && res.data.attachment.id, "پیوست عکس برای هزینه", JSON.stringify(res.data));
  const expenseAttId = res.data.attachment.id;
  res = await request("/api/attachments", {
    method: "POST",
    body: { owner_type: "appointment", owner_id: apptId, name: "file.pdf", mime: "application/pdf", data: "data:application/pdf;base64,AAAA" },
  });
  ok(res.status === 200, "پیوست PDF برای جلسه", JSON.stringify(res.data));
  const apptAttId = res.data.attachment.id;
  res = await request("/api/attachments", {
    method: "POST",
    body: { owner_type: "expense", owner_id: expenseId, name: "bad.exe", mime: "application/x-msdownload", data: "data:application/x-msdownload;base64,AAAA" },
  });
  ok(res.status === 400, "فایل غیرمجاز رد می‌شود");
  res = await request(`/api/attachments?owner_type=expense&owner_id=${expenseId}`);
  ok(res.status === 200 && res.data.attachments.length === 1 && res.data.attachments[0].data === undefined, "فهرست پیوست‌ها");
  res = await request(`/api/attachments/${expenseAttId}`);
  ok(res.status === 200 && res.data.attachment.data.startsWith("data:image/jpeg"), "دریافت محتوای پیوست");
  res = await request(`/api/attachments/${expenseAttId}`, { method: "DELETE" });
  ok(res.status === 200, "حذف پیوست");
  res = await request(`/api/attachments/${apptAttId}`, { method: "DELETE" });
  ok(res.status === 200, "حذف پیوست جلسه");

  console.log(`\n✅ همهٔ ${passed} بررسی گذشت.`);
} catch (error) {
  console.error(`\n❌ ${error.message}`);
  process.exitCode = 1;
} finally {
  server.kill("SIGKILL");
  await Bun.sleep(150);
  if (!process.env.KEEP_TEST_DB) {
    await rm(DB_FILE, { force: true });
    await rm(DB_FILE + "-wal", { force: true });
    await rm(DB_FILE + "-shm", { force: true });
  }
  if (process.exitCode === 1) {
    console.error("\nتست ناموفق بود.");
    process.exit(1);
  }
  console.log("\nپایان تست.");
  process.exit(0);
}
