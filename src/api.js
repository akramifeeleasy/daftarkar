import {
  hashPin, verifyPin, normalizePhone, isPin, randomToken, randomCode, toLatinDigits, hashToken,
} from "./auth.js";
import { todayISO, addDays, currentJalaliMonthRange } from "../public/jalali.js";
import { sendSms, smsConfigured } from "./sms.js";
import { sendPushToUser, getVapidPublicKey } from "./push.js";

const MAX_RECEIPT = 2_000_000; // base64 chars
const MAX_ATTACHMENT = 1_100_000; // data URL chars per attachment
const MAX_ATTACHMENTS = 5; // per expense or appointment
const ATTACHMENT_TYPES = ["expense", "appointment"];
const COOKIE = "dk_session";
const SESSION_DAYS = 30;
const MAX_LOGIN_ATTEMPTS = 5;
const LOGIN_LOCK_MINUTES = 15;
const RESET_RESEND_SECONDS = 60;
const MAX_RESET_ATTEMPTS = 5;

class ApiError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });
}

function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.get("cookie") || "").split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function isHttps(req, url) {
  if (url?.protocol === "https:") return true;
  return String(req?.headers?.get("x-forwarded-proto") || "").split(",")[0].trim() === "https";
}

function sessionCookie(token, maxAge, secure = false) {
  return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
}

async function readJson(req) {
  try {
    const text = await req.text();
    return text ? JSON.parse(text) : {};
  } catch {
    throw new ApiError("بدنهٔ درخواست معتبر نیست.", 400);
  }
}

const APPT_TRANSITIONS = {
  scheduled: ["confirmed", "completed", "cancelled", "no_show"],
  confirmed: ["completed", "cancelled", "no_show"],
  completed: [],
  cancelled: [],
  no_show: ["cancelled"],
};

const TASK_STATUSES = ["todo", "in_progress", "done", "cancelled"];

/** Features the owner can give to each member, one by one. */
const FEATURES = ["appointments", "tasks", "contacts", "cash", "team"];
const FEATURE_DEFAULTS = {
  office_manager: ["appointments", "tasks", "contacts", "cash", "team"],
  team: ["appointments", "tasks"],
};

function parseFeatures(value) {
  if (value == null) return null;
  const list = String(value)
    .split(",")
    .map((s) => s.trim())
    .filter((k) => FEATURES.includes(k));
  return FEATURES.filter((k) => list.includes(k));
}

function featuresOf(row) {
  if (!row) return [];
  if (row.role === "owner") return FEATURES.slice();
  return parseFeatures(row.permissions) ?? FEATURE_DEFAULTS[row.role] ?? ["appointments", "tasks"];
}

function requireText(value, field, max = 200) {
  const text = String(value ?? "").trim();
  if (!text) throw new ApiError(`${field} را وارد کنید.`);
  if (text.length > max) throw new ApiError(`${field} بیش از حد طولانی است.`);
  return text;
}

function optionalText(value, field, max = 300) {
  const text = String(value ?? "").trim();
  if (!text) return null;
  if (text.length > max) throw new ApiError(`${field} بیش از حد طولانی است.`);
  return text;
}

function requireAmount(value, field = "مبلغ") {
  const amount = Number(toLatinDigits(value).replace(/[^\d]/g, ""));
  if (!Number.isInteger(amount) || amount <= 0) throw new ApiError(`${field} باید عددی بزرگ‌تر از صفر باشد.`);
  return amount;
}

function requireIsoDate(value, field = "تاریخ", { allowFuture = true } = {}) {
  const iso = String(value ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) throw new ApiError(`${field} معتبر نیست.`);
  if (!allowFuture && iso > todayISO()) throw new ApiError(`${field} نمی‌تواند در آینده باشد.`);
  return iso;
}

function requireTime(value, field = "ساعت") {
  const time = String(value ?? "").trim();
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new ApiError(`${field} معتبر نیست.`);
  return time;
}

function optionalTime(value, field = "ساعت") {
  const time = String(value ?? "").trim();
  if (!time) return null;
  return requireTime(time, field);
}

function publicUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    role: row.role,
    phone: row.phone,
    office_id: row.office_id,
    company_id: row.company_id,
    active: row.active,
    permissions: featuresOf(row),
    dashboard_hidden: parseFeatures(row.dashboard_hidden) ?? [],
  };
}

export function createApi(db) {
  const now = () => new Date().toISOString();
  const all = async (sql, ...p) => db.query(sql).all(...p);
  const one = async (sql, ...p) => db.query(sql).get(...p) ?? null;
  const run = async (sql, ...p) => db.query(sql).run(...p);

  // ---------- sessions ----------
  async function createSession(userId) {
    const token = randomToken();
    const expires = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString();
    await run("INSERT INTO sessions (user_id, token, expires_at, created_at) VALUES (?,?,?,?)", userId, await hashToken(token), expires, now());
    return token;
  }

  async function currentUser(req) {
    const token = parseCookies(req)[COOKIE];
    if (!token) return null;
    const row = await one(
      `SELECT s.id AS session_id, s.expires_at, u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?`,
      await hashToken(token),
    );
    if (!row) return null;
    if (row.expires_at < now()) {
      await run("DELETE FROM sessions WHERE id = ?", row.session_id);
      return null;
    }
    if (!row.active) return null;
    return row;
  }

  // ---------- access ----------
  async function officeOf(user, officeId) {
    const id = Number(officeId);
    if (!id) throw new ApiError("انتخاب دفتر الزامی است.");
    const office = await one("SELECT * FROM offices WHERE id = ? AND company_id = ?", id, user.company_id);
    if (!office) throw new ApiError("دفتر یافت نشد.", 404);
    if (user.role !== "owner" && Number(user.office_id) !== id) {
      throw new ApiError("به این دفتر دسترسی ندارید.", 403);
    }
    return office;
  }

  async function resolveOffice(user, requested) {
    if (user.role !== "owner") {
      if (!user.office_id) throw new ApiError("دفتر شما مشخص نشده است.", 403);
      return (await officeOf(user, user.office_id)).id;
    }
    if (!requested) {
      // The owner's forms no longer ask for the office; use the first office.
      const first = await one("SELECT id FROM offices WHERE company_id = ? ORDER BY id LIMIT 1", user.company_id);
      if (!first) throw new ApiError("اول یک دفتر بسازید.");
      return Number(first.id);
    }
    return (await officeOf(user, requested)).id;
  }

  /* A contact is either a saved contact ("12") or a member of the company ("u5"). */
  async function resolveContactRef(user, raw) {
    const text = String(raw ?? "").trim();
    if (!text) return { contact_id: null, contact_user_id: null };
    const member = /^u(\d+)$/.exec(text);
    if (member) {
      const person = await one("SELECT id FROM users WHERE id = ? AND company_id = ? AND active = 1", Number(member[1]), user.company_id);
      if (!person) throw new ApiError("مخاطب یافت نشد.", 404);
      return { contact_id: null, contact_user_id: person.id };
    }
    const contact = await one("SELECT id FROM contacts WHERE id = ? AND company_id = ?", Number(text), user.company_id);
    if (!contact) throw new ApiError("مخاطب یافت نشد.", 404);
    return { contact_id: contact.id, contact_user_id: null };
  }

  /* Tasks that an office manager makes for themselves stay private from the owner,
     unless the owner is picked as the contact of that task. */
  const ownerPrivateTaskSql = ` AND NOT (
    (t.assignee_user_id IS NULL OR t.assignee_user_id = t.created_by_user_id)
    AND COALESCE(t.contact_user_id, 0) != ?
    AND EXISTS (SELECT 1 FROM users cr WHERE cr.id = t.created_by_user_id AND cr.role = 'office_manager')
  )`;

  async function company(user) {
    return await one("SELECT * FROM companies WHERE id = ?", user.company_id);
  }

  async function officeMembers(officeId) {
    return await all("SELECT * FROM users WHERE office_id = ? ORDER BY role DESC, id", officeId);
  }

  function requireFeature(user, key) {
    if (!featuresOf(user).includes(key)) {
      throw new ApiError("این بخش برای شما فعال نیست. با مدیر شرکت تماس بگیرید.", 403);
    }
  }

  function readFeatures(body, fallbackRole) {
    if (body.permissions === undefined) {
      return (FEATURE_DEFAULTS[fallbackRole] || ["appointments", "tasks"]).join(",");
    }
    const list = Array.isArray(body.permissions) ? body.permissions : String(body.permissions).split(",");
    const clean = FEATURES.filter((k) => list.map((x) => String(x).trim()).includes(k));
    return clean.join(",");
  }

  /* An attachment belongs to one expense or one appointment of the same company.
     Non-owners only reach records of their own office. */
  async function attachmentOwner(user, ownerType, ownerId) {
    if (!ATTACHMENT_TYPES.includes(ownerType)) throw new ApiError("نوع پیوست معتبر نیست.");
    if (ownerType === "expense") {
      requireFeature(user, "cash");
      if (user.role === "team") throw new ApiError("تنخواه فقط برای رئیس دفتر و مدیر شرکت است.", 403);
      const exp = await one("SELECT * FROM petty_cash_expenses WHERE id = ? AND company_id = ?", Number(ownerId), user.company_id);
      if (!exp) throw new ApiError("هزینه یافت نشد.", 404);
      if (user.role !== "owner" && Number(exp.office_id) !== Number(user.office_id)) throw new ApiError("دسترسی ندارید.", 403);
      return exp;
    }
    requireFeature(user, "appointments");
    const appt = await one("SELECT * FROM appointments WHERE id = ? AND company_id = ?", Number(ownerId), user.company_id);
    if (!appt) throw new ApiError("جلسه یافت نشد.", 404);
    if (user.role !== "owner" && Number(appt.office_id) !== Number(user.office_id)) throw new ApiError("دسترسی ندارید.", 403);
    return appt;
  }

  // ---------- notifications ----------
  async function notify(companyId, userId, kind, title, body, refKey = null) {
    if (!userId) return;
    const res = await run(
      `INSERT OR IGNORE INTO notifications (company_id,user_id,kind,title,body,ref_key,created_at) VALUES (?,?,?,?,?,?,?)`,
      companyId, userId, kind, title, body, refKey, now(),
    );
    // A new notification goes to the user's phone/desktop, even when the app is closed.
    if (Number(res?.changes) > 0) {
      try {
        await sendPushToUser(db, userId, { title, body: body || "", tag: refKey || undefined, kind });
      } catch (error) {
        console.error("push failed:", error?.message || error);
      }
    }
  }

  async function cashBalance(companyId) {
    const dep = (await one("SELECT COALESCE(SUM(amount),0) AS t FROM petty_cash_deposits WHERE company_id = ?", companyId)).t;
    const exp = (await one("SELECT COALESCE(SUM(amount),0) AS t FROM petty_cash_expenses WHERE company_id = ?", companyId)).t;
    return Number(dep) - Number(exp);
  }

  async function checkCashWarning(companyRow) {
    const limit = Number(companyRow.petty_cash_limit) || 0;
    if (!limit) return;
    const activity = (await one(
      `SELECT (SELECT COUNT(*) FROM petty_cash_deposits WHERE company_id = ?) +
              (SELECT COUNT(*) FROM petty_cash_expenses WHERE company_id = ?) AS c`,
      companyRow.id, companyRow.id,
    )).c;
    if (!Number(activity)) return;
    const balance = await cashBalance(companyRow.id);
    if (balance >= limit * 0.2) return;
    const owner = await one("SELECT id FROM users WHERE company_id = ? AND role = 'owner' AND active = 1", companyRow.id);
    const lastExpense = await one(
      "SELECT e.*, o.name AS office_name FROM petty_cash_expenses e JOIN offices o ON o.id = e.office_id WHERE e.company_id = ? ORDER BY e.date DESC, e.id DESC LIMIT 1",
      companyRow.id,
    );
    const manager = lastExpense
      ? await one("SELECT id FROM users WHERE office_id = ? AND role = 'office_manager' AND active = 1", lastExpense.office_id)
      : null;
    const body = `موجودی تنخواه ${Math.max(0, Math.round((balance / limit) * 100))}٪ سقف است. لطفاً تنخواه را شارژ کنید.`;
    const targets = [owner?.id, manager?.id].filter(Boolean);
    for (const userId of targets) {
      await notify(companyRow.id, userId, "cash_warning", "هشدار موجودی تنخواه", body, `cash:${lastExpense?.id ?? 0}:${userId}`);
    }
  }

  async function generateReminders(user) {
    const today = todayISO();
    const tomorrow = addDays(today, 1);
    const appts = await all(
      `SELECT a.*, o.name AS office_name, COALESCE(c.name, cu.name) AS contact_name FROM appointments a
       JOIN offices o ON o.id = a.office_id LEFT JOIN contacts c ON c.id = a.contact_id
       LEFT JOIN users cu ON cu.id = a.contact_user_id
       WHERE a.company_id = ? AND a.date IN (?,?) AND a.status IN ('scheduled','confirmed')`,
      user.company_id, today, tomorrow,
    );
    for (const a of appts) {
      const targets = (await all(
        `SELECT id, role, permissions FROM users WHERE company_id = ? AND active = 1 AND (role = 'owner' OR (role = 'office_manager' AND office_id = ?))`,
        user.company_id, a.office_id,
      )).filter((t) => featuresOf(t).includes("appointments"));
      const when = a.date === today ? "امروز" : "فردا";
      const body = `${a.office_name} — ساعت ${a.start_time}${a.contact_name ? ` — ${a.contact_name}` : ""}`;
      for (const t of targets) {
        await notify(user.company_id, t.id, "appointment", `جلسهٔ ${when} — ${a.title}`, body, `appt:${a.id}:${a.date}`);
      }
    }

    const tasks = await all(
      `SELECT t.*, u.name AS assignee_name, u.phone AS assignee_phone FROM tasks t
       LEFT JOIN users u ON u.id = t.assignee_user_id
       WHERE t.company_id = ? AND t.due_date IN (?,?) AND t.status IN ('todo','in_progress')`,
      user.company_id, today, tomorrow,
    );
    for (const t of tasks) {
      const targetId = t.assignee_user_id || t.created_by_user_id;
      if (!targetId) continue;
      const when = t.due_date === today ? "امروز" : "فردا";
      const refKey = `task:${t.id}:${t.due_date}`;
      await notify(user.company_id, targetId, "task_due", `وظیفهٔ ${when} — ${t.title}`, "مهلت این وظیفه نزدیک است.", refKey);
      if (t.assignee_phone) {
        // Claim the SMS once per user and reminder, so reloading the dashboard never sends it again.
        const claim = await run(
          "UPDATE notifications SET sms_sent_at = ? WHERE user_id = ? AND ref_key = ? AND sms_sent_at IS NULL",
          now(), targetId, refKey,
        );
        if (Number(claim.changes) > 0) {
          sendSms({ phone: t.assignee_phone, message: `دفتر کار من: وظیفه «${t.title}» مهلت ${when} دارد.` }).catch(() => {});
        }
      }
    }

    const comp = await company(user);
    if (comp) await checkCashWarning(comp);
  }

  // ---------- routes ----------
  const routes = [];
  const route = (method, pattern, handler, auth = true) => routes.push({ method, pattern, handler, auth });

  // ---- auth ----
  route("POST", /^\/api\/auth\/companies$/, async ({ req, url, body }) => {
    const companyName = requireText(body.company_name, "نام شرکت", 120);
    const ownerName = requireText(body.owner_name, "نام مدیر", 80);
    const phone = normalizePhone(body.phone);
    if (!phone) throw new ApiError("شمارهٔ موبایل معتبر نیست (مثال: ۰۹۱۲۳۴۵۶۷۸۹).");
    if (!isPin(body.pin)) throw new ApiError("رمز باید ۴ رقم باشد.");
    if (await one("SELECT id FROM users WHERE phone = ?", phone)) throw new ApiError("این شماره قبلاً ثبت شده است.", 409);

    const authTs = now();
    const companyRow = await run("INSERT INTO companies (name, petty_cash_limit, created_at) VALUES (?,?,?)", companyName, 50000000, authTs);
    const companyId = Number(companyRow.lastInsertRowid);
    const officeRow = await run("INSERT INTO offices (company_id, name, created_at) VALUES (?,?,?)", companyId, "دفتر اصلی", authTs);
    const officeId = Number(officeRow.lastInsertRowid);
    const ownerPin = await hashPin(body.pin);
    const userRow = await run(
      "INSERT INTO users (company_id, role, name, phone, pin_hash, office_id, permissions, active, created_at, updated_at) VALUES (?,?,?,?,?,NULL,?,1,?,?)",
      companyId, "owner", ownerName, phone, ownerPin, "appointments,tasks,contacts,cash,team", authTs, authTs,
    );
    const userId = Number(userRow.lastInsertRowid);
    const result = { companyId, officeId, userId };

    const token = await createSession(result.userId);
    const user = await one("SELECT * FROM users WHERE id = ?", result.userId);
    return json({ user: publicUser(user), company: await one("SELECT * FROM companies WHERE id = ?", result.companyId) },
      200, { "set-cookie": sessionCookie(token, SESSION_DAYS * 86400, isHttps(req, url)) });
  }, false);

  route("POST", /^\/api\/auth\/login$/, async ({ req, url, body }) => {
    const phone = normalizePhone(body.phone);
    const pin = toLatinDigits(body.pin).trim();
    if (!phone || !isPin(pin)) throw new ApiError("شمارهٔ موبایل یا رمز را درست وارد کنید.");
    const user = await one("SELECT * FROM users WHERE phone = ?", phone);
    if (user?.login_locked_until && user.login_locked_until > now()) {
      const mins = Math.max(1, Math.ceil((new Date(user.login_locked_until).getTime() - Date.now()) / 60000));
      throw new ApiError(`تلاش‌های ناموفق زیاد بود. ${mins} دقیقهٔ دیگر دوباره تلاش کنید.`, 429);
    }
    if (!user || !await verifyPin(pin, user.pin_hash)) {
      if (user) {
        const attempts = Number(user.login_attempts || 0) + 1;
        if (attempts >= MAX_LOGIN_ATTEMPTS) {
          await run(
            "UPDATE users SET login_attempts = 0, login_locked_until = ?, updated_at = ? WHERE id = ?",
            new Date(Date.now() + LOGIN_LOCK_MINUTES * 60000).toISOString(), now(), user.id,
          );
        } else {
          await run("UPDATE users SET login_attempts = ?, updated_at = ? WHERE id = ?", attempts, now(), user.id);
        }
      }
      throw new ApiError("شماره یا رمز اشتباه است.", 401);
    }
    if (!user.active) throw new ApiError("حساب شما غیرفعال شده است. با رئیس دفتر تماس بگیرید.", 403);
    await run("UPDATE users SET login_attempts = 0, login_locked_until = NULL, updated_at = ? WHERE id = ?", now(), user.id);
    const token = await createSession(user.id);
    return json({ user: publicUser(user) }, 200, { "set-cookie": sessionCookie(token, SESSION_DAYS * 86400, isHttps(req, url)) });
  }, false);

  route("POST", /^\/api\/auth\/logout$/, async ({ req, url, user }) => {
    const token = parseCookies(req)[COOKIE];
    if (token) await run("DELETE FROM sessions WHERE token = ?", await hashToken(token));
    if (user) await run("DELETE FROM sessions WHERE id = ?", user.session_id);
    return json({ ok: true }, 200, { "set-cookie": sessionCookie("", 0, isHttps(req, url)) });
  }, false);

  route("POST", /^\/api\/auth\/forgot$/, async ({ body }) => {
    const phone = normalizePhone(body.phone);
    if (!phone) throw new ApiError("شمارهٔ موبایل معتبر نیست.");
    const user = await one("SELECT * FROM users WHERE phone = ?", phone);
    if (!user) throw new ApiError("کاربری با این شماره پیدا نشد.", 404);
    if (!user.active) throw new ApiError("حساب شما غیرفعال است.", 403);
    const last = await one(
      "SELECT created_at FROM password_resets WHERE user_id = ? ORDER BY id DESC LIMIT 1",
      user.id,
    );
    if (last) {
      const elapsed = Date.now() - new Date(last.created_at).getTime();
      if (elapsed < RESET_RESEND_SECONDS * 1000) {
        const wait = Math.ceil((RESET_RESEND_SECONDS * 1000 - elapsed) / 1000);
        throw new ApiError(`کد قبلی به‌تازگی فرستاده شد. ${wait} ثانیهٔ دیگر دوباره تلاش کنید.`, 429);
      }
    }
    const code = randomCode();
    const expires = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    await run("UPDATE password_resets SET used = 1 WHERE user_id = ? AND used = 0", user.id);
    await run("INSERT INTO password_resets (user_id, code, expires_at, used, created_at) VALUES (?,?,?,0,?)", user.id, code, expires, now());
    const sent = await sendSms({ phone, message: `دفتر کار من: کد بازیابی شما ${code} است.` });
    return json({ ok: true, sandbox: !smsConfigured(), code: smsConfigured() ? undefined : code });
  }, false);

  route("POST", /^\/api\/auth\/reset$/, async ({ req, url, body }) => {
    const phone = normalizePhone(body.phone);
    const code = toLatinDigits(body.code).trim();
    if (!phone || !/^\d{4}$/.test(code)) throw new ApiError("شماره یا کد بازیابی معتبر نیست.");
    if (!isPin(body.new_pin)) throw new ApiError("رمز جدید باید ۴ رقم باشد.");
    const user = await one("SELECT * FROM users WHERE phone = ?", phone);
    if (!user) throw new ApiError("کاربری با این شماره پیدا نشد.", 404);
    const reset = await one(
      "SELECT * FROM password_resets WHERE user_id = ? AND used = 0 ORDER BY id DESC LIMIT 1",
      user.id,
    );
    if (!reset || reset.expires_at < now()) throw new ApiError("کد بازیابی معتبر نیست یا منقضی شده است.");
    if (reset.code !== code) {
      const attempts = Number(reset.attempts || 0) + 1;
      if (attempts >= MAX_RESET_ATTEMPTS) {
        await run("UPDATE password_resets SET used = 1, attempts = ? WHERE id = ?", attempts, reset.id);
        throw new ApiError("کد بازیابی چند بار اشتباه وارد شد. کد جدید بگیرید.");
      }
      await run("UPDATE password_resets SET attempts = ? WHERE id = ?", attempts, reset.id);
      throw new ApiError("کد بازیابی درست نیست.");
    }
    await run("UPDATE users SET pin_hash = ?, updated_at = ? WHERE id = ?", await hashPin(body.new_pin), now(), user.id);
    await run("UPDATE password_resets SET used = 1 WHERE id = ?", reset.id);
    await run("DELETE FROM sessions WHERE user_id = ?", user.id);
    const token = await createSession(user.id);
    return json({ user: publicUser(user) }, 200, { "set-cookie": sessionCookie(token, SESSION_DAYS * 86400, isHttps(req, url)) });
  }, false);

  route("GET", /^\/api\/me$/, async ({ user }) => {
    const offices = await all(
      user.role === "owner"
        ? "SELECT * FROM offices WHERE company_id = ? ORDER BY id"
        : "SELECT * FROM offices WHERE id = ?",
      user.role === "owner" ? user.company_id : user.office_id,
    );
    const unread = (await one(
      "SELECT COUNT(*) AS c FROM notifications WHERE user_id = ? AND read_at IS NULL", user.id,
    )).c;
    return json({
      user: publicUser(user),
      company: await company(user),
      offices,
      unread: Number(unread),
      features: featuresOf(user),
      sms_sandbox: !smsConfigured(),
    });
  });

  route("PATCH", /^\/api\/me$/, async ({ user, body }) => {
    if (body.name !== undefined) {
      const name = requireText(body.name, "نام", 80);
      await run("UPDATE users SET name = ?, updated_at = ? WHERE id = ?", name, now(), user.id);
    }
    if (body.dashboard_hidden !== undefined) {
      const hidden = parseFeatures(
        Array.isArray(body.dashboard_hidden) ? body.dashboard_hidden.join(",") : body.dashboard_hidden,
      ) ?? [];
      await run("UPDATE users SET dashboard_hidden = ?, updated_at = ? WHERE id = ?", hidden.join(","), now(), user.id);
    }
    return json({ ok: true, user: publicUser(await one("SELECT * FROM users WHERE id = ?", user.id)) });
  });

  route("POST", /^\/api\/auth\/change-pin$/, async ({ user, body }) => {
    if (!await verifyPin(toLatinDigits(body.current_pin || ""), user.pin_hash)) throw new ApiError("رمز فعلی درست نیست.");
    if (!isPin(body.new_pin)) throw new ApiError("رمز جدید باید ۴ رقم باشد.");
    await run("UPDATE users SET pin_hash = ?, updated_at = ? WHERE id = ?", await hashPin(body.new_pin), now(), user.id);
    return json({ ok: true });
  });

  // ---- company ----
  route("PATCH", /^\/api\/company$/, async ({ user, body }) => {
    if (user.role !== "owner") throw new ApiError("فقط مدیر شرکت می‌تواند تنظیمات را تغییر دهد.", 403);
    const limit = requireAmount(body.petty_cash_limit, "سقف تنخواه");
    const name = body.name ? requireText(body.name, "نام شرکت", 120) : (await company(user)).name;
    await run("UPDATE companies SET petty_cash_limit = ?, name = ? WHERE id = ?", limit, name, user.company_id);
    return json({ company: await company(user) });
  });

  // ---- offices & team ----
  route("GET", /^\/api\/offices$/, async ({ user }) => {
    const rows = await all(
      `SELECT o.*,
        (SELECT COUNT(*) FROM users u WHERE u.office_id = o.id AND u.active = 1) AS member_count,
        (SELECT name FROM users m WHERE m.office_id = o.id AND m.role = 'office_manager' AND m.active = 1 LIMIT 1) AS manager_name
       FROM offices o WHERE o.company_id = ? ORDER BY o.id`,
      user.company_id,
    );
    if (user.role !== "owner") return json({ offices: rows.filter((o) => o.id === user.office_id) });
    return json({ offices: rows });
  });

  route("POST", /^\/api\/offices$/, async ({ user, body }) => {
    if (user.role !== "owner") throw new ApiError("فقط مدیر شرکت می‌تواند دفتر بسازد.", 403);
    const name = requireText(body.name, "نام دفتر", 80);
    if (await one("SELECT id FROM offices WHERE company_id = ? AND name = ?", user.company_id, name)) {
      throw new ApiError("دفتری با این نام وجود دارد.", 409);
    }
    const officeRow = await run("INSERT INTO offices (company_id, name, created_at) VALUES (?,?,?)", user.company_id, name, now());
    const id = Number(officeRow.lastInsertRowid);
    await notify(user.company_id, user.id, "office_created", "دفتر جدید ساخته شد", name, `office:${id}`);
    return json({ office: await one("SELECT * FROM offices WHERE id = ?", id) });
  });

  route("DELETE", /^\/api\/offices\/(\d+)$/, async ({ user, params }) => {
    if (user.role !== "owner") throw new ApiError("فقط مدیر شرکت می‌تواند دفتر حذف کند.", 403);
    const office = await officeOf(user, params[0]);
    const count = (await one(
      `SELECT (SELECT COUNT(*) FROM appointments WHERE office_id = ?) + (SELECT COUNT(*) FROM tasks WHERE office_id = ?) +
              (SELECT COUNT(*) FROM contacts WHERE office_id = ?) + (SELECT COUNT(*) FROM petty_cash_expenses WHERE office_id = ?) AS c`,
      office.id, office.id, office.id, office.id,
    )).c;
    if (Number(count) > 0) throw new ApiError("این دفتر دادهٔ کاری دارد و حذف نمی‌شود.", 400);
    if ((await all("SELECT id FROM offices WHERE company_id = ?", user.company_id)).length <= 1) {
      throw new ApiError("آخرین دفتر شرکت را نمی‌توان حذف کرد.");
    }
    await run("UPDATE users SET office_id = NULL WHERE office_id = ?", office.id);
    await run("DELETE FROM offices WHERE id = ?", office.id);
    return json({ ok: true });
  });

  route("GET", /^\/api\/offices\/(\d+)\/members$/, async ({ user, params }) => {
    requireFeature(user, "team");
    const office = await officeOf(user, params[0]);
    const members = (await officeMembers(office.id)).map(publicUser);
    return json({ members });
  });

  route("POST", /^\/api\/offices\/(\d+)\/members$/, async ({ user, params, body }) => {
    requireFeature(user, "team");
    const office = await officeOf(user, params[0]);
    const role = body.role === "office_manager" ? "office_manager" : "team";
    if (role === "office_manager" && user.role !== "owner") {
      throw new ApiError("تعیین رئیس دفتر فقط توسط مدیر شرکت انجام می‌شود.", 403);
    }
    if (user.role === "office_manager" && body.permissions !== undefined) {
      throw new ApiError("تعیین دسترسی فقط توسط مدیر شرکت انجام می‌شود.", 403);
    }
    const name = requireText(body.name, "نام", 80);
    const phone = normalizePhone(body.phone);
    if (!phone) throw new ApiError("شمارهٔ موبایل معتبر نیست.");
    if (await one("SELECT id FROM users WHERE phone = ?", phone)) throw new ApiError("این شماره قبلاً ثبت شده است.", 409);
    const tempPin = toLatinDigits(body.temp_pin || "").trim();
    if (!isPin(tempPin)) throw new ApiError("رمز موقت باید ۴ رقم باشد.");
    if (role === "office_manager") {
      const current = await one("SELECT id FROM users WHERE office_id = ? AND role = 'office_manager'", office.id);
      if (current) throw new ApiError("این دفتر رئیس دفتر دارد. اول رئیس فعلی را تغییر دهید.", 409);
    }
    const ts = now();
    const permissions = user.role === "owner" ? readFeatures(body, role) : readFeatures({}, role);
    const tempHash = await hashPin(tempPin);
    const memberRow = await run(
      "INSERT INTO users (company_id, role, name, phone, pin_hash, office_id, active, permissions, created_by_user_id, created_at, updated_at) VALUES (?,?,?,?,?,?,1,?,?,?,?)",
      user.company_id, role, name, phone, tempHash, office.id, permissions, user.id, ts, ts,
    );
    const id = Number(memberRow.lastInsertRowid);
    const owner = await one("SELECT id FROM users WHERE company_id = ? AND role = 'owner'", user.company_id);
    await notify(user.company_id, owner?.id, "member_created", "عضو جدید", `${name} به ${office.name} اضافه شد.`, `member:${id}`);
    return json({ member: publicUser(await one("SELECT * FROM users WHERE id = ?", id)) });
  });

  route("PATCH", /^\/api\/offices\/(\d+)\/manager$/, async ({ user, params, body }) => {
    if (user.role !== "owner") throw new ApiError("فقط مدیر شرکت می‌تواند رئیس دفتر تعیین کند.", 403);
    const office = await officeOf(user, params[0]);
    const userId = body.user_id == null ? null : Number(body.user_id);
    const previous = await one("SELECT * FROM users WHERE office_id = ? AND role = 'office_manager'", office.id);
    if (userId) {
      const target = await one("SELECT * FROM users WHERE id = ? AND company_id = ?", userId, user.company_id);
      if (!target) throw new ApiError("کاربر یافت نشد.", 404);
      if (target.role === "owner") throw new ApiError("مدیر شرکت نمی‌تواند رئیس دفتر شود.");
      const other = await one("SELECT * FROM users WHERE role = 'office_manager' AND office_id = ? AND id != ?", office.id, userId);
      if (other) await run("UPDATE users SET role = 'team' WHERE id = ?", other.id);
      await run("UPDATE users SET role = 'office_manager', office_id = ?, active = 1, updated_at = ? WHERE id = ?", office.id, now(), userId);
    } else if (previous) {
      await run("UPDATE users SET role = 'team', updated_at = ? WHERE id = ?", now(), previous.id);
    }
    return json({ ok: true, members: (await officeMembers(office.id)).map(publicUser) });
  });

  route("PATCH", /^\/api\/users\/(\d+)$/, async ({ user, params, body }) => {
    const target = await one("SELECT * FROM users WHERE id = ? AND company_id = ?", Number(params[0]), user.company_id);
    if (!target) throw new ApiError("کاربر یافت نشد.", 404);
    if (target.role === "owner") throw new ApiError("مدیر شرکت غیرفعال نمی‌شود.", 403);
    if (user.role === "office_manager" && Number(target.office_id) !== Number(user.office_id)) {
      throw new ApiError("این کاربر در دفتر شما نیست.", 403);
    }
    if (user.role === "team") throw new ApiError("دسترسی ندارید.", 403);
    if (body.active !== undefined) {
      const active = body.active ? 1 : 0;
      await run("UPDATE users SET active = ?, updated_at = ? WHERE id = ?", active, now(), target.id);
      if (!active) await run("DELETE FROM sessions WHERE user_id = ?", target.id);
    }
    if (body.name) await run("UPDATE users SET name = ?, updated_at = ? WHERE id = ?", requireText(body.name, "نام", 80), now(), target.id);
    if (body.permissions !== undefined) {
      if (user.role !== "owner") throw new ApiError("تعیین دسترسی فقط توسط مدیر شرکت انجام می‌شود.", 403);
      await run("UPDATE users SET permissions = ?, updated_at = ? WHERE id = ?", readFeatures(body, target.role), now(), target.id);
    }
    return json({ member: publicUser(await one("SELECT * FROM users WHERE id = ?", target.id)) });
  });

  // ---- appointments ----
  async function appointmentQuery(user, from, to, officeId) {
    const params = [user.company_id];
    let sql = `SELECT a.*, o.name AS office_name, COALESCE(c.name, cu.name) AS contact_name,
                 COALESCE(c.phone, cu.phone) AS contact_phone,
                 u.name AS created_by_name
               FROM appointments a JOIN offices o ON o.id = a.office_id
               LEFT JOIN contacts c ON c.id = a.contact_id
               LEFT JOIN users cu ON cu.id = a.contact_user_id
               LEFT JOIN users u ON u.id = a.created_by_user_id
               WHERE a.company_id = ? AND a.date >= ? AND a.date <= ?`;
    params.push(from, to);
    if (user.role !== "owner") {
      sql += " AND a.office_id = ?";
      params.push(user.office_id);
    } else if (officeId) {
      sql += " AND a.office_id = ?";
      params.push(Number(officeId));
    }
    sql += " ORDER BY a.date, a.start_time";
    return await all(sql, ...params);
  }

  route("GET", /^\/api\/appointments$/, async ({ user, url }) => {
    requireFeature(user, "appointments");
    const from = url.searchParams.get("from") || todayISO();
    const to = url.searchParams.get("to") || addDays(todayISO(), 6);
    const rows = await appointmentQuery(user, requireIsoDate(from, "از تاریخ"), requireIsoDate(to, "تا تاریخ"), url.searchParams.get("office_id"));
    const q = String(url.searchParams.get("q") || "").trim().toLowerCase();
    const status = url.searchParams.get("status");
    const filtered = rows.filter((a) => {
      if (status && a.status !== status) return false;
      if (!q) return true;
      return [a.title, a.location, a.note, a.contact_name, a.office_name].some((v) => String(v || "").toLowerCase().includes(q));
    });
    return json({ appointments: filtered });
  });

  route("POST", /^\/api\/appointments$/, async ({ user, body }) => {
    requireFeature(user, "appointments");
    if (user.role === "team") throw new ApiError("ثبت جلسه فقط توسط رئیس دفتر است.", 403);
    const officeId = await resolveOffice(user, body.office_id);
    const title = requireText(body.title, "عنوان جلسه", 160);
    const date = requireIsoDate(body.date, "تاریخ");
    const start = requireTime(body.start_time, "ساعت شروع");
    const end = optionalTime(body.end_time, "ساعت پایان");
    if (end && end <= start) throw new ApiError("ساعت پایان باید بعد از شروع باشد.");
    let contact = { contact_id: null, contact_user_id: null };
    if (body.contact_id) contact = await resolveContactRef(user, body.contact_id);
    // An office manager can ask the owner to approve the meeting. Without that
    // request the meeting starts as confirmed.
    const needsApproval = body.needs_approval === true || body.needs_approval === 1 || body.needs_approval === "1";
    const location = optionalText(body.location, "مکان جلسه", 300);
    const status = needsApproval ? "scheduled" : "confirmed";
    const ts = now();
    const apptRow = await run(
      `INSERT INTO appointments (company_id, office_id, title, contact_id, contact_user_id, date, start_time, end_time, status, needs_approval, location, note, created_by_user_id, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      user.company_id, officeId, title, contact.contact_id, contact.contact_user_id, date, start, end, status, needsApproval ? 1 : 0, location, body.note || null, user.id, ts, ts,
    );
    const id = Number(apptRow.lastInsertRowid);
    if (needsApproval) {
      const ownerRow = await one("SELECT id FROM users WHERE company_id = ? AND role = 'owner' AND active = 1", user.company_id);
      const officeRow = await one("SELECT name FROM offices WHERE id = ?", officeId);
      await notify(user.company_id, ownerRow?.id, "appointment_approval", `جلسه در انتظار تأیید: ${title}`,
        `${officeRow?.name || ""} — ${date} ساعت ${start}`, `approval:appt:${id}`);
    }
    return json({ appointment: await one(
      `SELECT a.*, o.name AS office_name, COALESCE(c.name, cu.name) AS contact_name FROM appointments a
       JOIN offices o ON o.id = a.office_id LEFT JOIN contacts c ON c.id = a.contact_id
       LEFT JOIN users cu ON cu.id = a.contact_user_id WHERE a.id = ?`, id) });
  });

  route("PATCH", /^\/api\/appointments\/(\d+)$/, async ({ user, params, body }) => {
    requireFeature(user, "appointments");
    if (user.role === "team") throw new ApiError("ویرایش جلسه فقط توسط رئیس دفتر است.", 403);
    const appt = await one("SELECT * FROM appointments WHERE id = ? AND company_id = ?", Number(params[0]), user.company_id);
    if (!appt) throw new ApiError("جلسه یافت نشد.", 404);
    await officeOf(user, appt.office_id);
    const updates = [];
    const values = [];
    if (body.needs_approval !== undefined) {
      const want = body.needs_approval === true || body.needs_approval === 1 || body.needs_approval === "1";
      updates.push("needs_approval = ?");
      values.push(want ? 1 : 0);
      if (!want && appt.status === "scheduled") {
        updates.push("status = ?");
        values.push("confirmed");
      }
    }
    if (body.status && body.status !== appt.status) {
      const allowed = APPT_TRANSITIONS[appt.status] || [];
      if (!allowed.includes(body.status)) throw new ApiError("تغییر وضعیت از این مرحله ممکن نیست.");
      updates.push("status = ?");
      values.push(body.status);
    }
    let contentChanged = false;
    if (body.title !== undefined) { const title = requireText(body.title, "عنوان جلسه", 160); if (title !== appt.title) contentChanged = true; updates.push("title = ?"); values.push(title); }
    if (body.date !== undefined) { const date = requireIsoDate(body.date, "تاریخ"); if (date !== appt.date) contentChanged = true; updates.push("date = ?"); values.push(date); }
    if (body.start_time !== undefined) { const start = requireTime(body.start_time, "ساعت شروع"); if (start !== appt.start_time) contentChanged = true; updates.push("start_time = ?"); values.push(start); }
    if (body.end_time !== undefined) { const end = optionalTime(body.end_time, "ساعت پایان"); if ((end || null) !== (appt.end_time || null)) contentChanged = true; updates.push("end_time = ?"); values.push(end); }
    if (body.note !== undefined) { const note = body.note || null; if ((note || null) !== (appt.note || null)) contentChanged = true; updates.push("note = ?"); values.push(note); }
    if (body.location !== undefined) {
      const location = optionalText(body.location, "مکان جلسه", 300);
      if ((location || null) !== (appt.location || null)) contentChanged = true;
      updates.push("location = ?"); values.push(location);
    }
    if (body.contact_id !== undefined) {
      const contact = await resolveContactRef(user, body.contact_id);
      if (Number(contact.contact_id || 0) !== Number(appt.contact_id || 0) || Number(contact.contact_user_id || 0) !== Number(appt.contact_user_id || 0)) contentChanged = true;
      updates.push("contact_id = ?", "contact_user_id = ?");
      values.push(contact.contact_id, contact.contact_user_id);
    }
    if (!updates.length) return json({ appointment: appt });
    updates.push("updated_at = ?"); values.push(now());
    values.push(appt.id);
    await run(`UPDATE appointments SET ${updates.join(", ")} WHERE id = ?`, ...values);
    const updated = await one(
      `SELECT a.*, o.name AS office_name, COALESCE(c.name, cu.name) AS contact_name FROM appointments a
       JOIN offices o ON o.id = a.office_id LEFT JOIN contacts c ON c.id = a.contact_id
       LEFT JOIN users cu ON cu.id = a.contact_user_id WHERE a.id = ?`, appt.id);
    if (contentChanged) {
      // Send a notification to the people of the meeting when its details change.
      const wanted = new Set();
      for (const id of [updated.contact_user_id, updated.created_by_user_id]) {
        const n = Number(id);
        if (n && n !== Number(user.id)) wanted.add(n);
      }
      if (wanted.size) {
        const ids = [...wanted];
        const people = await all(
          `SELECT id FROM users WHERE company_id = ? AND active = 1 AND id IN (${ids.map(() => "?").join(",")})`,
          user.company_id, ...ids,
        );
        const stamp = now();
        const when = `${updated.date} ساعت ${updated.start_time}${updated.end_time ? ` تا ${updated.end_time}` : ""}`;
        for (const person of people) {
          await notify(user.company_id, person.id, "appointment_updated", `جلسه ویرایش شد: ${updated.title}`,
            `${updated.office_name || ""} — ${when}${updated.location ? ` — ${updated.location}` : ""}`, `appt_edit:${updated.id}:${stamp}:${person.id}`);
        }
      }
    }
    return json({ appointment: updated });
  });

  route("DELETE", /^\/api\/appointments\/(\d+)$/, async ({ user, params }) => {
    requireFeature(user, "appointments");
    if (user.role === "team") throw new ApiError("حذف جلسه فقط توسط رئیس دفتر است.", 403);
    const appt = await one("SELECT * FROM appointments WHERE id = ? AND company_id = ?", Number(params[0]), user.company_id);
    if (!appt) throw new ApiError("جلسه یافت نشد.", 404);
    await officeOf(user, appt.office_id);
    await run("DELETE FROM attachments WHERE owner_type = 'appointment' AND owner_id = ?", appt.id);
    await run("DELETE FROM appointments WHERE id = ?", appt.id);
    return json({ ok: true });
  });

  route("POST", /^\/api\/appointments\/(\d+)\/approval$/, async ({ user, params, body }) => {
    if (user.role !== "owner") throw new ApiError("تأیید جلسه فقط توسط مدیر شرکت انجام می‌شود.", 403);
    const appt = await one("SELECT * FROM appointments WHERE id = ? AND company_id = ?", Number(params[0]), user.company_id);
    if (!appt) throw new ApiError("جلسه یافت نشد.", 404);
    if (!Number(appt.needs_approval)) throw new ApiError("این جلسه نیازی به تأیید ندارد.");
    if (appt.status !== "scheduled") throw new ApiError("این جلسه قبلاً بررسی شده است.");
    const approve = body.approve === true || body.approve === 1 || body.approve === "1";
    const status = approve ? "confirmed" : "cancelled";
    await run("UPDATE appointments SET status = ?, updated_at = ? WHERE id = ?", status, now(), appt.id);
    await run("UPDATE notifications SET read_at = ? WHERE user_id = ? AND ref_key = ? AND read_at IS NULL", now(), user.id, `approval:appt:${appt.id}`);
    const manager = await one("SELECT id FROM users WHERE office_id = ? AND role = 'office_manager' AND active = 1", appt.office_id);
    await notify(user.company_id, manager?.id, "appointment_result",
      approve ? `جلسه تأیید شد: ${appt.title}` : `جلسه تأیید نشد: ${appt.title}`,
      `${appt.date} ساعت ${appt.start_time}`, `apptresult:${appt.id}:${status}`);
    return json({ ok: true, status });
  });

  // ---- contacts ----
  route("GET", /^\/api\/contacts$/, async ({ user, url }) => {
    requireFeature(user, "contacts");
    if (user.role === "team") throw new ApiError("مخاطبین فقط برای رئیس دفتر و مدیر شرکت است.", 403);
    const q = String(url.searchParams.get("q") || "").trim();
    const params = [user.company_id];
    let sql = `SELECT c.*, o.name AS office_name,
                 (SELECT COUNT(*) FROM appointments a WHERE a.contact_id = c.id) AS appointment_count,
                 (SELECT MAX(a.date) FROM appointments a WHERE a.contact_id = c.id) AS last_appointment
               FROM contacts c JOIN offices o ON o.id = c.office_id WHERE c.company_id = ?`;
    if (user.role !== "owner") { sql += " AND c.office_id = ?"; params.push(user.office_id); }
    if (url.searchParams.get("office_id") && user.role === "owner") {
      sql += " AND c.office_id = ?"; params.push(Number(url.searchParams.get("office_id")));
    }
    if (q) {
      sql += " AND (c.name LIKE ? OR c.phone LIKE ? OR c.company_name LIKE ? OR c.email LIKE ?)";
      const like = `%${q}%`;
      params.push(like, like, like, like);
    }
    sql += " ORDER BY c.name COLLATE NOCASE LIMIT 300";
    const contacts = await all(sql, ...params);

    // Registered members of the company also show up in the contact list.
    const ROLE_NAMES = { owner: "مدیر شرکت", office_manager: "رئیس دفتر", team: "همکار" };
    const userParams = [user.company_id];
    let userSql = "SELECT id, name, phone, role, office_id FROM users WHERE company_id = ? AND active = 1";
    if (user.role !== "owner") { userSql += " AND (office_id = ? OR role = 'owner')"; userParams.push(user.office_id); }
    if (q) {
      userSql += " AND (name LIKE ? OR phone LIKE ?)";
      const like = `%${q}%`;
      userParams.push(like, like);
    }
    userSql += " ORDER BY name COLLATE NOCASE";
    const members = (await all(userSql, ...userParams)).map((m) => ({
      id: `u${m.id}`,
      user_id: m.id,
      name: m.name,
      phone: m.phone,
      email: null,
      office_id: m.office_id,
      company_name: ROLE_NAMES[m.role] || "عضو شرکت",
      note: null,
      appointment_count: 0,
      last_appointment: null,
      is_user: 1,
    }));
    const merged = [...contacts, ...members].sort((a, b) => String(a.name).localeCompare(String(b.name), "fa"));
    return json({ contacts: merged });
  });

  route("POST", /^\/api\/contacts$/, async ({ user, body }) => {
    requireFeature(user, "contacts");
    if (user.role === "team") throw new ApiError("ثبت مخاطب فقط توسط رئیس دفتر است.", 403);
    const officeId = await resolveOffice(user, body.office_id);
    const name = requireText(body.name, "نام مخاطب", 120);
    const phone = body.phone ? normalizePhone(body.phone) || String(body.phone).trim() : null;
    const contactRow = await run(
      "INSERT INTO contacts (company_id, office_id, name, phone, email, company_name, note, created_by_user_id, created_at) VALUES (?,?,?,?,?,?,?,?,?)",
      user.company_id, officeId, name, phone, body.email || null, body.company_name || null, body.note || null, user.id, now(),
    );
    const id = Number(contactRow.lastInsertRowid);
    return json({ contact: await one("SELECT * FROM contacts WHERE id = ?", id) });
  });

  route("PATCH", /^\/api\/contacts\/(\d+)$/, async ({ user, params, body }) => {
    requireFeature(user, "contacts");
    if (user.role === "team") throw new ApiError("ویرایش مخاطب فقط توسط رئیس دفتر است.", 403);
    const contact = await one("SELECT * FROM contacts WHERE id = ? AND company_id = ?", Number(params[0]), user.company_id);
    if (!contact) throw new ApiError("مخاطب یافت نشد.", 404);
    await officeOf(user, contact.office_id);
    const updates = [];
    const values = [];
    if (body.name !== undefined) { updates.push("name = ?"); values.push(requireText(body.name, "نام مخاطب", 120)); }
    if (body.phone !== undefined) { updates.push("phone = ?"); values.push(body.phone ? normalizePhone(body.phone) || String(body.phone).trim() : null); }
    if (body.email !== undefined) { updates.push("email = ?"); values.push(body.email || null); }
    if (body.company_name !== undefined) { updates.push("company_name = ?"); values.push(body.company_name || null); }
    if (body.note !== undefined) { updates.push("note = ?"); values.push(body.note || null); }
    if (!updates.length) return json({ contact });
    values.push(contact.id);
    await run(`UPDATE contacts SET ${updates.join(", ")} WHERE id = ?`, ...values);
    return json({ contact: await one("SELECT * FROM contacts WHERE id = ?", contact.id) });
  });

  route("DELETE", /^\/api\/contacts\/(\d+)$/, async ({ user, params }) => {
    requireFeature(user, "contacts");
    if (user.role === "team") throw new ApiError("حذف مخاطب فقط توسط رئیس دفتر است.", 403);
    const contact = await one("SELECT * FROM contacts WHERE id = ? AND company_id = ?", Number(params[0]), user.company_id);
    if (!contact) throw new ApiError("مخاطب یافت نشد.", 404);
    await officeOf(user, contact.office_id);
    await run("UPDATE appointments SET contact_id = NULL WHERE contact_id = ?", contact.id);
    await run("UPDATE tasks SET contact_id = NULL WHERE contact_id = ?", contact.id);
    await run("DELETE FROM contacts WHERE id = ?", contact.id);
    return json({ ok: true });
  });

  // ---- tasks ----
  route("GET", /^\/api\/tasks$/, async ({ user, url }) => {
    requireFeature(user, "tasks");
    const params = [user.company_id];
    let sql = `SELECT t.*, u.name AS assignee_name, COALESCE(c.name, cu.name) AS contact_name, o.name AS office_name,
                 u2.name AS creator_name
               FROM tasks t JOIN offices o ON o.id = t.office_id
               LEFT JOIN users u ON u.id = t.assignee_user_id
               LEFT JOIN users u2 ON u2.id = t.created_by_user_id
               LEFT JOIN contacts c ON c.id = t.contact_id
               LEFT JOIN users cu ON cu.id = t.contact_user_id
               WHERE t.company_id = ?`;
    if (user.role !== "owner") { sql += " AND t.office_id = ?"; params.push(user.office_id); }
    else {
      sql += ownerPrivateTaskSql;
      params.push(user.id);
      if (url.searchParams.get("office_id")) { sql += " AND t.office_id = ?"; params.push(Number(url.searchParams.get("office_id"))); }
    }
    if (url.searchParams.get("mine") === "1") { sql += " AND t.assignee_user_id = ?"; params.push(user.id); }
    const status = url.searchParams.get("status");
    if (status === "open") sql += " AND t.status IN ('todo','in_progress')";
    else if (status && TASK_STATUSES.includes(status)) { sql += " AND t.status = ?"; params.push(status); }
    const scope = url.searchParams.get("scope");
    const today = todayISO();
    if (scope === "today") { sql += " AND t.due_date IS NOT NULL AND t.due_date <= ? AND t.status IN ('todo','in_progress')"; params.push(today); }
    if (scope === "week") { sql += " AND t.due_date IS NOT NULL AND t.due_date <= ? AND t.status IN ('todo','in_progress')"; params.push(addDays(today, 7)); }
    if (scope === "nodate") sql += " AND t.due_date IS NULL";
    const priority = url.searchParams.get("priority");
    if (priority && ["low", "medium", "high"].includes(priority)) { sql += " AND t.priority = ?"; params.push(priority); }
    const q = String(url.searchParams.get("q") || "").trim().toLowerCase();
    sql += ` ORDER BY CASE t.status WHEN 'in_progress' THEN 0 WHEN 'todo' THEN 1 WHEN 'done' THEN 2 ELSE 3 END,
             CASE t.priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END,
             COALESCE(t.due_date, '9999-12-31')`;
    let tasks = await all(sql, ...params);
    if (q) {
      tasks = tasks.filter((t) =>
        [t.title, t.note, t.assignee_name, t.contact_name, t.office_name, t.creator_name].some((v) => String(v || "").toLowerCase().includes(q)),
      );
    }
    return json({ tasks });
  });

  route("POST", /^\/api\/tasks$/, async ({ user, body }) => {
    requireFeature(user, "tasks");
    const officeId = await resolveOffice(user, body.office_id);
    if (user.role === "team" && Number(officeId) !== Number(user.office_id)) throw new ApiError("دسترسی ندارید.", 403);
    const title = requireText(body.title, "عنوان وظیفه", 200);
    const dueDate = body.due_date ? requireIsoDate(body.due_date, "مهلت") : null;
    const priority = ["low", "medium", "high"].includes(body.priority) ? body.priority : "medium";
    let assignee = null;
    if (body.assignee_user_id) {
      const target = await one("SELECT id, office_id FROM users WHERE id = ? AND company_id = ? AND active = 1", Number(body.assignee_user_id), user.company_id);
      if (!target) throw new ApiError("مسئول یافت نشد.", 404);
      assignee = target.id;
    }
    const contact = body.contact_id ? await resolveContactRef(user, body.contact_id) : { contact_id: null, contact_user_id: null };
    const ts = now();
    const taskRow = await run(
      `INSERT INTO tasks (company_id, office_id, title, note, due_date, priority, status, assignee_user_id, contact_id, contact_user_id, created_by_user_id, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      user.company_id, officeId, title, body.note || null, dueDate, priority, "todo", assignee,
      contact.contact_id, contact.contact_user_id, user.id, ts, ts,
    );
    const id = Number(taskRow.lastInsertRowid);
    return json({ task: await one("SELECT * FROM tasks WHERE id = ?", id) });
  });

  route("PATCH", /^\/api\/tasks\/(\d+)$/, async ({ user, params, body }) => {
    requireFeature(user, "tasks");
    const task = await one("SELECT * FROM tasks WHERE id = ? AND company_id = ?", Number(params[0]), user.company_id);
    if (!task) throw new ApiError("وظیفه یافت نشد.", 404);
    await officeOf(user, task.office_id);
    if (user.role === "team" && task.assignee_user_id !== user.id && task.created_by_user_id !== user.id) {
      throw new ApiError("این وظیفه به شما سپرده نشده است.", 403);
    }
    const updates = [];
    const values = [];
    if (body.status !== undefined) {
      if (!TASK_STATUSES.includes(body.status)) throw new ApiError("وضعیت معتبر نیست.");
      updates.push("status = ?"); values.push(body.status);
    }
    if (body.title !== undefined) { updates.push("title = ?"); values.push(requireText(body.title, "عنوان وظیفه", 200)); }
    if (body.due_date !== undefined) { updates.push("due_date = ?"); values.push(body.due_date ? requireIsoDate(body.due_date, "مهلت") : null); }
    if (body.priority !== undefined) {
      if (!["low", "medium", "high"].includes(body.priority)) throw new ApiError("اولویت معتبر نیست.");
      updates.push("priority = ?"); values.push(body.priority);
    }
    if (body.assignee_user_id !== undefined && user.role !== "team") {
      updates.push("assignee_user_id = ?"); values.push(body.assignee_user_id ? Number(body.assignee_user_id) : null);
    }
    if (body.note !== undefined) { updates.push("note = ?"); values.push(body.note || null); }
    if (body.contact_id !== undefined) {
      const contact = await resolveContactRef(user, body.contact_id);
      updates.push("contact_id = ?", "contact_user_id = ?");
      values.push(contact.contact_id, contact.contact_user_id);
    }
    if (!updates.length) return json({ task });
    updates.push("updated_at = ?"); values.push(now());
    values.push(task.id);
    await run(`UPDATE tasks SET ${updates.join(", ")} WHERE id = ?`, ...values);
    return json({ task: await one("SELECT * FROM tasks WHERE id = ?", task.id) });
  });

  route("DELETE", /^\/api\/tasks\/(\d+)$/, async ({ user, params }) => {
    requireFeature(user, "tasks");
    const task = await one("SELECT * FROM tasks WHERE id = ? AND company_id = ?", Number(params[0]), user.company_id);
    if (!task) throw new ApiError("وظیفه یافت نشد.", 404);
    await officeOf(user, task.office_id);
    if (user.role === "team" && task.created_by_user_id !== user.id) throw new ApiError("دسترسی ندارید.", 403);
    await run("DELETE FROM tasks WHERE id = ?", task.id);
    return json({ ok: true });
  });

  // ---- petty cash ----
  async function cashSummary(user) {
    const comp = await company(user);
    const limit = Number(comp.petty_cash_limit) || 0;
    const balance = await cashBalance(user.company_id);
    const { from, to } = currentJalaliMonthRange();
    const scopeSql = user.role === "owner" ? "" : " AND e.office_id = ?";
    const scopeParams = user.role === "owner" ? [] : [user.office_id];
    const spent = (await one(
      `SELECT COALESCE(SUM(amount),0) AS t FROM petty_cash_expenses e WHERE e.company_id = ? AND e.date >= ? AND e.date <= ?${scopeSql}`,
      user.company_id, from, to, ...scopeParams,
    )).t;
    const byOffice = await all(
      `SELECT o.id AS office_id, o.name AS office_name, COALESCE(SUM(e.amount),0) AS total
       FROM offices o LEFT JOIN petty_cash_expenses e
         ON e.office_id = o.id AND e.date >= ? AND e.date <= ?
       WHERE o.company_id = ? GROUP BY o.id ORDER BY total DESC`,
      from, to, user.company_id,
    );
    const activity = (await one(
      `SELECT (SELECT COUNT(*) FROM petty_cash_deposits WHERE company_id = ?) +
              (SELECT COUNT(*) FROM petty_cash_expenses WHERE company_id = ?) AS c`,
      user.company_id, user.company_id,
    )).c;
    return {
      balance,
      limit,
      ratio: limit > 0 ? Math.max(0, Math.round((balance / limit) * 100)) : 0,
      low: limit > 0 && Number(activity) > 0 && balance < limit * 0.2,
      spent_this_month: Number(spent),
      month_from: from,
      month_to: to,
      by_office: byOffice,
    };
  }

  route("GET", /^\/api\/petty-cash\/balance$/, async ({ user }) => {
    requireFeature(user, "cash");
    if (user.role === "team") throw new ApiError("تنخواه فقط برای رئیس دفتر و مدیر شرکت است.", 403);
    return json(await cashSummary(user));
  });

  route("GET", /^\/api\/petty-cash\/deposits$/, async ({ user }) => {
    requireFeature(user, "cash");
    if (user.role === "team") throw new ApiError("تنخواه فقط برای رئیس دفتر و مدیر شرکت است.", 403);
    const rows = await all(
      `SELECT d.*, u.name AS created_by_name FROM petty_cash_deposits d
       LEFT JOIN users u ON u.id = d.created_by_user_id WHERE d.company_id = ? ORDER BY d.date DESC, d.id DESC LIMIT 200`,
      user.company_id,
    );
    return json({ deposits: rows });
  });

  route("POST", /^\/api\/petty-cash\/deposits$/, async ({ user, body }) => {
    requireFeature(user, "cash");
    if (user.role === "team") throw new ApiError("واریز تنخواه فقط توسط مدیر شرکت یا رئیس دفتر است.", 403);
    const amount = requireAmount(body.amount);
    const date = requireIsoDate(body.date || todayISO(), "تاریخ", { allowFuture: false });
    await run(
      "INSERT INTO petty_cash_deposits (company_id, amount, note, date, created_by_user_id, created_at) VALUES (?,?,?,?,?,?)",
      user.company_id, amount, body.note || null, date, user.id, now(),
    );
    const comp = await company(user);
    await checkCashWarning(comp);
    return json({ ok: true, summary: await cashSummary(user) });
  });

  route("GET", /^\/api\/petty-cash\/expenses$/, async ({ user, url }) => {
    requireFeature(user, "cash");
    if (user.role === "team") throw new ApiError("تنخواه فقط برای رئیس دفتر و مدیر شرکت است.", 403);
    const params = [user.company_id];
    let sql = `SELECT e.*, o.name AS office_name, u.name AS created_by_name,
                 CASE WHEN e.receipt_image IS NULL THEN 0 ELSE 1 END AS has_receipt,
                 (SELECT COUNT(*) FROM attachments at WHERE at.owner_type = 'expense' AND at.owner_id = e.id) AS attachment_count
               FROM petty_cash_expenses e JOIN offices o ON o.id = e.office_id
               LEFT JOIN users u ON u.id = e.created_by_user_id
               WHERE e.company_id = ?`;
    if (user.role !== "owner") { sql += " AND e.office_id = ?"; params.push(user.office_id); }
    else if (url.searchParams.get("office_id")) { sql += " AND e.office_id = ?"; params.push(Number(url.searchParams.get("office_id"))); }
    const from = url.searchParams.get("from");
    const to = url.searchParams.get("to");
    if (from) { sql += " AND e.date >= ?"; params.push(requireIsoDate(from, "از تاریخ")); }
    if (to) { sql += " AND e.date <= ?"; params.push(requireIsoDate(to, "تا تاریخ")); }
    sql += " ORDER BY e.date DESC, e.id DESC LIMIT 300";
    return json({ expenses: await all(sql, ...params) });
  });

  route("POST", /^\/api\/petty-cash\/expenses$/, async ({ user, body }) => {
    requireFeature(user, "cash");
    if (user.role === "team") throw new ApiError("ثبت هزینه فقط توسط مدیر شرکت یا رئیس دفتر است.", 403);
    const officeId = await resolveOffice(user, body.office_id);
    const amount = requireAmount(body.amount);
    const category = requireText(body.category, "موضوع هزینه", 120);
    const date = requireIsoDate(body.date || todayISO(), "تاریخ", { allowFuture: false });
    const comp = await company(user);
    const limit = Number(comp.petty_cash_limit) || 0;
    const balance = await cashBalance(user.company_id);
    if (balance - amount < 0) {
      throw new ApiError(`موجودی تنخواه کافی نیست. موجودی فعلی: ${balance.toLocaleString("en-US")} تومان`);
    }
    if (limit > 0 && amount > limit) {
      throw new ApiError("مبلغ هزینه از سقف تنخواه شرکت بیشتر است.");
    }
    let receipt = null;
    if (body.receipt_image) {
      if (String(body.receipt_image).length > MAX_RECEIPT) throw new ApiError("حجم تصویر رسید زیاد است.");
      receipt = String(body.receipt_image);
    }
    const expRow = await run(
      `INSERT INTO petty_cash_expenses (company_id, office_id, amount, category, note, receipt_image, date, created_by_user_id, created_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      user.company_id, officeId, amount, category, body.note || null, receipt, date, user.id, now(),
    );
    await checkCashWarning(comp);
    return json({ ok: true, id: Number(expRow.lastInsertRowid), summary: await cashSummary(user) });
  });

  route("GET", /^\/api\/petty-cash\/expenses\/(\d+)\/receipt$/, async ({ user, params }) => {
    requireFeature(user, "cash");
    const expense = await one("SELECT * FROM petty_cash_expenses WHERE id = ? AND company_id = ?", Number(params[0]), user.company_id);
    if (!expense) throw new ApiError("هزینه یافت نشد.", 404);
    const allowed = user.role === "owner" ||
      Number(expense.created_by_user_id) === Number(user.id) ||
      (Number(expense.office_id) === Number(user.office_id) && user.role === "office_manager");
    if (!allowed) throw new ApiError("دسترسی به تصویر رسید ندارید.", 403);
    if (!expense.receipt_image) throw new ApiError("این هزینه رسید تصویری ندارد.", 404);
    return json({ image: expense.receipt_image });
  });

  // ---- monthly expense report ----
  route("GET", /^\/api\/reports\/expenses$/, async ({ user, url }) => {
    requireFeature(user, "cash");
    if (user.role === "team") throw new ApiError("گزارش تنخواه فقط برای رئیس دفتر و مدیر شرکت است.", 403);
    const month = currentJalaliMonthRange();
    const from = url.searchParams.get("from") ? requireIsoDate(url.searchParams.get("from"), "از تاریخ") : month.from;
    const to = url.searchParams.get("to") ? requireIsoDate(url.searchParams.get("to"), "تا تاریخ") : month.to;
    const params = [user.company_id, from, to];
    let sql = `SELECT e.id, e.date, e.amount, e.category, e.note, o.name AS office_name, u.name AS created_by_name,
                 (SELECT COUNT(*) FROM attachments at WHERE at.owner_type = 'expense' AND at.owner_id = e.id) AS attachment_count
               FROM petty_cash_expenses e JOIN offices o ON o.id = e.office_id
               LEFT JOIN users u ON u.id = e.created_by_user_id
               WHERE e.company_id = ? AND e.date >= ? AND e.date <= ?`;
    if (user.role !== "owner") { sql += " AND e.office_id = ?"; params.push(user.office_id); }
    sql += " ORDER BY e.date DESC, e.id DESC";
    const rows = await all(sql, ...params);
    const byCategory = {};
    const byOffice = {};
    let total = 0;
    for (const r of rows) {
      const amount = Number(r.amount) || 0;
      total += amount;
      byCategory[r.category] = (byCategory[r.category] || 0) + amount;
      byOffice[r.office_name] = (byOffice[r.office_name] || 0) + amount;
    }
    return json({
      from, to, total, count: rows.length, expenses: rows,
      by_category: Object.entries(byCategory).map(([category, amount]) => ({ category, amount })).sort((a, b) => b.amount - a.amount),
      by_office: Object.entries(byOffice).map(([office_name, amount]) => ({ office_name, amount })).sort((a, b) => b.amount - a.amount),
    });
  });

  // ---- attachments (files and photos of expenses and appointments) ----
  route("GET", /^\/api\/attachments$/, async ({ user, url }) => {
    const ownerType = String(url.searchParams.get("owner_type") || "");
    const owner = await attachmentOwner(user, ownerType, url.searchParams.get("owner_id"));
    const rows = await all(
      `SELECT a.id, a.owner_type, a.owner_id, a.name, a.mime, a.created_at, u.name AS created_by_name,
              LENGTH(a.data) AS size
       FROM attachments a LEFT JOIN users u ON u.id = a.created_by_user_id
       WHERE a.company_id = ? AND a.owner_type = ? AND a.owner_id = ? ORDER BY a.id`,
      user.company_id, ownerType, owner.id,
    );
    return json({ attachments: rows });
  });

  route("POST", /^\/api\/attachments$/, async ({ user, body }) => {
    const ownerType = String(body.owner_type || "");
    const owner = await attachmentOwner(user, ownerType, body.owner_id);
    if (user.role === "team") throw new ApiError("ثبت پیوست فقط توسط رئیس دفتر یا مدیر شرکت است.", 403);
    const name = requireText(body.name, "نام فایل", 120);
    const mime = String(body.mime || "").trim().toLowerCase();
    if (!/^image\/(png|jpe?g|webp|gif)$/.test(mime) && mime !== "application/pdf") {
      throw new ApiError("فقط عکس یا فایل PDF قابل پیوست است.");
    }
    const data = String(body.data || "");
    if (!data.startsWith(`data:${mime};base64,`) && !data.startsWith("data:image/")) {
      throw new ApiError("فایل پیوست معتبر نیست.");
    }
    if (data.length > MAX_ATTACHMENT) throw new ApiError("حجم فایل پیوست زیاد است. حداکثر هر فایل ۸۰۰ کیلوبایت.");
    const count = (await one(
      "SELECT COUNT(*) AS c FROM attachments WHERE owner_type = ? AND owner_id = ?", ownerType, owner.id,
    )).c;
    if (Number(count) >= MAX_ATTACHMENTS) throw new ApiError(`حداکثر ${MAX_ATTACHMENTS} فایل برای هر مورد مجاز است.`);
    const res = await run(
      "INSERT INTO attachments (company_id, owner_type, owner_id, name, mime, data, created_by_user_id, created_at) VALUES (?,?,?,?,?,?,?,?)",
      user.company_id, ownerType, owner.id, name, mime, data, user.id, now(),
    );
    return json({ attachment: { id: Number(res.lastInsertRowid), owner_type: ownerType, owner_id: owner.id, name, mime } });
  });

  route("GET", /^\/api\/attachments\/(\d+)$/, async ({ user, params }) => {
    const row = await one("SELECT * FROM attachments WHERE id = ? AND company_id = ?", Number(params[0]), user.company_id);
    if (!row) throw new ApiError("پیوست یافت نشد.", 404);
    await attachmentOwner(user, row.owner_type, row.owner_id);
    return json({ attachment: { id: row.id, name: row.name, mime: row.mime, data: row.data } });
  });

  route("DELETE", /^\/api\/attachments\/(\d+)$/, async ({ user, params }) => {
    const row = await one("SELECT * FROM attachments WHERE id = ? AND company_id = ?", Number(params[0]), user.company_id);
    if (!row) throw new ApiError("پیوست یافت نشد.", 404);
    await attachmentOwner(user, row.owner_type, row.owner_id);
    if (user.role === "team") throw new ApiError("حذف پیوست فقط توسط رئیس دفتر یا مدیر شرکت است.", 403);
    await run("DELETE FROM attachments WHERE id = ?", row.id);
    return json({ ok: true });
  });

  // ---- push (system notifications on phone and Windows) ----
  route("GET", /^\/api\/push\/key$/, async () => json({ publicKey: await getVapidPublicKey(db) }));

  route("POST", /^\/api\/push\/subscribe$/, async ({ user, body }) => {
    const sub = body.subscription || body;
    const endpoint = String(sub.endpoint || "").trim();
    const keys = sub.keys || {};
    const p256dh = String(keys.p256dh || "").trim();
    const auth = String(keys.auth || "").trim();
    if (!/^https:\/\/\S+$/i.test(endpoint) || endpoint.length > 1024) {
      throw new ApiError("نشانی اشتراک اعلان معتبر نیست.");
    }
    if (!/^[A-Za-z0-9_-]{20,200}$/.test(p256dh) || !/^[A-Za-z0-9_-]{8,200}$/.test(auth)) {
      throw new ApiError("کلیدهای اشتراک اعلان معتبر نیستند.");
    }
    await run(
      `INSERT INTO push_subscriptions (user_id, company_id, endpoint, p256dh, auth, created_at)
       VALUES (?,?,?,?,?,?)
       ON CONFLICT(endpoint) DO UPDATE SET
         user_id = excluded.user_id, company_id = excluded.company_id,
         p256dh = excluded.p256dh, auth = excluded.auth`,
      user.id, user.company_id, endpoint, p256dh, auth, now(),
    );
    return json({ ok: true });
  });

  route("POST", /^\/api\/push\/unsubscribe$/, async ({ user, body }) => {
    const endpoint = String(body.endpoint || "").trim();
    if (endpoint) await run("DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?", user.id, endpoint);
    else await run("DELETE FROM push_subscriptions WHERE user_id = ?", user.id);
    return json({ ok: true });
  });

  route("POST", /^\/api\/push\/test$/, async ({ user }) => {
    const subs = await all("SELECT id FROM push_subscriptions WHERE user_id = ?", user.id);
    if (!subs.length) throw new ApiError("اعلان روی این دستگاه روشن نیست. اول اعلان‌ها را روشن کنید.");
    await sendPushToUser(db, user.id, {
      kind: "test",
      title: "اعلان آزمایشی دفتر کار من",
      body: "اگر این پیام را می‌بینید، اعلان‌ها درست کار می‌کنند.",
      tag: "test",
    });
    return json({ ok: true, devices: subs.length });
  });

  // ---- notifications ----
  route("GET", /^\/api\/notifications$/, async ({ user, url }) => {
    const onlyUnread = url.searchParams.get("unread") === "1";
    const rows = await all(
      `SELECT * FROM notifications WHERE user_id = ?${onlyUnread ? " AND read_at IS NULL" : ""} ORDER BY id DESC LIMIT 100`,
      user.id,
    );
    const pending = new Set(
      (await all("SELECT id FROM appointments WHERE company_id = ? AND needs_approval = 1 AND status = 'scheduled'", user.company_id))
        .map((r) => Number(r.id)),
    );
    const notifications = rows.map((n) => {
      const match = /^approval:appt:(\d+)$/.exec(String(n.ref_key || ""));
      if (!match) return n;
      const apptId = Number(match[1]);
      return { ...n, appointment_id: apptId, actionable: user.role === "owner" && pending.has(apptId) };
    });
    const unread = (await one("SELECT COUNT(*) AS c FROM notifications WHERE user_id = ? AND read_at IS NULL", user.id)).c;
    return json({ notifications, unread: Number(unread) });
  });

  route("POST", /^\/api\/notifications\/read-all$/, async ({ user }) => {
    await run("UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL", now(), user.id);
    return json({ ok: true });
  });

  route("PATCH", /^\/api\/notifications\/(\d+)\/read$/, async ({ user, params }) => {
    await run("UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ?", now(), Number(params[0]), user.id);
    return json({ ok: true });
  });

  // ---- users ----
  route("GET", /^\/api\/users$/, async ({ user }) => {
    const perms = featuresOf(user);
    if (!perms.includes("tasks") && !perms.includes("team")) {
      throw new ApiError("این بخش برای شما فعال نیست.", 403);
    }
    const rows = await all(
      user.role === "owner"
        ? "SELECT * FROM users WHERE company_id = ? AND role != 'owner' ORDER BY role DESC, name"
        : "SELECT * FROM users WHERE office_id = ? AND role != 'owner' ORDER BY role DESC, name",
      user.role === "owner" ? user.company_id : user.office_id,
    );
    return json({ users: rows.map(publicUser) });
  });

  // ---- dashboard ----
  route("GET", /^\/api\/dashboard$/, async ({ user }) => {
    await generateReminders(user);
    const today = todayISO();
    const perms = featuresOf(user);
    const apptOfficeSql = user.role === "owner" ? "" : " AND a.office_id = ?";
    const taskOfficeSql = user.role === "owner" ? "" : " AND t.office_id = ?";
    const officeParams = user.role === "owner" ? [] : [user.office_id];

    const todayAppointments = perms.includes("appointments")
      ? await all(
          `SELECT a.*, o.name AS office_name, COALESCE(c.name, cu.name) AS contact_name FROM appointments a
           JOIN offices o ON o.id = a.office_id LEFT JOIN contacts c ON c.id = a.contact_id
           LEFT JOIN users cu ON cu.id = a.contact_user_id
           WHERE a.company_id = ? AND a.date = ? AND a.status != 'cancelled'${apptOfficeSql}
           ORDER BY a.start_time`,
          user.company_id, today, ...officeParams,
        )
      : [];
    let dueScopeSql = "";
    const dueParams = [user.company_id, today];
    if (user.role === "team") {
      dueScopeSql = " AND (t.assignee_user_id = ? OR t.created_by_user_id = ?)";
      dueParams.push(user.id, user.id);
    } else if (user.role === "owner") {
      dueScopeSql = ownerPrivateTaskSql;
      dueParams.push(user.id);
    } else {
      dueScopeSql = taskOfficeSql;
      dueParams.push(user.office_id);
    }
    dueParams.push(today);
    const dueTasks = perms.includes("tasks")
      ? await all(
          `SELECT t.*, u.name AS assignee_name, o.name AS office_name FROM tasks t
           JOIN offices o ON o.id = t.office_id LEFT JOIN users u ON u.id = t.assignee_user_id
           WHERE t.company_id = ? AND t.status IN ('todo','in_progress') AND t.due_date IS NOT NULL AND t.due_date <= ?
           ${dueScopeSql}
           ORDER BY CASE WHEN t.due_date < ? THEN 0 ELSE 1 END, t.priority DESC LIMIT 8`,
          ...dueParams,
        )
      : [];
    const unread = (await one("SELECT COUNT(*) AS c FROM notifications WHERE user_id = ? AND read_at IS NULL", user.id)).c;
    const lastExpense = perms.includes("cash")
      ? await one(
          `SELECT e.*, o.name AS office_name FROM petty_cash_expenses e JOIN offices o ON o.id = e.office_id
           WHERE e.company_id = ?${user.role === "owner" ? "" : " AND e.office_id = ?"} ORDER BY e.date DESC, e.id DESC LIMIT 1`,
          user.company_id, ...officeParams,
        )
      : null;
    const lastContact = perms.includes("contacts")
      ? await one(
          `SELECT c.*, o.name AS office_name FROM contacts c JOIN offices o ON o.id = c.office_id
           WHERE c.company_id = ?${user.role === "owner" ? "" : " AND c.office_id = ?"} ORDER BY c.id DESC LIMIT 1`,
          user.company_id, ...officeParams,
        )
      : null;
    const summary = perms.includes("cash") ? await cashSummary(user) : null;

    // "my work": only the tasks and plans of the person who is logged in.
    const myTasks = perms.includes("tasks")
      ? await all(
          `SELECT t.*, u.name AS assignee_name, o.name AS office_name FROM tasks t
           JOIN offices o ON o.id = t.office_id LEFT JOIN users u ON u.id = t.assignee_user_id
           WHERE t.company_id = ? AND t.status IN ('todo','in_progress')
             AND (t.assignee_user_id = ? OR t.created_by_user_id = ?)
           ORDER BY CASE WHEN t.due_date IS NULL THEN 2 WHEN t.due_date < ? THEN 0 ELSE 1 END,
                    CASE t.priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END LIMIT 6`,
          user.company_id, user.id, user.id, today,
        )
      : [];
    const myAppointments = perms.includes("appointments")
      ? await all(
          `SELECT a.*, o.name AS office_name, COALESCE(c.name, cu.name) AS contact_name FROM appointments a
           JOIN offices o ON o.id = a.office_id LEFT JOIN contacts c ON c.id = a.contact_id
           LEFT JOIN users cu ON cu.id = a.contact_user_id
           WHERE a.company_id = ? AND a.created_by_user_id = ? AND a.date >= ? AND a.status != 'cancelled'
           ORDER BY a.date, a.start_time LIMIT 6`,
          user.company_id, user.id, today,
        )
      : [];

    return json({
      today,
      today_appointments: todayAppointments,
      due_tasks: dueTasks,
      my_tasks: myTasks,
      my_appointments: myAppointments,
      unread: Number(unread),
      features: perms,
      cash: summary,
      last_expense: lastExpense,
      last_contact: lastContact,
    });
  });

  // ---------- dispatcher ----------
  async function handle(req, url) {
    if (!url.pathname.startsWith("/api/")) return null;
    const user = await currentUser(req);
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const match = url.pathname.match(r.pattern);
      if (!match) continue;
      if (r.auth && !user) return json({ error: "برای ادامه وارد حساب شوید." }, 401);
      try {
        const body = req.method === "GET" || req.method === "DELETE" ? {} : await readJson(req);
        return await r.handler({ req, url, params: match.slice(1), body, user });
      } catch (error) {
        if (error instanceof ApiError) return json({ error: error.message }, error.status);
        console.error("api error:", error);
        return json({ error: "خطای داخلی سرور رخ داد." }, 500);
      }
    }
    return json({ error: "مسیر یافت نشد." }, 404);
  }

  return handle;
}
