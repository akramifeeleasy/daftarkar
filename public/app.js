import * as J from "/jalali.js";

const $root = document.getElementById("root");
const $modal = document.getElementById("modal-root");
const $toast = document.getElementById("toast");

const state = {
  me: null,
  company: null,
  offices: [],
  unread: 0,
  smsSandbox: false,
  route: "today",
  authMode: "login",
  forgotStep: 1,
  forgotPhone: "",
  taskFilter: "open",
  taskQuery: "",
  taskPriority: "",
  apptQuery: "",
  apptStatus: "",
  reportOffset: 0,
  report: null,
  expenses: [],
  cashTab: "expenses",
  contactsQuery: "",
  calendarFrom: null,
  appointments: [],
  tasks: [],
  contacts: [],
  users: [],
  errors: {},
  token: 0,
};

/* ---------------- helpers ---------------- */
const esc = (v) =>
  String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const el = (id) => document.getElementById(id);
const val = (id) => {
  const node = el(id);
  return node ? node.value.trim() : "";
};
const nowClock = () => {
  const n = new Date();
  return `${String(n.getHours()).padStart(2, "0")}:${String(n.getMinutes()).padStart(2, "0")}`;
};
const minutesUntil = (time) => {
  const [h, m] = String(time || "").split(":").map(Number);
  if (Number.isNaN(h) || Number.isNaN(m)) return 0;
  const n = new Date();
  return h * 60 + m - (n.getHours() * 60 + n.getMinutes());
};
const meetingState = (a) => {
  const diff = minutesUntil(a.start_time);
  if (diff > 0) return { text: `شروع در ${J.faNum(diff)} دقیقه`, cls: "st-scheduled" };
  if (!a.end_time || minutesUntil(a.end_time) > 0) return { text: "در حال برگزاری", cls: "st-confirmed" };
  return { text: "تمام شد", cls: "st-completed" };
};
/* Count meetings that overlap in today's agenda. */
const clashCount = (list) => {
  const sorted = [...list].sort((a, b) => String(a.start_time).localeCompare(String(b.start_time)));
  let n = 0;
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i - 1].end_time && sorted[i - 1].end_time > sorted[i].start_time) n += 1;
  }
  return n;
};
/* Wire-bound notebook mark, drawn inside the orange square. */
const NOTEBOOK_MARK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8" y="3.5" width="11.5" height="17" rx="2.4"/><path d="M4.5 7.5H9M4.5 12H9M4.5 16.5H9"/><path d="M11.5 9.5h5M11.5 14h3.5"/></svg>';
const roleLabel = (role) =>
  ({ owner: "مدیر شرکت", office_manager: "رئیس دفتر", team: "همکار دفتر" })[role] || role;
/* Put the job-title tag above the name, next to the date line. */
const helloMeta = (dateText) => `<div class="hello-meta"><small>${dateText}</small><span class="role-pill inline">${esc(roleLabel(state.me.role))}</span></div>`;
const helloName = () => `<h1>سلام ${esc(state.me.name)}</h1>`;
const sortByTime = (list) =>
  [...list].sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")) || String(a.start_time || "").localeCompare(String(b.start_time || "")));

/* Features that the owner can switch on or off for each member. */
const FEATURE_LABELS = {
  appointments: "جلسات و تقویم",
  tasks: "وظایف",
  contacts: "مخاطبین",
  cash: "تنخواه",
  team: "اعضا و تیم",
};
const FEATURE_ORDER = Object.keys(FEATURE_LABELS);
const where = (v) => String(v ?? "").trim();
const menuKeys = () => (state.me && state.me.permissions ? FEATURE_ORDER.filter((k) => state.me.permissions.includes(k)) : []);
const canFeature = (key) => (state.me ? state.me.role === "owner" || menuKeys().includes(key) : false);
const dashboardHidden = () => (state.me && state.me.dashboard_hidden) || [];
/* A feature stays on the dashboard only if it is allowed and not moved to the menu. */
const onDashboard = (key) => canFeature(key) && !dashboardHidden().includes(key);
const FEATURE_ROUTES = { appointments: "calendar", tasks: "tasks", contacts: "contacts", cash: "cash" };
const FEATURE_ICONS = { appointments: "calendar", tasks: "check", contacts: "users", cash: "wallet" };
const featureChips = (member) => {
  const list = member.permissions || [];
  if (!list.length) return `<span class="muted small">بدون دسترسی</span>`;
  return list.map((k) => `<span class="chip feat">${FEATURE_LABELS[k] || k}</span>`).join("");
};

const STATUS_LABEL = {
  scheduled: "رزرو شده",
  confirmed: "تأیید شده",
  completed: "انجام شده",
  cancelled: "لغو شده",
  no_show: "نبوده",
};
const TASK_STATUS_LABEL = { todo: "در انتظار", in_progress: "در حال انجام", done: "انجام شد", cancelled: "لغو شده" };
const PRIORITY_LABEL = { low: "کم", medium: "متوسط", high: "زیاد" };

async function api(path, { method = "GET", body } = {}) {
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try {
    data = await res.json();
  } catch {
    data = {};
  }
  if (!res.ok) {
    if (res.status === 401 && state.me) {
      state.me = null;
      renderAuth();
    }
    const err = new Error(data.error || "ارتباط با سرور برقرار نشد.");
    err.status = res.status;
    throw err;
  }
  return data;
}

let toastTimer;
function toast(message, type = "ok") {
  $toast.textContent = message;
  $toast.className = `toast show ${type}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    $toast.className = "toast";
  }, 2800);
}

/* ---------------- system notifications (Web Push) ---------------- */
const pushSupported = () =>
  typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

function pushKeyBytes(value) {
  const base64 = (value + "=".repeat((4 - (value.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
}

async function pushStateInfo() {
  if (!pushSupported()) return { supported: false, subscribed: false, permission: "unsupported" };
  let subscribed = false;
  try {
    const reg = await navigator.serviceWorker.ready;
    subscribed = Boolean(await reg.pushManager.getSubscription());
  } catch {
    subscribed = false;
  }
  return { supported: true, subscribed, permission: Notification.permission };
}

async function enablePush() {
  if (!pushSupported()) throw new Error("این مرورگر از اعلان سیستمی پشتیبانی نمی‌کند.");
  const permission = await Notification.requestPermission();
  if (permission !== "granted") throw new Error("اجازهٔ اعلان داده نشد. از تنظیمات مرورگر اجازه دهید.");
  let sub;
  try {
    const reg = await navigator.serviceWorker.ready;
    const { publicKey } = await api("/api/push/key");
    sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: pushKeyBytes(publicKey),
      });
    }
  } catch {
    throw new Error("روشن کردن اعلان در این مرورگر ممکن نشد. در آیفون اول برنامه را به صفحهٔ اصلی اضافه کنید.");
  }
  const data = sub.toJSON();
  await api("/api/push/subscribe", {
    method: "POST",
    body: { subscription: { endpoint: data.endpoint, keys: { p256dh: data.keys?.p256dh, auth: data.keys?.auth } } },
  });
}

async function disablePush() {
  if (!pushSupported()) return;
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    await api("/api/push/unsubscribe", { method: "POST", body: sub ? { endpoint: sub.endpoint } : {} });
    if (sub) await sub.unsubscribe();
  } catch {
    /* ignore */
  }
}

function pushCard(info) {
  const head = `<div style="display:flex;align-items:center;gap:8px;margin-bottom:6px"><span style="color:var(--accent-2)">${icon("bell")}</span><strong>اعلان روی گوشی و ویندوز</strong></div>`;
  if (!info.supported) {
    return `<div class="card push-card">${head}<p class="muted small">این مرورگر اعلان سیستمی را پشتیبانی نمی‌کند. در آیفون، برنامه را به صفحهٔ اصلی اضافه کنید و از همان‌جا باز کنید.</p></div>`;
  }
  if (info.permission === "denied") {
    return `<div class="card push-card">${head}<p class="muted small">اعلان در مرورگر مسدود شده است. از تنظیمات سایت در مرورگر، اجازهٔ اعلان را روشن کنید.</p></div>`;
  }
  if (info.subscribed) {
    return `<div class="card push-card">${head}
      <p class="muted small" style="margin-bottom:10px">اعلان‌ها روشن است. پیام‌های دفتر کار من روی این دستگاه نشان داده می‌شود، حتی وقتی برنامه باز نیست.</p>
      <div class="row-2">
        <button class="btn ghost sm" data-action="push-test">${icon("bell")}ارسال آزمایشی</button>
        <button class="btn ghost sm" data-action="push-off">خاموش کردن</button>
      </div>
    </div>`;
  }
  return `<div class="card push-card">${head}
    <p class="muted small" style="margin-bottom:10px">با روشن کردن اعلان‌ها، پیام دفتر کار من روی گوشی و ویندوز نشان داده می‌شود؛ حتی وقتی برنامه بسته است. در آیفون اول برنامه را به صفحهٔ اصلی اضافه کنید.</p>
    <button class="btn primary sm block" data-action="push-on">${icon("bell")}روشن کردن اعلان‌ها</button>
  </div>`;
}

const ICONS = {
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M8 3v4M16 3v4M3 11h18"/>',
  check: '<circle cx="12" cy="12" r="9"/><path d="M8.5 12.5l2.5 2.5 4.5-5"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.7-3.4 3.3-5.5 6.5-5.5s5.8 2.1 6.5 5.5"/><path d="M17 5.2a3.3 3.3 0 0 1 0 6.4M18.5 14.6c2 .7 3.3 2.5 3.7 5.4"/>',
  wallet: '<rect x="3" y="6" width="18" height="13" rx="3"/><path d="M3 10h18M16.5 14.5h1.5"/>',
  bell: '<path d="M18 15V10a6 6 0 1 0-12 0v5l-1.5 3h15z"/><path d="M9.5 21h5"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>',
  logout: '<path d="M15 12H4M8 8l-4 4 4 4"/><path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4"/>',
  building: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M9 8h2M13 8h2M9 12h2M13 12h2M9 16h6"/>',
  trash: '<path d="M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13"/>',
  edit: '<path d="M4 20h4l10-10-4-4L4 16z"/><path d="M14 6l4 4"/>',
  camera: '<rect x="3" y="7" width="18" height="13" rx="3"/><circle cx="12" cy="13" r="4"/><path d="M9 7l1.5-2.5h3L15 7"/>',
  chevron: '<path d="M9 5l7 7-7 7"/>',
  back: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  alert: '<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17h.01"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  phone: '<path d="M6 3h3l1.7 4.3-2 1.6a12 12 0 0 0 5.4 5.4l1.6-2L20 14v3a3 3 0 0 1-3 3A15 15 0 0 1 3 6a3 3 0 0 1 3-3z"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c1-4 4-6 8-6s7 2 8 6"/>',
  clip: '<path d="M21 11l-8.5 8.5a5 5 0 0 1-7-7L14 4a3.5 3.5 0 0 1 5 5L10.5 17.5a2 2 0 0 1-3-3L15 7"/>',
  download: '<path d="M12 4v12M7 12l5 5 5-5M4 20h16"/>',
  shield: '<path d="M12 3l8 3v6c0 5-3.4 8.3-8 9-4.6-.7-8-4-8-9V6z"/><path d="M9 12l2 2 4-4"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M12 2.5v2.2M12 19.3v2.2M4.2 4.2l1.6 1.6M18.2 18.2l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.2 19.8l1.6-1.6M18.2 5.8l1.6-1.6"/>',
  chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/>',
};
const icon = (name, cls = "") =>
  `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ""}</svg>`;

/* ---------------- navigation history ---------------- */
/* Every screen and modal adds one history step. Back closes a modal or returns
   to the previous screen. At the dashboard a first Back shows an exit warning
   and a second Back within the window leaves the app. */
const navStack = [];
let modalOnHistory = false;
let onExitBase = false;
let exitUntil = 0;
let exitTimer = null;
let ignoreNextPop = false;
const EXIT_WINDOW = 2500;

const snapshot = () => ({
  route: state.route,
  calendarFrom: state.calendarFrom,
  taskFilter: state.taskFilter,
  cashTab: state.cashTab,
  contactsQuery: state.contactsQuery,
  taskQuery: state.taskQuery,
  taskPriority: state.taskPriority,
  apptQuery: state.apptQuery,
  apptStatus: state.apptStatus,
});

function initNav() {
  navStack.length = 0;
  modalOnHistory = false;
  onExitBase = false;
  exitUntil = 0;
  clearTimeout(exitTimer);
  history.replaceState({ dk: "base" }, "", location.pathname);
  history.pushState({ dk: "guard" }, "", location.pathname);
}

/* After an exit warning the pointer sits on the base entry; put the guard back
   before any new in-app move so the next Back warns again. */
function ensureGuard() {
  if (!onExitBase) return;
  history.pushState({ dk: "guard" }, "");
  onExitBase = false;
  exitUntil = 0;
  clearTimeout(exitTimer);
}

function goRoute(d) {
  const prev = snapshot();
  const next = { ...prev, route: d.route };
  if (d.route === "calendar") next.calendarFrom = d.day === "tomorrow" ? J.addDays(J.todayISO(), 1) : J.todayISO();
  if (d.route === "tasks" && d.filter) next.taskFilter = d.filter;
  const changed = next.route !== prev.route || next.calendarFrom !== prev.calendarFrom || next.taskFilter !== prev.taskFilter;
  closeModalDom();
  if (modalOnHistory) {
    modalOnHistory = false;
    history.replaceState({ dk: "screen" }, "");
  } else if (changed) {
    ensureGuard();
    history.pushState({ dk: "screen" }, "");
  }
  if (changed) navStack.push(prev);
  Object.assign(state, next);
  render();
}

/* ---------------- modal ---------------- */
function openModal({ title, body, footer = "" }) {
  $modal.innerHTML = `
    <div class="modal-backdrop">
      <div class="modal" role="dialog" aria-modal="true" aria-label="${esc(title)}">
        <div class="modal-head">
          <h3>${esc(title)}</h3>
          <button class="icon-btn" data-action="close-modal" aria-label="بستن">${icon("x")}</button>
        </div>
        <div class="modal-body">${body}</div>
        ${footer ? `<div class="divider"></div>${footer}` : ""}
      </div>
    </div>`;
  if (!modalOnHistory) {
    ensureGuard();
    history.pushState({ dk: "modal" }, "");
    modalOnHistory = true;
  }
  $modal.classList.add("open");
  document.body.classList.add("locked");
  const backdrop = $modal.querySelector(".modal-backdrop");
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) closeModal();
  });
}

function closeModalDom() {
  $modal.innerHTML = "";
  $modal.classList.remove("open");
  document.body.classList.remove("locked");
}

function closeModal() {
  closeModalDom();
  if (modalOnHistory) {
    modalOnHistory = false;
    ignoreNextPop = true;
    history.back();
  }
}

window.addEventListener("popstate", () => {
  if (ignoreNextPop) {
    ignoreNextPop = false;
    return;
  }
  if (!state.me) return;
  if (modalOnHistory) {
    modalOnHistory = false;
    closeModalDom();
    return;
  }
  if (onExitBase) {
    // Moved forward onto the guard entry; disarm the exit warning.
    onExitBase = false;
    exitUntil = 0;
    clearTimeout(exitTimer);
    if (history.state?.dk !== "guard") history.pushState({ dk: "guard" }, "");
    return;
  }
  if (navStack.length) {
    Object.assign(state, navStack.pop());
    render();
    return;
  }
  // Root dashboard: first Back warns, a second Back within the window exits.
  onExitBase = true;
  exitUntil = Date.now() + EXIT_WINDOW;
  clearTimeout(exitTimer);
  exitTimer = setTimeout(() => {
    if (onExitBase && Date.now() >= exitUntil) ensureGuard();
  }, EXIT_WINDOW);
  toast("برای خروج دوباره بک را بزنید");
});

const backHomeRow = `<div class="back-row"><button class="btn ghost sm back-home" data-action="home">${icon("back")}بازگشت به داشبورد</button></div>`;

function confirmDialog(message, onYes, { yes = "تأیید و حذف", no = "انصراف" } = {}) {
  openModal({
    title: "تأیید",
    body: `<p class="muted">${esc(message)}</p>`,
    footer: `<div class="row-2">
      <button class="btn ghost" data-action="close-modal">${no}</button>
      <button class="btn danger" id="confirm-yes">${yes}</button>
    </div>`,
  });
  el("confirm-yes").addEventListener("click", async () => {
    try {
      await onYes();
      closeModal();
    } catch (err) {
      toast(err.message, "error");
    }
  });
}

/* ---------------- date field ---------------- */
function dateField(id, iso = J.todayISO()) {
  const { jy, jm, jd } = J.isoToJ(iso);
  const now = J.isoToJ(J.todayISO());
  const years = [];
  for (let y = now.jy - 2; y <= now.jy + 1; y += 1) years.push(y);
  if (!years.includes(jy)) years.push(jy);
  const days = J.jalaliMonthDays(jy, jm);
  let dayOpts = "";
  for (let d = 1; d <= days; d += 1) dayOpts += `<option value="${d}" ${d === jd ? "selected" : ""}>${J.faNum(d)}</option>`;
  return `<div class="datefield" id="${id}">
    <select data-k="d" aria-label="روز">${dayOpts}</select>
    <select data-k="m" aria-label="ماه">${J.MONTHS.map((m, i) => `<option value="${i + 1}" ${i + 1 === jm ? "selected" : ""}>${m}</option>`).join("")}</select>
    <select data-k="y" aria-label="سال">${years.map((y) => `<option value="${y}" ${y === jy ? "selected" : ""}>${J.faNum(y)}</option>`).join("")}</select>
  </div>`;
}

function readDate(id) {
  const box = el(id);
  const y = Number(box.querySelector('[data-k="y"]').value);
  const m = Number(box.querySelector('[data-k="m"]').value);
  const d = Math.min(Number(box.querySelector('[data-k="d"]').value), J.jalaliMonthDays(y, m));
  return J.jToISO(y, m, d);
}

function syncDateField(box) {
  const y = Number(box.querySelector('[data-k="y"]').value);
  const m = Number(box.querySelector('[data-k="m"]').value);
  const daySelect = box.querySelector('[data-k="d"]');
  const current = Number(daySelect.value) || 1;
  const days = J.jalaliMonthDays(y, m);
  let html = "";
  for (let d = 1; d <= days; d += 1) html += `<option value="${d}" ${d === Math.min(current, days) ? "selected" : ""}>${J.faNum(d)}</option>`;
  daySelect.innerHTML = html;
}

/* ---------------- shared components ---------------- */
const canWrite = () => state.me && state.me.role !== "team";

const pad2 = (n) => String(n).padStart(2, "0");
/* Read a 24-hour time from text: "9", "930", "09:30" → "09:30". */
function readTimeValue(raw) {
  const text = J.toLatinDigits(raw).replace(/[^\d:]/g, "");
  let h = "";
  let m = "";
  if (/^\d{1,2}$/.test(text)) { h = text; m = "00"; }
  else if (/^\d{3,4}$/.test(text)) { h = text.slice(0, -2); m = text.slice(-2); }
  else if (/^\d{1,2}:\d{1,2}$/.test(text)) { [h, m] = text.split(":"); }
  else return "";
  h = Number(h);
  m = Number(m);
  if (h > 23 || m > 59) return "";
  return `${pad2(h)}:${pad2(m)}`;
}
function readTimeField(id) {
  return readTimeValue(val(id));
}
/* A plain field like the old one, but always typed and shown as 24 hours. */
function timeField(id, value = "09:00") {
  return `<input id="${id}" class="time-input" type="text" inputmode="numeric" autocomplete="off" dir="ltr" maxlength="5" placeholder="14:30" value="${esc(value)}" />`;
}

/* Contact value of a meeting or task: a saved contact ("12") or a member ("u5"). */
const contactRef = (x) => (x && x.contact_user_id ? `u${x.contact_user_id}` : x && x.contact_id ? String(x.contact_id) : "");

function apptItem(a, { showDate = false } = {}) {
  return `<button class="item" data-action="appt-detail" data-id="${a.id}">
    <div class="time">${J.faNum(a.start_time)}${a.end_time ? `<small>${J.faNum(a.end_time)}</small>` : ""}</div>
    <div class="grow">
      <strong>${esc(a.title)}</strong>
      <span class="meta">${showDate ? `${J.formatJalaliShort(a.date)} • ` : ""}${esc(a.office_name || "")}${a.contact_name ? ` • ${esc(a.contact_name)}` : ""}${a.location ? ` • ${esc(a.location)}` : ""}</span>
    </div>
    <span class="chip st-${a.status}">${STATUS_LABEL[a.status] || a.status}</span>
  </button>`;
}

function taskItem(t, { showOffice = false } = {}) {
  const done = t.status === "done";
  const overdue = t.due_date && t.due_date < J.todayISO() && !done && t.status !== "cancelled";
  return `<div class="item ${done ? "task-done" : ""}" data-action="task-detail" data-id="${t.id}">
    <button class="task-dot ${done ? "done" : t.status === "in_progress" ? "progress" : ""}" data-action="task-toggle"
      data-id="${t.id}" data-status="${t.status}" aria-label="تغییر وضعیت">${icon("check")}</button>
    <div class="grow">
      <strong class="title">${esc(t.title)}</strong>
      <span class="meta">
        ${t.due_date ? `<span style="color:${overdue ? "var(--red)" : "inherit"}">${overdue ? "سررسید گذشته • " : ""}${J.formatJalaliShort(t.due_date)}</span>` : "بدون مهلت"}
        ${t.assignee_name ? ` • ${esc(t.assignee_name)}` : ""}
        ${showOffice && t.office_name ? ` • ${esc(t.office_name)}` : ""}
      </span>
    </div>
    <span class="chip pr-${t.priority}">${PRIORITY_LABEL[t.priority]}</span>
  </div>`;
}

function cashProgress(balance, limit) {
  const pct = limit > 0 ? Math.max(0, Math.min(100, Math.round((balance / limit) * 100))) : 0;
  return `<div class="progress ${pct < 20 ? "low" : ""}"><i style="width:${pct}%"></i></div>`;
}

function layout(content) {
  const role = state.me.role;
  const canWriteTab = role !== "team";
  const tabs = [["today", "امروز", "sun"]];
  if (onDashboard("appointments")) tabs.push(["calendar", "تقویم", "calendar"]);
  if (onDashboard("tasks")) tabs.push(["tasks", "وظایف", "check"]);
  if (onDashboard("contacts") && canWriteTab) tabs.push(["contacts", "مخاطبین", "users"]);
  if (onDashboard("cash") && canWriteTab) tabs.push(["cash", "تنخواه", "wallet"]);
  tabs.push(["notifications", "اعلان‌ها", "bell"]);
  return `<div class="app">
    <header class="topbar">
      <div class="brand">
        <span class="mark">${NOTEBOOK_MARK}</span>
        <div class="brand-text"><strong>دفتر کار من</strong><small>${esc(state.company?.name || "")}</small></div>
      </div>
      <div class="top-actions">
        <button class="icon-btn" data-action="go" data-route="notifications" aria-label="اعلان‌ها">
          ${icon("bell")}<span id="unread-badge">${state.unread ? `<span class="badge">${J.faNum(state.unread)}</span>` : ""}</span>
        </button>
        <button class="icon-btn" data-action="menu" aria-label="منو">${icon("menu")}</button>
      </div>
    </header>
    <main class="view">${content}</main>
    <nav class="tabbar">
      ${tabs.map(([r, label, ic]) => `<button class="tab ${state.route === r ? "active" : ""}" data-action="go" data-route="${r}">${icon(ic)}<span>${label}</span></button>`).join("")}
    </nav>
  </div>`;
}

function updateBadge() {
  const holder = el("unread-badge");
  if (!holder) return;
  holder.innerHTML = state.unread ? `<span class="badge">${J.faNum(state.unread)}</span>` : "";
}

/* ---------------- auth ---------------- */
function renderAuth() {
  const mode = state.authMode;
  const body =
    mode === "register"
      ? `<form data-form="register">
          <label class="field"><span>نام شرکت</span><input id="company_name" type="text" placeholder="مثلاً شرکت آریا" required /></label>
          <label class="field"><span>نام و نام خانوادگی مدیر</span><input id="owner_name" type="text" placeholder="مثلاً علی رضایی" required /></label>
          <label class="field"><span>شمارهٔ موبایل</span><input id="phone" class="phone-input" type="tel" inputmode="tel" placeholder="09121234567" required /></label>
          <label class="field"><span>رمز ۴ رقمی</span><input id="pin" class="pin-input" type="password" inputmode="numeric" maxlength="4" placeholder="••••" required /></label>
          <button class="btn primary block" type="submit">ساخت شرکت و شروع</button>
          <p class="auth-foot">با ثبت‌نام، دفتر «دفتر اصلی» ساخته می‌شود.</p>
        </form>`
      : mode === "forgot"
        ? state.forgotStep === 1
          ? `<form data-form="forgot">
              <label class="field"><span>شمارهٔ موبایل حساب</span><input id="phone" class="phone-input" type="tel" inputmode="tel" placeholder="09121234567" required /></label>
              <button class="btn primary block" type="submit">دریافت کد بازیابی</button>
              <button class="link-btn" type="button" data-action="auth-mode" data-mode="login" style="display:block;margin:12px auto 0">بازگشت به ورود</button>
            </form>`
          : `<form data-form="reset">
              <p class="muted small" style="margin-bottom:12px">کد ۴ رقمی به شمارهٔ ${J.faNum(state.forgotPhone)} ${state.smsSandbox ? "در حالت آزمایشی همین‌جا نمایش داده شد." : "پیامک شد."}</p>
              <label class="field"><span>کد بازیابی</span><input id="code" class="pin-input" type="text" inputmode="numeric" maxlength="4" placeholder="••••" required /></label>
              <label class="field"><span>رمز جدید ۴ رقمی</span><input id="new_pin" class="pin-input" type="password" inputmode="numeric" maxlength="4" placeholder="••••" required /></label>
              <button class="btn primary block" type="submit">تعیین رمز و ورود</button>
              <button class="link-btn" type="button" data-action="auth-mode" data-mode="login" style="display:block;margin:12px auto 0">بازگشت به ورود</button>
            </form>`
        : `<form data-form="login">
            <label class="field"><span>شمارهٔ موبایل</span><input id="phone" class="phone-input" type="tel" inputmode="tel" placeholder="09121234567" autocomplete="username" required /></label>
            <label class="field"><span>رمز ۴ رقمی</span><input id="pin" class="pin-input" type="password" inputmode="numeric" maxlength="4" placeholder="••••" autocomplete="current-password" required /></label>
            <button class="btn primary block" type="submit">ورود به دفتر</button>
            <p class="auth-foot"><button class="link-btn" type="button" data-action="auth-mode" data-mode="forgot">رمز را فراموش کرده‌ام</button></p>
          </form>`;

  $root.innerHTML = `<div class="auth-wrap">
    <div class="auth-hero">
      <div class="auth-logo">${NOTEBOOK_MARK}</div>
      <h1>دفتر کار من</h1>
      <p>میز کار رئیس دفتر — جلسه‌های مدیرعامل، پیگیری‌ها و کارهای تیم، یک‌جا</p>
    </div>
    <div class="card auth-card">
      <div class="auth-switch">
        <button class="${mode === "login" ? "active" : ""}" data-action="auth-mode" data-mode="login">ورود</button>
        <button class="${mode === "register" ? "active" : ""}" data-action="auth-mode" data-mode="register">ثبت شرکت</button>
      </div>
      ${body}
    </div>
    <p class="demo-note">حساب نمونهٔ رئیس دفتر: ${J.faNum("09120000001")} — رمز ${J.faNum("1234")}<br />حساب مدیر شرکت: ${J.faNum("09120000000")}</p>
  </div>`;
}

async function afterLogin() {
  const me = await api("/api/me");
  state.me = me.user;
  state.company = me.company;
  state.offices = me.offices || [];
  state.unread = me.unread;
  state.smsSandbox = me.sms_sandbox;
  state.route = "today";
  const wanted = new URLSearchParams(location.search).get("open");
  const routes = ["today", "calendar", "tasks", "contacts", "cash", "notifications", "offices", "team", "settings"];
  if (wanted && routes.includes(wanted)) state.route = wanted;
  initNav();
  render();
}

/* ---------------- router ---------------- */
async function render() {
  if (!state.me) {
    renderAuth();
    return;
  }
  const token = ++state.token;
  const views = {
    today: viewToday,
    calendar: viewCalendar,
    tasks: viewTasks,
    contacts: viewContacts,
    cash: viewCash,
    notifications: viewNotifications,
    offices: viewOffices,
    team: viewTeam,
    settings: viewSettings,
  };
  const guarded = {
    calendar: "appointments",
    tasks: "tasks",
    contacts: "contacts",
    cash: "cash",
    team: "team",
  };
  if (guarded[state.route] && !canFeature(guarded[state.route])) state.route = "today";
  const view = views[state.route] || viewToday;
  $root.innerHTML = layout(`<div class="loading">در حال بارگذاری…</div>`);
  try {
    const html = await view();
    if (token !== state.token) return;
    $root.innerHTML = layout(`${state.route === "today" ? "" : backHomeRow}${html}`);
    window.scrollTo({ top: 0 });
  } catch (err) {
    if (token !== state.token) return;
    if (!state.me) return;
    $root.innerHTML = layout(
      `<div class="empty">${icon("alert")}<p>${esc(err.message)}</p><button class="btn ghost" data-action="refresh">تلاش دوباره</button></div>`,
    );
  }
}

/* ---------------- views ---------------- */
async function viewToday() {
  const d = await api("/api/dashboard");
  state.unread = d.unread;
  // Keep today's rows in memory so details and edit work from the dashboard too.
  state.appointments = d.today_appointments || [];
  const taskMap = new Map();
  for (const t of [...(d.my_tasks || []), ...(d.due_tasks || [])]) taskMap.set(t.id, t);
  state.tasks = [...taskMap.values()];
  return state.me.role === "office_manager" ? viewDesk(d) : viewOverview(d);
}

/* The office manager's desk: the boss's day, follow-ups and the team's work. */
function viewDesk(d) {
  const officeName = state.offices.find((o) => o.id === state.me.office_id)?.name || "دفتر";
  const appts = sortByTime(d.today_appointments || []);
  const now = nowClock();
  const live = appts.find((a) => a.start_time <= now && (!a.end_time || a.end_time > now));
  const next = appts.find((a) => a.start_time > now);
  const focus = live || next || null;
  const myTasks = d.my_tasks || [];
  const dueTasks = d.due_tasks || [];
  const teamTasks = dueTasks.filter((t) => t.assignee_name && t.assignee_name !== state.me.name);
  const unconfirmed = appts.filter((a) => a.status === "scheduled");
  const overdue = dueTasks.filter((t) => t.due_date && t.due_date < d.today);
  const clashes = clashCount(appts);
  const followUps = [
    unconfirmed.length ? `${J.faNum(unconfirmed.length)} جلسه هنوز تأیید نشده است.` : "",
    overdue.length ? `${J.faNum(overdue.length)} کار عقب‌افتاده در دفتر هست.` : "",
    clashes ? `برنامهٔ امروز ${J.faNum(clashes)} تداخل زمانی دارد.` : "",
    appts.some((a) => !a.end_time) ? "برای بعضی جلسات ساعت پایان ثبت نشده است." : "",
  ].filter(Boolean);
  const cash = d.cash;
  const quick = [
    canFeature("appointments") ? `<button class="quick" data-action="new-appointment">${icon("plus")}جلسه</button>` : "",
    canFeature("tasks") ? `<button class="quick" data-action="new-task">${icon("plus")}وظیفه</button>` : "",
    canFeature("contacts") ? `<button class="quick" data-action="new-contact">${icon("plus")}مخاطب</button>` : "",
    canFeature("cash") ? `<button class="quick" data-action="new-expense">${icon("plus")}هزینه</button>` : "",
  ].filter(Boolean);

  return `
    <div class="hello desk-head">
      <div>
        ${helloMeta(`${J.weekdayName(d.today)} • ${J.formatJalali(d.today)}`)}
        ${helloName()}
        <p class="desk-role">${esc(officeName)}</p>
      </div>
      <div class="hello-side">
        <button class="mode-btn" data-action="dashboard-layout" title="چیدمان داشبورد">${icon("grid")}<span>چیدمان</span></button>
      </div>
    </div>

    ${canFeature("appointments")
      ? focus
        ? `<div class="next-meet">
            <div class="nm-top"><span class="nm-label">${live ? "همین حالا" : "جلسهٔ بعدی"}</span><span class="chip ${meetingState(focus).cls}">${meetingState(focus).text}</span></div>
            <strong class="nm-title">${esc(focus.title)}</strong>
            <div class="nm-meta">${J.faNum(focus.start_time)}${focus.end_time ? ` تا ${J.faNum(focus.end_time)}` : ""} • ${esc(focus.office_name || officeName)}${focus.contact_name ? ` • ${esc(focus.contact_name)}` : ""}</div>
            ${focus.location ? `<div class="nm-location">${icon("building")}<span>${esc(focus.location)}</span></div>` : ""}
            ${focus.note ? `<p class="nm-note">${esc(focus.note)}</p>` : ""}
            <button class="btn primary block sm" style="margin-top:12px" data-action="appt-detail" data-id="${focus.id}">دستور کار و تغییر وضعیت</button>
          </div>`
        : appts.length
          ? `<div class="card desk-quiet">${icon("check")}<div><strong>برنامهٔ امروز تمام شد.</strong><span class="small muted">${J.faNum(appts.length)} جلسه در برنامهٔ امروز بود. برنامهٔ فردا را ببینید.</span></div><button class="btn ghost sm" data-action="go" data-route="calendar" data-day="tomorrow">فردا</button></div>`
          : `<div class="card desk-quiet">${icon("calendar")}<div><strong>امروز جلسه‌ای در تقویم نیست.</strong><span class="small muted">اگر جلسه‌ای با مدیرعامل هماهنگ شد، همین‌جا ثبتش کنید.</span></div><button class="btn ghost sm" data-action="new-appointment">${icon("plus")}ثبت</button></div>`
      : ""}

    ${followUps.length
      ? `<div class="card follow-card">
          <div class="follow-head">${icon("alert")}<strong>نیاز به پیگیری</strong></div>
          <ul class="follow-list">${followUps.map((f) => `<li>${esc(f)}</li>`).join("")}</ul>
        </div>`
      : `<div class="card follow-card ok">${icon("check")}<span class="small">همه‌چیز مرتب است؛ پیگیری بازِ امروز ندارید.</span></div>`}

    <div class="kpis" style="margin-top:14px">
      <button class="kpi" data-action="go" data-route="calendar"><span class="kpi-ico">${icon("calendar")}</span><strong>${J.faNum(appts.length)}</strong><small>جلسهٔ امروز</small></button>
      <button class="kpi" data-action="go" data-route="tasks" data-filter="mine"><span class="kpi-ico">${icon("check")}</span><strong>${J.faNum(myTasks.length)}</strong><small>پیگیری من</small></button>
      <button class="kpi" data-action="go" data-route="tasks" data-filter="open"><span class="kpi-ico">${icon("users")}</span><strong>${J.faNum(teamTasks.length)}</strong><small>کار تیم</small></button>
    </div>

    ${quick.length ? `<div class="quick-row four" style="margin-top:12px">${quick.join("")}</div>` : ""}

    ${canFeature("appointments") ? `<div class="section-title"><h2>برنامهٔ امروز</h2><button data-action="go" data-route="calendar">تقویم هفته ${icon("chevron")}</button></div>
      ${appts.length
        ? `<div class="list-2">${appts.map((a) => `<button class="item agenda ${focus && a.id === focus.id ? "is-next" : ""}" data-action="appt-detail" data-id="${a.id}">
            <div class="time">${J.faNum(a.start_time)}${a.end_time ? `<small>${J.faNum(a.end_time)}</small>` : ""}</div>
            <div class="grow"><strong>${esc(a.title)}</strong>
              <span class="meta">${esc(a.contact_name || "بدون مخاطب")}${a.note ? ` • ${esc(a.note)}` : ""}</span></div>
            <span class="chip st-${a.status}">${STATUS_LABEL[a.status] || a.status}</span>
          </button>`).join("")}</div>`
        : `<div class="card muted small" style="text-align:center">برنامهٔ امروز خالی است.</div>`}` : ""}

    ${canFeature("tasks") ? `<div class="section-title"><h2>پیگیری‌های من</h2><button data-action="go" data-route="tasks">همهٔ وظایف ${icon("chevron")}</button></div>
      ${myTasks.length ? `<div class="list-2">${myTasks.map((t) => taskItem(t)).join("")}</div>` : `<div class="card muted small" style="text-align:center">پیگیری بازِ شخصی ندارید.</div>`}` : ""}

    ${canFeature("tasks") && teamTasks.length ? `<div class="section-title"><h2>کارهای تیم</h2><button data-action="go" data-route="tasks">مدیریت ${icon("chevron")}</button></div>
      <div class="list-2">${teamTasks.slice(0, 5).map((t) => `<div class="item" data-action="task-detail" data-id="${t.id}">
        <span class="avatar green">${esc(String(t.assignee_name || "؟").trim().charAt(0))}</span>
        <div class="grow"><strong>${esc(t.title)}</strong>
          <span class="meta">${esc(t.assignee_name)} • ${t.due_date === d.today ? "مهلت امروز" : J.formatJalaliShort(t.due_date)}</span></div>
        <span class="chip pr-${t.priority}">${PRIORITY_LABEL[t.priority]}</span>
      </div>`).join("")}</div>` : ""}

    ${cash && canFeature("cash") ? `<div class="cash-hero" data-action="go" data-route="cash" style="cursor:pointer">
      <div class="cash-row">
        <div><div class="cash-label">تنخواه دفتر</div><div class="cash-amount">${J.faMoney(cash.balance)} <span>تومان</span></div></div>
        <span class="chip ${cash.low ? "st-cancelled" : "st-confirmed"}">${J.faNum(cash.ratio)}٪ سقف</span>
      </div>
      ${cashProgress(cash.balance, cash.limit)}
      <div class="cash-meta"><span>سقف: ${J.faMoney(cash.limit)}</span><span>هزینهٔ این ماه: ${J.faMoney(cash.spent_this_month)}</span></div>
    </div>` : ""}`;
}

async function viewOverview(d) {
  const role = state.me.role;
  const todaySorted = sortByTime(d.today_appointments || []);
  const cash = d.cash;
  const writer = role !== "team";
  const show = (key) => canFeature(key) && !dashboardHidden().includes(key);
  const showCash = show("cash") && role !== "team";
  const quick = [
    show("appointments") && writer ? `<button class="quick" data-action="new-appointment">${icon("plus")}جلسهٔ جدید</button>` : "",
    show("tasks") ? `<button class="quick" data-action="new-task">${icon("plus")}کار جدید</button>` : "",
    showCash ? `<button class="quick" data-action="new-expense">${icon("plus")}هزینهٔ تنخواه</button>` : "",
  ].filter(Boolean);

  return `
    <div class="hello">
      <div>
        ${helloMeta(`${J.weekdayName(d.today)} • ${J.formatJalali(d.today)}`)}
        ${helloName()}
      </div>
      <div class="hello-side">
        <button class="mode-btn" data-action="dashboard-layout" title="چیدمان داشبورد">${icon("grid")}<span>چیدمان داشبورد</span></button>
      </div>
    </div>

    <div class="kpis">
      <button class="kpi" data-action="go" data-route="calendar"><span class="kpi-ico">${icon("calendar")}</span><strong>${J.faNum(d.today_appointments.length)}</strong><small>جلسهٔ امروز</small></button>
      <button class="kpi" data-action="go" data-route="tasks" data-filter="today"><span class="kpi-ico">${icon("check")}</span><strong>${J.faNum(d.due_tasks.length)}</strong><small>وظیفهٔ سررسیده</small></button>
      <button class="kpi" data-action="go" data-route="notifications"><span class="kpi-ico">${icon("bell")}</span><strong>${J.faNum(d.unread)}</strong><small>اعلان نخوانده</small></button>
    </div>

    ${cash && show("cash") ? `<div class="cash-hero" ${role === "team" ? 'style="display:none"' : 'data-action="go" data-route="cash" style="cursor:pointer"'}>
      <div class="cash-row">
        <div>
          <div class="cash-label">موجودی تنخواه شرکت</div>
          <div class="cash-amount">${J.faMoney(cash.balance)} <span>تومان</span></div>
        </div>
        <span class="chip ${cash.low ? "st-cancelled" : "st-confirmed"}">${J.faNum(cash.ratio)}٪ سقف</span>
      </div>
      ${cashProgress(cash.balance, cash.limit)}
      <div class="cash-meta"><span>سقف: ${J.faMoney(cash.limit)}</span><span>هزینهٔ این ماه: ${J.faMoney(cash.spent_this_month)}</span></div>
    </div>` : ""}

    ${quick.length ? `<div class="quick-row" style="${quick.length === 1 ? "grid-template-columns:1fr" : ""}">${quick.join("")}</div>` : ""}

    ${show("appointments") ? `<div class="section-title"><h2>جلسات امروز</h2><button data-action="go" data-route="calendar">تقویم ${icon("chevron")}</button></div>
    ${todaySorted.length ? `<div class="list-2">${todaySorted.map((a) => apptItem(a)).join("")}</div>` : `<div class="card muted small" style="text-align:center">امروز جلسه‌ای ثبت نشده است.</div>`}` : ""}

    ${show("tasks") ? `<div class="section-title"><h2>وظایف سررسیده</h2><button data-action="go" data-route="tasks">همهٔ وظایف ${icon("chevron")}</button></div>
    ${d.due_tasks.length ? `<div class="list-2">${d.due_tasks.map((t) => taskItem(t)).join("")}</div>` : `<div class="card muted small" style="text-align:center">وظیفهٔ سررسیده‌ای نیست. آفرین!</div>`}` : ""}

    ${!showCash && !show("contacts") ? "" : `<div class="row-2" style="margin-top:18px">
      ${showCash ? `<div class="card" style="padding:13px">
        <div class="cash-label">آخرین هزینهٔ تنخواه</div>
        ${d.last_expense
          ? `<strong style="display:block;margin-top:4px;font-size:14px">${J.faMoney(d.last_expense.amount)} تومان</strong>
             <span class="meta small muted">${esc(d.last_expense.category)} • ${J.formatJalaliShort(d.last_expense.date)}</span>`
          : `<span class="muted small">ثبت نشده</span>`}
      </div>` : ""}
      ${show("contacts") ? `<button class="card" style="padding:13px;text-align:start" data-action="${d.last_contact ? "contact-detail" : "refresh"}" data-id="${d.last_contact?.id || ""}">
        <div class="cash-label">آخرین مخاطب</div>
        ${d.last_contact
          ? `<strong style="display:block;margin-top:4px;font-size:14px">${esc(d.last_contact.name)}</strong>
             <span class="meta small muted">${esc(d.last_contact.company_name || d.last_contact.office_name || "")}</span>`
          : `<span class="muted small">ثبت نشده</span>`}
      </button>` : ""}
    </div>`}`;
}

async function viewCalendar() {
  const today = J.todayISO();
  const from = state.calendarFrom || today;
  const to = J.addDays(from, 6);
  const q = state.apptQuery;
  const st = state.apptStatus;
  const searching = Boolean(q || st);
  let sorted;
  if (searching) {
    const params = new URLSearchParams({ from: J.addDays(today, -90), to: J.addDays(today, 180) });
    if (q) params.set("q", q);
    if (st) params.set("status", st);
    const { appointments } = await api(`/api/appointments?${params}`);
    sorted = sortByTime(appointments);
  } else {
    const { appointments } = await api(`/api/appointments?from=${from}&to=${to}`);
    sorted = sortByTime(appointments);
  }
  state.appointments = sorted;
  const statusChips = [["", "همه"], ...Object.entries(STATUS_LABEL)];
  const filterBar = `
    <div class="field" style="position:relative;margin-bottom:10px">
      <input id="appt-search" type="text" value="${esc(q)}" data-search="appointments" placeholder="جست‌وجوی عنوان، مخاطب یا مکان…" />
    </div>
    <div class="chips-row">
      ${statusChips.map(([k, label]) => `<button class="filter-chip ${st === k ? "active" : ""}" data-action="appt-status-filter" data-status="${k}">${label}</button>`).join("")}
    </div>`;
  let body;
  if (searching) {
    body = sorted.length
      ? `<div class="section-title"><h2>نتیجهٔ جست‌وجو (${J.faNum(sorted.length)})</h2></div>
         <p class="muted small" style="margin-bottom:8px">جست‌وجو در جلسه‌های ۹۰ روز قبل تا ۱۸۰ روز بعد</p>
         <div class="list-2">${sorted.map((a) => apptItem(a)).join("")}</div>`
      : `<div class="empty">${icon("calendar")}<p>جلسه‌ای با این فیلتر پیدا نشد.</p></div>`;
  } else {
    const byDay = {};
    for (const a of sorted) (byDay[a.date] ||= []).push(a);
    let days = "";
    for (let i = 0; i < 7; i += 1) {
      const iso = J.addDays(from, i);
      const { jd, jm } = J.isoToJ(iso);
      const list = byDay[iso] || [];
      days += `<div class="day-block" style="margin-bottom:14px">
        <div class="day-head" style="display:flex;align-items:center;gap:10px;margin-bottom:8px">
          <span class="avatar" style="${iso === from ? "" : "background:rgba(255,255,255,.06);color:var(--muted)"}">${J.faNum(jd)}</span>
          <div class="grow"><strong style="font-size:13.5px">${J.weekdayName(iso)} ${iso === from ? '<span class="chip st-confirmed" style="margin-inline-start:6px">امروز</span>' : ""}</strong>
          <small class="muted" style="display:block;font-size:11px">${J.MONTHS[jm - 1]}</small></div>
        </div>
        ${list.length ? list.map((a) => apptItem(a)).join("") : `<p class="muted small" style="padding:4px 2px 6px">جلسه‌ای نیست</p>`}
      </div>`;
    }
    body = `<div class="days-grid">${days}</div>`;
  }
  return `
    <div class="page-head">
      <div><h1>تقویم دفتر</h1><p>${from === today ? "هفت روز پیشِ رو" : `از ${J.relativeDayLabel(from)}`} • ${J.formatJalali(from)}</p></div>
      ${canWrite() ? `<div class="head-actions"><button class="btn ghost sm" data-action="go" data-route="calendar" data-day="today">امروز</button><button class="btn primary sm" data-action="new-appointment">${icon("plus")}جلسه</button></div>` : ""}
    </div>
    ${filterBar}
    ${body}`;
}

async function viewTasks() {
  const filter = state.taskFilter;
  const map = {
    open: "status=open",
    today: "scope=today",
    week: "scope=week",
    mine: "mine=1&status=open",
    all: "",
  };
  const params = new URLSearchParams(map[filter] || "");
  if (state.taskQuery) params.set("q", state.taskQuery);
  if (state.taskPriority) params.set("priority", state.taskPriority);
  const qs = params.toString();
  const { tasks } = await api(`/api/tasks${qs ? `?${qs}` : ""}`);
  state.tasks = tasks;
  const chips = [["open", "باز"], ["today", "سررسید امروز"], ["week", "این هفته"], ["mine", "وظایف من"], ["all", "همه"]];
  const priorities = [["", "همه اولویت‌ها"], ...Object.entries(PRIORITY_LABEL)];
  return `
    <div class="page-head">
      <div><h1>وظایف</h1><p>${J.faNum(tasks.length)} وظیفه</p></div>
      <button class="btn primary sm" data-action="new-task">${icon("plus")}وظیفه</button>
    </div>
    <div class="field" style="position:relative;margin-bottom:10px">
      <input id="task-search" type="text" value="${esc(state.taskQuery)}" data-search="tasks" placeholder="جست‌وجوی عنوان، توضیح، مسئول یا مخاطب…" />
    </div>
    <div class="chips-row">
      ${chips.map(([k, label]) => `<button class="filter-chip ${filter === k ? "active" : ""}" data-action="filter-tasks" data-filter="${k}">${label}</button>`).join("")}
    </div>
    <div class="chips-row" style="margin-bottom:12px">
      ${priorities.map(([k, label]) => `<button class="filter-chip ${state.taskPriority === k ? "active" : ""}" data-action="task-priority" data-priority="${k}">${label}</button>`).join("")}
    </div>
    ${tasks.length ? `<div class="list-2">${tasks.map((t) => taskItem(t, { showOffice: state.me.role === "owner" })).join("")}</div>` : `<div class="empty">${icon("check")}<p>وظیفه‌ای در این فهرست نیست.</p></div>`}`;
}

async function viewContacts() {
  const q = state.contactsQuery;
  const { contacts } = await api(`/api/contacts${q ? `?q=${encodeURIComponent(q)}` : ""}`);
  state.contacts = contacts;
  return `
    <div class="page-head">
      <div><h1>مخاطبین</h1><p>${J.faNum(contacts.length)} مخاطب</p></div>
      ${canWrite() ? `<button class="btn primary sm" data-action="new-contact">${icon("plus")}مخاطب</button>` : ""}
    </div>
    <div class="field" style="position:relative;margin-bottom:14px">
      <input id="contact-search" type="text" value="${esc(q)}" data-search="contacts" placeholder="جست‌وجوی نام، موبایل یا شرکت…" />
    </div>
    ${contacts.length
      ? `<div class="list-2">${contacts.map(
          (c) => c.is_user
            ? `<div class="item static">
                <span class="avatar green">${esc((c.name || "؟").trim().charAt(0))}</span>
                <div class="grow">
                  <strong>${esc(c.name)}</strong>
                  <span class="meta">${esc(c.phone || "بدون شماره")}${c.company_name ? ` • ${esc(c.company_name)}` : ""}</span>
                </div>
                <span class="chip feat">عضو شرکت</span>
              </div>`
            : `<button class="item" data-action="contact-detail" data-id="${c.id}">
                <span class="avatar violet">${esc((c.name || "؟").trim().charAt(0))}</span>
                <div class="grow">
                  <strong>${esc(c.name)}</strong>
                  <span class="meta">${esc(c.phone || "بدون شماره")}${c.company_name ? ` • ${esc(c.company_name)}` : ""}</span>
                </div>
                <span class="chip st-completed">${J.faNum(c.appointment_count)} جلسه</span>
              </button>`,
        ).join("")}</div>`
      : `<div class="empty">${icon("users")}<p>مخاطبی پیدا نشد.</p></div>`}`;
}

async function viewCash() {
  const today = J.isoToJ(J.todayISO());
  let ry = today.jy;
  let rm = today.jm - (state.reportOffset || 0);
  while (rm < 1) { rm += 12; ry -= 1; }
  const repRange = J.jalaliMonthRange(ry, rm);
  const [bal, ex, dep, rep] = await Promise.all([
    api("/api/petty-cash/balance"),
    api("/api/petty-cash/expenses"),
    api("/api/petty-cash/deposits"),
    api(`/api/reports/expenses?from=${repRange.from}&to=${repRange.to}`),
  ]);
  state.expenses = ex.expenses;
  state.report = { ...rep, jy: ry, jm: rm };
  const tab = state.cashTab;
  const maxOffice = Math.max(1, ...bal.by_office.map((o) => Number(o.total)));
  const maxCat = Math.max(1, ...rep.by_category.map((c) => Number(c.amount) || 0));
  return `
    <div class="page-head">
      <div><h1>تنخواه شرکت</h1><p>حساب واحد • ${J.formatJalali(bal.month_from, { withYear: false })} تا ${J.formatJalali(bal.month_to)}</p></div>
    </div>
    <div class="cash-hero" style="margin-top:0">
      <div class="cash-row">
        <div><div class="cash-label">موجودی فعلی</div><div class="cash-amount">${J.faMoney(bal.balance)} <span>تومان</span></div></div>
        <span class="chip ${bal.low ? "st-cancelled" : "st-confirmed"}">${J.faNum(bal.ratio)}٪ سقف</span>
      </div>
      ${cashProgress(bal.balance, bal.limit)}
      <div class="cash-meta"><span>سقف: ${J.faMoney(bal.limit)}</span><span>هزینهٔ این ماه: ${J.faMoney(bal.spent_this_month)}</span></div>
    </div>
    ${bal.low ? `<div class="card" style="margin-top:12px;border-color:rgba(255,93,108,.4);padding:12px;display:flex;gap:10px;align-items:center">
      <span style="color:var(--red)">${icon("alert")}</span><span class="small">موجودی زیر ۲۰٪ سقف است. تنخواه را شارژ کنید.</span>
    </div>` : ""}
    <div class="quick-row" style="grid-template-columns:1fr 1fr">
      <button class="quick" data-action="new-deposit" style="border-color:rgba(62,207,142,.4);color:#8eeac1">${icon("plus")}واریز به تنخواه</button>
      <button class="quick" data-action="new-expense">${icon("plus")}ثبت هزینه</button>
    </div>

    <div class="section-title"><h2>هزینهٔ دفاتر در این ماه</h2></div>
    <div class="card">
      ${bal.by_office.map((o) => `<div class="bar-row">
        <span style="min-width:74px">${esc(o.office_name)}</span>
        <span class="bar"><i style="width:${Math.round((Number(o.total) / maxOffice) * 100)}%"></i></span>
        <strong>${J.faMoney(o.total)}</strong>
      </div>`).join("") || '<p class="muted small">داده‌ای نیست</p>'}
    </div>

    <div class="section-title"><h2>گزارش ماهانه و خروجی</h2></div>
    <div class="card report-card">
      <div class="report-head">
        <button class="icon-btn" data-action="report-month" data-dir="prev" aria-label="ماه قبل">${icon("chevron")}</button>
        <div class="grow" style="text-align:center">
          <strong>${J.MONTHS[rm - 1]} ${J.faNum(ry)}</strong>
          <span class="meta small muted" style="display:block">${J.faNum(rep.count)} هزینه • ${J.faMoney(rep.total)} تومان</span>
        </div>
        <button class="icon-btn flip" data-action="report-month" data-dir="next" aria-label="ماه بعد" ${state.reportOffset ? "" : "disabled"}>${icon("chevron")}</button>
      </div>
      ${rep.by_category.length
        ? rep.by_category.map((c) => `<div class="bar-row">
            <span style="min-width:74px">${esc(c.category)}</span>
            <span class="bar"><i style="width:${Math.round(((Number(c.amount) || 0) / maxCat) * 100)}%"></i></span>
            <strong>${J.faMoney(c.amount)}</strong>
          </div>`).join("")
        : '<p class="muted small">در این ماه هزینه‌ای ثبت نشده است.</p>'}
      <button class="btn ghost sm block" style="margin-top:10px" data-action="export-expenses" ${rep.count ? "" : "disabled"}>${icon("download")}خروجی Excel (CSV)</button>
    </div>

    <div class="chips-row" style="margin-top:18px">
      <button class="filter-chip ${tab === "expenses" ? "active" : ""}" data-action="cash-tab" data-tab="expenses">هزینه‌ها (${J.faNum(ex.expenses.length)})</button>
      <button class="filter-chip ${tab === "deposits" ? "active" : ""}" data-action="cash-tab" data-tab="deposits">واریزها (${J.faNum(dep.deposits.length)})</button>
    </div>
    ${tab === "expenses"
      ? ex.expenses.length
        ? `<div class="list-2">${ex.expenses.map(
            (e) => `<div class="item" data-action="expense-detail" data-id="${e.id}" style="cursor:pointer">
              <div class="time">${J.faNum(J.isoToJ(e.date).jd)}<small>${J.MONTHS[J.isoToJ(e.date).jm - 1].slice(0, 4)}</small></div>
              <div class="grow"><strong>${esc(e.category)}</strong>
                <span class="meta">${esc(e.office_name)}${e.note ? ` • ${esc(e.note)}` : ""}${e.has_receipt ? " • رسید" : ""}${Number(e.attachment_count) ? ` • ${J.faNum(e.attachment_count)} پیوست` : ""}</span></div>
              <span class="amount">${J.faMoney(e.amount)}</span>
            </div>`,
          ).join("")}</div>`
        : `<div class="empty">${icon("wallet")}<p>هنوز هزینه‌ای ثبت نشده است.</p></div>`
      : dep.deposits.length
        ? `<div class="list-2">${dep.deposits.map(
            (d) => `<div class="item">
              <div class="time">${J.faNum(J.isoToJ(d.date).jd)}<small>${J.MONTHS[J.isoToJ(d.date).jm - 1].slice(0, 4)}</small></div>
              <div class="grow"><strong>واریز تنخواه</strong><span class="meta">${esc(d.note || d.created_by_name || "")}</span></div>
              <span class="amount" style="color:#8eeac1">+${J.faMoney(d.amount)}</span>
            </div>`,
          ).join("")}</div>`
        : `<div class="empty">${icon("wallet")}<p>واریزی ثبت نشده است.</p></div>`}`;
}

async function viewNotifications() {
  const [d, push] = await Promise.all([api("/api/notifications"), pushStateInfo()]);
  state.unread = d.unread;
  const pushHint = push.supported && push.permission !== "denied" && !push.subscribed;
  return `
    <div class="page-head">
      <div><h1>اعلان‌ها</h1><p>${d.unread ? `${J.faNum(d.unread)} خوانده‌نشده` : "همه خوانده شده"}</p></div>
      ${d.unread ? `<button class="btn ghost sm" data-action="read-all">همه خوانده شد</button>` : ""}
    </div>
    ${pushHint
      ? `<div class="card push-hint">
          <span style="color:var(--accent-2)">${icon("bell")}</span>
          <div class="grow"><strong>اعلان روی دستگاه خاموش است</strong>
            <span class="small muted" style="display:block">روشن کنید تا وقتی برنامه بسته است هم روی گوشی یا ویندوز اعلان را ببینید.</span></div>
          <button class="btn primary sm" data-action="push-on">روشن کردن</button>
        </div>`
      : ""}
    ${d.notifications.length
      ? `<div class="notif-grid">${d.notifications.map(
          (n) => `<div class="notif ${n.read_at ? "" : "unread"}" data-action="notif-read" data-id="${n.id}">
            <h4>${esc(n.title)}</h4>
            <p>${esc(n.body || "")}</p>
            <small>${J.formatJalali(n.created_at.slice(0, 10))} • ${J.faNum(n.created_at.slice(11, 16))}</small>
            ${n.actionable
              ? `<div class="notif-actions">
                  <button class="btn primary sm" data-action="appt-approve" data-id="${n.appointment_id}" data-approve="1">${icon("check")}تأیید جلسه</button>
                  <button class="btn danger sm" data-action="appt-approve" data-id="${n.appointment_id}" data-approve="0">عدم تأیید</button>
                </div>`
              : ""}
          </div>`,
        ).join("")}</div>`
      : `<div class="empty">${icon("bell")}<p>اعلانی ندارید.</p></div>`}`;
}

async function viewOffices() {
  const [{ offices }, { users }] = await Promise.all([api("/api/offices"), api("/api/users")]);
  state.offices = offices;
  state.users = users;
  return `
    <div class="page-head">
      <div><h1>دفاتر شرکت</h1><p>${J.faNum(offices.length)} دفتر</p></div>
      <button class="btn primary sm" data-action="new-office">${icon("plus")}دفتر</button>
    </div>
    <div class="list-2">${offices
      .map(
        (o) => `<div class="office-card">
          <div style="display:flex;align-items:center;gap:11px">
            <span class="avatar">${icon("building")}</span>
            <div class="grow"><strong>${esc(o.name)}</strong>
              <span class="meta small muted" style="display:block">رئیس دفتر: ${esc(o.manager_name || "تعیین نشده")} • ${J.faNum(o.member_count)} عضو</span></div>
          </div>
          <div class="row-2" style="margin-top:10px">
            <button class="btn ghost sm" data-action="office-members" data-id="${o.id}">${icon("users")}اعضا و دسترسی‌ها</button>
            <button class="btn ghost sm" data-action="office-manager" data-id="${o.id}">تعیین رئیس دفتر</button>
          </div>
          <button class="btn primary sm" style="width:100%;margin-top:8px" data-action="new-member" data-office-id="${o.id}">${icon("plus")}افزودن عضو</button>
          <button class="btn danger sm" style="width:100%;margin-top:8px" data-action="delete-office" data-id="${o.id}">${icon("trash")}حذف دفتر</button>
        </div>`,
      )
      .join("")}</div>`;
}

async function viewTeam() {
  if (state.me.role === "owner") return viewOffices();
  const officeId = state.me.office_id;
  const office = state.offices.find((o) => o.id === officeId);
  const { members } = await api(`/api/offices/${officeId}/members`);
  return `
    <div class="page-head">
      <div><h1>تیم ${esc(office?.name || "دفتر")}</h1><p>${J.faNum(members.length)} عضو</p></div>
      <button class="btn primary sm" data-action="new-member" data-office-id="${officeId}">${icon("plus")}همکار</button>
    </div>
    ${members
      .map(
        (m) => `<div class="member-row">
          <span class="avatar ${m.role === "office_manager" ? "" : "green"}">${esc(m.name.trim().charAt(0))}</span>
          <div class="grow">
            <strong style="font-size:13.5px">${esc(m.name)}</strong>
            <span class="meta small muted" style="display:block" dir="ltr">${J.faNum(m.phone)}</span>
          </div>
          <span class="tag-role">${roleLabel(m.role)}</span>
          ${m.role === "office_manager" ? "" : `<button class="btn ${m.active ? "ghost" : "danger"} sm" data-action="toggle-member" data-id="${m.id}" data-active="${m.active}">${m.active ? "غیرفعال" : "فعال"}</button>`}
        </div>`,
      )
      .join("")}`;
}

async function viewSettings() {
  const isOwner = state.me.role === "owner";
  const push = await pushStateInfo();
  return `
    <div class="page-head"><div><h1>تنظیمات</h1><p>پروفایل و شرکت</p></div></div>
    <div class="card" style="margin-bottom:12px">
      <div style="display:flex;align-items:center;gap:11px;margin-bottom:12px">
        <span class="avatar">${esc(state.me.name.trim().charAt(0))}</span>
        <div class="grow"><strong>${esc(state.me.name)} <span class="role-pill inline">${esc(roleLabel(state.me.role))}</span></strong>
          <span class="meta small muted" style="display:block" dir="ltr">${J.faNum(state.me.phone)}</span></div>
      </div>
      <div class="stat-line"><span class="muted">شرکت</span><span>${esc(state.company?.name || "")}</span></div>
      <div class="stat-line"><span class="muted">سقف تنخواه</span><span>${J.faMoney(state.company?.petty_cash_limit || 0)} تومان</span></div>
    </div>
    ${pushCard(push)}
    <div class="modal-actions">
      <button class="btn ghost" style="justify-content:flex-start" data-action="edit-profile">${icon("user")}ویرایش نام من</button>
      <button class="btn ghost" style="justify-content:flex-start" data-action="change-pin">${icon("shield")}تغییر رمز ۴ رقمی</button>
      ${isOwner ? `<button class="btn ghost" style="justify-content:flex-start" data-action="company-limit">${icon("wallet")}سقف تنخواه شرکت</button>` : ""}
      <button class="btn ghost" style="justify-content:flex-start" data-action="dashboard-layout">${icon("grid")}چیدمان داشبورد</button>
      ${isOwner ? `<button class="btn ghost" style="justify-content:flex-start" data-action="go" data-route="offices">${icon("building")}دفاتر و تیم</button>` : ""}
      ${state.me.role === "office_manager" && canFeature("team") ? `<button class="btn ghost" style="justify-content:flex-start" data-action="go" data-route="team">${icon("users")}تیم دفتر</button>` : ""}
      <button class="btn danger" style="justify-content:flex-start" data-action="logout">${icon("logout")}خروج از حساب</button>
    </div>
    <div class="divider"></div>
    <p class="muted small" style="text-align:center;line-height:2">
      دفتر کار من — نسخهٔ ${J.faNum("1.04")}<br />
      اپ دفتر شرکت: جلسه، وظیفه، مخاطب و تنخواه
      ${state.smsSandbox ? `<br /><span style="opacity:.75">پیامک در حالت آزمایشی است (بدون کلید کاوه‌نگار).</span>` : ""}
    </div>`;
}

/* ---------------- dashboard layout ---------------- */
function openDashboardLayout() {
  const keys = FEATURE_ORDER.filter((k) => canFeature(k));
  const rows = keys
    .map((k) => {
      const shown = onDashboard(k);
      return `<label class="feat-check layout-row">
        <span class="layout-name">${icon(FEATURE_ICONS[k])}${FEATURE_LABELS[k]}</span>
        <span class="layout-switch"><input type="checkbox" data-feature="${k}" ${shown ? "checked" : ""} /><span>${shown ? "در داشبورد" : "در منو"}</span></span>
      </label>`;
    })
    .join("");
  openModal({
    title: "چیدمان داشبورد",
    body: keys.length
      ? `<form data-form="dashboard-layout">
        <p class="layout-hint">هر بخشی که تیک بخورد در داشبورد می‌ماند. بخش بی‌تیک از داشبورد و نوار پایین حذف می‌شود و به منوی همبرگری می‌رود.</p>
        <div class="layout-list">${rows}</div>
        <button class="btn primary block" type="submit" style="margin-top:14px">ذخیرهٔ چیدمان</button>
      </form>`
      : `<div class="empty soft"><p>بخشی برای نمایش نیست.</p></div>`,
  });
}

/* ---------------- menu ---------------- */
function openMenu() {
  const role = state.me.role;
  const moved = FEATURE_ORDER.filter((k) => canFeature(k) && !onDashboard(k));
  openModal({
    title: "منوی دفتر کار من",
    body: `<div class="modal-actions">
      ${moved.map((k) => `<button class="menu-item" data-action="go" data-route="${FEATURE_ROUTES[k]}">${icon(FEATURE_ICONS[k])}${FEATURE_LABELS[k]}</button>`).join("")}
      ${role === "owner" ? `<button class="menu-item" data-action="go" data-route="offices">${icon("building")}دفاتر و تیم</button>` : ""}
      ${role === "office_manager" && canFeature("team") ? `<button class="menu-item" data-action="go" data-route="team">${icon("users")}تیم دفتر</button>` : ""}
      <button class="menu-item" data-action="go" data-route="notifications">${icon("bell")}اعلان‌ها${state.unread ? ` <span class="chip pr-high">${J.faNum(state.unread)}</span>` : ""}</button>
      <button class="menu-item" data-action="go" data-route="settings">${icon("settings")}تنظیمات</button>
      <button class="menu-item" data-action="go" data-route="today">${icon("sun")}داشبورد امروز</button>
      <button class="menu-item" data-action="dashboard-layout">${icon("grid")}چیدمان داشبورد</button>
      <button class="menu-item" data-action="logout" style="color:#ff9aa4">${icon("logout")}خروج از حساب</button>
    </div>`,
  });
}

/* ---------------- forms: appointments ---------------- */
async function openAppointmentForm(appt = null) {
  const { contacts } = canFeature("contacts") ? await api("/api/contacts") : { contacts: [] };
  const isOwner = state.me.role === "owner";
  const contactSelected = contactRef(appt);
  const contactOptions = `<option value="">بدون مخاطب</option>${contacts
    .map((c) => `<option value="${c.id}" ${appt && contactSelected === String(c.id) ? "selected" : ""}>${esc(c.name)}${c.company_name ? ` — ${esc(c.company_name)}` : ""}</option>`)
    .join("")}`;
  const status = appt?.status || "scheduled";
  openModal({
    title: appt ? "ویرایش جلسه" : "جلسهٔ جدید",
    body: `<form data-form="appointment" data-id="${appt?.id || ""}">
      <label class="field"><span>عنوان جلسه</span><input id="title" type="text" value="${esc(appt?.title || "")}" placeholder="مثلاً جلسهٔ فروش" required /></label>
      <label class="field"><span>روز</span>${dateField("appt-date", appt?.date || J.todayISO())}</label>
      <div class="row-2">
        <label class="field"><span>ساعت شروع (۲۴ ساعتی)</span>${timeField("start", appt?.start_time || "09:00")}</label>
        <label class="field"><span>ساعت پایان (۲۴ ساعتی)</span>${timeField("end", appt?.end_time || "10:00")}</label>
      </div>
      <label class="field"><span>مخاطب (اختیاری)</span><select id="contact">${contactOptions}</select></label>
      <label class="field"><span>مکان جلسه (اختیاری)</span><input id="location" type="text" value="${esc(appt?.location || "")}" placeholder="نشانی جلسه، مثلاً ساختمان مرکزی، طبقهٔ ۳" /></label>
      ${state.me.role === "office_manager" ? `<label class="check-row"><input id="needs_approval" type="checkbox" ${appt ? (appt.needs_approval ? "checked" : "") : "checked"} /><span>این جلسه به تأیید مدیر شرکت نیاز دارد</span></label>` : ""}
      ${appt ? `<label class="field"><span>وضعیت</span><select id="status">${Object.entries(STATUS_LABEL).map(([k, v]) => `<option value="${k}" ${status === k ? "selected" : ""}>${v}</option>`).join("")}</select></label>` : ""}
      <label class="field"><span>توضیح (اختیاری)</span><textarea id="note" placeholder="یادداشت جلسه">${esc(appt?.note || "")}</textarea></label>
      <label class="field"><span>پیوست (اختیاری، تا ۵ عکس یا PDF)</span><input id="attachments" type="file" accept="image/*,application/pdf" multiple /></label>
      <button class="btn primary block" type="submit">${appt ? "ذخیرهٔ تغییرات" : "ثبت جلسه"}</button>
    </form>`,
  });
}

async function openAppointmentDetail(id) {
  const a = state.appointments.find((x) => x.id === id) || null;
  if (!a) return;
  let attachments = [];
  try {
    ({ attachments } = await api(`/api/attachments?owner_type=appointment&owner_id=${a.id}`));
  } catch {
    attachments = [];
  }
  const allowed = { scheduled: ["confirmed", "completed", "cancelled", "no_show"], confirmed: ["completed", "cancelled", "no_show"], completed: [], cancelled: [], no_show: ["cancelled"] }[a.status] || [];
  const nextLabel = { confirmed: "تأیید جلسه", completed: "انجام شد", cancelled: "لغو جلسه", no_show: "نبوده‌است" };
  openModal({
    title: a.title,
    body: `<div class="stat-line"><span class="muted">وضعیت</span><span class="chip st-${a.status}">${STATUS_LABEL[a.status]}</span></div>
      <div class="stat-line"><span class="muted">دفتر</span><span>${esc(a.office_name || "")}</span></div>
      <div class="stat-line"><span class="muted">روز</span><span>${J.formatJalali(a.date, { withWeekday: true })}</span></div>
      <div class="stat-line"><span class="muted">ساعت</span><span>${J.faNum(a.start_time)}${a.end_time ? ` تا ${J.faNum(a.end_time)}` : ""}</span></div>
      ${a.location ? `<div class="stat-line"><span class="muted">مکان</span><span>${esc(a.location)}</span></div>` : ""}
      ${a.contact_name ? `<div class="stat-line"><span class="muted">مخاطب</span><span>${esc(a.contact_name)}</span></div>` : ""}
      ${a.note ? `<p class="muted small" style="margin-top:10px">${esc(a.note)}</p>` : ""}
      ${attachmentsBlock(attachments, "appointment", a.id)}`,
    footer: `<div class="modal-actions">
      ${canWrite() && allowed.length ? allowed.map((s) => `<button class="btn ${s === "cancelled" ? "danger" : "ghost"}" data-action="appt-status" data-id="${a.id}" data-status="${s}">${nextLabel[s]}</button>`).join("") : ""}
      ${canWrite() ? `<button class="btn ghost" data-action="edit-appt" data-id="${a.id}">${icon("edit")}ویرایش</button>` : ""}
      ${canWrite() ? `<button class="btn danger" data-action="delete-appt" data-id="${a.id}">${icon("trash")}حذف جلسه</button>` : ""}
    </div>`,
  });
}

async function setApptStatus(id, status) {
  await api(`/api/appointments/${id}`, { method: "PATCH", body: { status } });
  closeModal();
  toast("وضعیت جلسه به‌روز شد");
  render();
}

/* ---------------- forms: tasks ---------------- */
async function openTaskForm(task = null) {
  const isTeam = state.me.role === "team";
  const [{ users }, { contacts }] = await Promise.all([
    api("/api/users"),
    isTeam || !canFeature("contacts") ? Promise.resolve({ contacts: [] }) : api("/api/contacts"),
  ]);
  const isOwner = state.me.role === "owner";
  const officeName = (uid) => {
    const u = users.find((x) => x.id === uid);
    const o = state.offices.find((x) => x.id === u?.office_id);
    return o ? ` — ${o.name}` : "";
  };
  openModal({
    title: task ? "ویرایش وظیفه" : "وظیفهٔ جدید",
    body: `<form data-form="task" data-id="${task?.id || ""}">
      <label class="field"><span>عنوان وظیفه</span><input id="title" type="text" value="${esc(task?.title || "")}" placeholder="مثلاً تماس با تأمین‌کننده" required /></label>
      ${isOwner ? `<label class="field"><span>دفتر</span><select id="office_id">${state.offices.map((o) => `<option value="${o.id}" ${task && task.office_id === o.id ? "selected" : ""}>${esc(o.name)}</option>`).join("")}</select></label>` : ""}
      <label class="field"><span>مهلت (اختیاری)</span>
        <div class="row-2" style="grid-template-columns:1fr auto;align-items:center">
          ${dateField("task-due", task?.due_date || J.todayISO())}
          <label class="switch" style="padding:0"><input type="checkbox" id="no-due" ${task && !task.due_date ? "checked" : ""} /><span class="small muted">بدون مهلت</span></label>
        </div>
      </label>
      <div class="row-2">
        <label class="field"><span>اولویت</span><select id="priority">${Object.entries(PRIORITY_LABEL).map(([k, v]) => `<option value="${k}" ${(task?.priority || "medium") === k ? "selected" : ""}>${v}</option>`).join("")}</select></label>
        <label class="field"><span>وضعیت</span><select id="status">${Object.entries(TASK_STATUS_LABEL).map(([k, v]) => `<option value="${k}" ${(task?.status || "todo") === k ? "selected" : ""}>${v}</option>`).join("")}</select></label>
      </div>
      ${!isTeam ? `<label class="field"><span>مسئول</span><select id="assignee"><option value="">بدون مسئول</option>${users.map((u) => `<option value="${u.id}" ${task?.assignee_user_id === u.id ? "selected" : ""}>${esc(u.name)}${isOwner ? esc(officeName(u.id)) : ""}</option>`).join("")}</select></label>` : ""}
      ${isTeam ? "" : `<label class="field"><span>مخاطب (اختیاری)</span><select id="contact"><option value="">بدون مخاطب</option>${contacts.map((c) => `<option value="${c.id}" ${task && contactRef(task) === String(c.id) ? "selected" : ""}>${esc(c.name)}</option>`).join("")}</select></label>`}
      <label class="field"><span>توضیح (اختیاری)</span><textarea id="note" placeholder="جزئیات وظیفه">${esc(task?.note || "")}</textarea></label>
      <button class="btn primary block" type="submit">${task ? "ذخیرهٔ تغییرات" : "ثبت وظیفه"}</button>
    </form>`,
  });
}

function openTaskDetail(id) {
  const t = state.tasks.find((x) => x.id === id);
  if (!t) return;
  const canEdit = state.me.role !== "team" || t.assignee_user_id === state.me.id;
  openModal({
    title: t.title,
    body: `<div class="stat-line"><span class="muted">وضعیت</span><span class="chip st-${t.status === "done" ? "completed" : t.status === "cancelled" ? "cancelled" : "scheduled"}">${TASK_STATUS_LABEL[t.status]}</span></div>
      <div class="stat-line"><span class="muted">اولویت</span><span class="chip pr-${t.priority}">${PRIORITY_LABEL[t.priority]}</span></div>
      <div class="stat-line"><span class="muted">مهلت</span><span>${t.due_date ? J.formatJalali(t.due_date, { withWeekday: true }) : "بدون مهلت"}</span></div>
      <div class="stat-line"><span class="muted">دفتر</span><span>${esc(t.office_name || "")}</span></div>
      ${t.assignee_name ? `<div class="stat-line"><span class="muted">مسئول</span><span>${esc(t.assignee_name)}</span></div>` : ""}
      ${t.contact_name ? `<div class="stat-line"><span class="muted">مخاطب</span><span>${esc(t.contact_name)}</span></div>` : ""}
      ${t.note ? `<p class="muted small" style="margin-top:10px">${esc(t.note)}</p>` : ""}`,
    footer: `<div class="modal-actions">
      ${t.status !== "done" ? `<button class="btn ghost" data-action="task-set" data-id="${t.id}" data-status="done">${icon("check")}انجام شد</button>` : `<button class="btn ghost" data-action="task-set" data-id="${t.id}" data-status="todo">بازگشایی</button>`}
      ${t.status !== "in_progress" && t.status !== "done" ? `<button class="btn ghost" data-action="task-set" data-id="${t.id}" data-status="in_progress">شروع کار</button>` : ""}
      ${t.status !== "cancelled" ? `<button class="btn ghost" data-action="task-set" data-id="${t.id}" data-status="cancelled">لغو وظیفه</button>` : ""}
      ${canEdit ? `<button class="btn ghost" data-action="edit-task" data-id="${t.id}">${icon("edit")}ویرایش</button>` : ""}
      ${canWrite() ? `<button class="btn danger" data-action="delete-task" data-id="${t.id}">${icon("trash")}حذف</button>` : ""}
    </div>`,
  });
}

async function setTaskStatus(id, status) {
  await api(`/api/tasks/${id}`, { method: "PATCH", body: { status } });
  closeModal();
  render();
}

/* ---------------- forms: contacts ---------------- */
function openContactForm(contact = null) {
  openModal({
    title: contact ? "ویرایش مخاطب" : "مخاطب جدید",
    body: `<form data-form="contact" data-id="${contact?.id || ""}">
      <label class="field"><span>نام</span><input id="name" type="text" value="${esc(contact?.name || "")}" required /></label>
      <label class="field"><span>موبایل</span><input id="phone" class="phone-input" type="tel" inputmode="tel" value="${esc(contact?.phone || "")}" placeholder="09121234567" /></label>
      <label class="field"><span>شرکت مخاطب (اختیاری)</span><input id="company_name" type="text" value="${esc(contact?.company_name || "")}" /></label>
      <label class="field"><span>ایمیل (اختیاری)</span><input id="email" type="email" value="${esc(contact?.email || "")}" dir="ltr" /></label>
      ${state.me.role === "owner" ? `<label class="field"><span>دفتر</span><select id="office_id">${state.offices.map((o) => `<option value="${o.id}" ${contact && contact.office_id === o.id ? "selected" : ""}>${esc(o.name)}</option>`).join("")}</select></label>` : ""}
      <label class="field"><span>یادداشت (اختیاری)</span><textarea id="note">${esc(contact?.note || "")}</textarea></label>
      <button class="btn primary block" type="submit">${contact ? "ذخیرهٔ تغییرات" : "ثبت مخاطب"}</button>
    </form>`,
  });
}

function openContactDetail(id) {
  const c = state.contacts.find((x) => x.id === id);
  if (!c) return;
  openModal({
    title: c.name,
    body: `${c.company_name ? `<div class="stat-line"><span class="muted">شرکت</span><span>${esc(c.company_name)}</span></div>` : ""}
      <div class="stat-line"><span class="muted">موبایل</span><span dir="ltr">${J.faNum(c.phone || "—")}</span></div>
      ${c.email ? `<div class="stat-line"><span class="muted">ایمیل</span><span dir="ltr">${esc(c.email)}</span></div>` : ""}
      <div class="stat-line"><span class="muted">دفتر</span><span>${esc(c.office_name || "")}</span></div>
      <div class="stat-line"><span class="muted">تعداد جلسه</span><span>${J.faNum(c.appointment_count)}</span></div>
      <div class="stat-line"><span class="muted">آخرین جلسه</span><span>${c.last_appointment ? J.formatJalali(c.last_appointment) : "—"}</span></div>
      ${c.note ? `<p class="muted small" style="margin-top:10px">${esc(c.note)}</p>` : ""}`,
    footer: `<div class="modal-actions">
      ${c.phone ? `<a class="btn ghost" href="tel:${esc(c.phone)}">${icon("phone")}تماس</a>` : ""}
      ${canWrite() ? `<button class="btn ghost" data-action="edit-contact" data-id="${c.id}">${icon("edit")}ویرایش</button>` : ""}
      ${canWrite() ? `<button class="btn danger" data-action="delete-contact" data-id="${c.id}">${icon("trash")}حذف مخاطب</button>` : ""}
    </div>`,
  });
}

/* ---------------- forms: petty cash ---------------- */
function openDepositForm() {
  openModal({
    title: "واریز به تنخواه",
    body: `<form data-form="deposit">
      <label class="field"><span>مبلغ (تومان)</span><input id="amount" class="phone-input" type="text" inputmode="numeric" placeholder="۱۰۰۰۰۰۰" required /></label>
      <label class="field"><span>تاریخ</span>${dateField("dep-date", J.todayISO())}</label>
      <label class="field"><span>توضیح (اختیاری)</span><input id="note" type="text" placeholder="مثلاً شارژ ماهانه" /></label>
      <button class="btn primary block" type="submit">ثبت واریز</button>
    </form>`,
  });
}

function openExpenseForm() {
  const isOwner = state.me.role === "owner";
  openModal({
    title: "ثبت هزینهٔ تنخواه",
    body: `<form data-form="expense">
      <label class="field"><span>مبلغ (تومان)</span><input id="amount" class="phone-input" type="text" inputmode="numeric" placeholder="۲۵۰۰۰۰" required /></label>
      <label class="field"><span>موضوع هزینه</span><input id="category" type="text" placeholder="مثلاً تاکسی، پذیرایی" required /></label>
      ${isOwner ? `<label class="field"><span>دفتر</span><select id="office_id">${state.offices.map((o) => `<option value="${o.id}">${esc(o.name)}</option>`).join("")}</select></label>` : ""}
      <label class="field"><span>تاریخ</span>${dateField("exp-date", J.todayISO())}</label>
      <label class="field"><span>پیوست‌ها (اختیاری، تا ۵ عکس یا PDF)</span><input id="attachments" type="file" accept="image/*,application/pdf" multiple /></label>
      <label class="field"><span>توضیح (اختیاری)</span><textarea id="note"></textarea></label>
      <button class="btn primary block" type="submit">ثبت هزینه</button>
    </form>`,
  });
}

async function compressImage(file) {
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
  const img = await new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = reject;
    image.src = dataUrl;
  });
  const max = 1000;
  const scale = Math.min(1, max / Math.max(img.width, img.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(img.width * scale));
  canvas.height = Math.max(1, Math.round(img.height * scale));
  canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.72);
}

async function showReceipt(id) {
  try {
    const { image } = await api(`/api/petty-cash/expenses/${id}/receipt`);
    openModal({
      title: "تصویر رسید",
      body: `<img src="${image}" alt="رسید" style="width:100%;border-radius:16px;border:1px solid var(--line)" />`,
      footer: `<a class="btn ghost block" href="${image}" download="receipt.jpg">دانلود تصویر</a>`,
    });
  } catch (err) {
    toast(err.message, "error");
  }
}

/* ---------------- attachments (photos and PDF files) ---------------- */
const MAX_ATTACHMENT_CHARS = 1_050_000;

function readFileDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("خواندن فایل ممکن نشد."));
    reader.readAsDataURL(file);
  });
}

async function prepareAttachment(file) {
  if (String(file.type || "").startsWith("image/")) {
    const data = await compressImage(file);
    if (data.length > MAX_ATTACHMENT_CHARS) throw new Error("حجم تصویر «" + file.name + "» زیاد است.");
    const name = String(file.name || "عکس").replace(/\.[^.]+$/, "") + ".jpg";
    return { name, mime: "image/jpeg", data };
  }
  if (file.type === "application/pdf") {
    const data = await readFileDataURL(file);
    if (data.length > MAX_ATTACHMENT_CHARS) throw new Error("حجم فایل «" + file.name + "» زیاد است. حداکثر حدود ۸۰۰ کیلوبایت.");
    return { name: file.name || "file.pdf", mime: "application/pdf", data };
  }
  throw new Error("فقط عکس یا فایل PDF قابل پیوست است.");
}

async function uploadAttachments(files, ownerType, ownerId) {
  const list = [...(files || [])];
  if (!list.length) return 0;
  if (list.length > 5) throw new Error("حداکثر ۵ فایل برای هر مورد مجاز است.");
  let done = 0;
  for (const file of list) {
    const item = await prepareAttachment(file);
    await api("/api/attachments", {
      method: "POST",
      body: { owner_type: ownerType, owner_id: ownerId, name: item.name, mime: item.mime, data: item.data },
    });
    done += 1;
  }
  return done;
}

function attachmentsBlock(list, ownerType, ownerId) {
  return `<div class="attach-block">
    <div class="attach-title">${icon("clip")}<span>پیوست‌ها${list.length ? ` (${J.faNum(list.length)})` : ""}</span></div>
    ${list.length
      ? `<div class="attach-list">${list.map((f) => `<div class="attach-row">
          <button class="attach-name" type="button" data-action="att-view" data-id="${f.id}">${icon("clip")}<span>${esc(f.name)}</span></button>
          ${canWrite() ? `<button class="icon-btn" type="button" data-action="att-delete" data-id="${f.id}" data-owner="${ownerType}" data-owner-id="${ownerId}" aria-label="حذف پیوست">${icon("trash")}</button>` : ""}
        </div>`).join("")}</div>`
      : `<p class="muted small">پیوستی ندارد.</p>`}
  </div>`;
}

async function showAttachment(id) {
  try {
    const { attachment } = await api(`/api/attachments/${id}`);
    const isImage = String(attachment.mime).startsWith("image/");
    openModal({
      title: attachment.name,
      body: isImage
        ? `<img src="${attachment.data}" alt="${esc(attachment.name)}" style="width:100%;border-radius:16px;border:1px solid var(--line)" />`
        : `<div class="empty soft">${icon("clip")}<p>فایل PDF است. برای دیدن آن دانلود کنید.</p></div>`,
      footer: `<a class="btn primary block" href="${attachment.data}" download="${esc(attachment.name)}">${icon("download")}دانلود ${esc(attachment.name)}</a>`,
    });
  } catch (err) {
    toast(err.message, "error");
  }
}

async function openExpenseDetail(id) {
  const e = state.expenses.find((x) => x.id === id);
  if (!e) return;
  let attachments = [];
  try {
    ({ attachments } = await api(`/api/attachments?owner_type=expense&owner_id=${e.id}`));
  } catch {
    attachments = [];
  }
  openModal({
    title: `هزینه: ${e.category}`,
    body: `<div class="stat-line"><span class="muted">مبلغ</span><span>${J.faMoney(e.amount)} تومان</span></div>
      <div class="stat-line"><span class="muted">تاریخ</span><span>${J.formatJalali(e.date, { withWeekday: true })}</span></div>
      <div class="stat-line"><span class="muted">دفتر</span><span>${esc(e.office_name || "")}</span></div>
      ${e.note ? `<p class="muted small" style="margin-top:10px">${esc(e.note)}</p>` : ""}
      ${Number(e.has_receipt) ? `<button class="btn ghost sm block" style="margin-top:10px" data-action="receipt" data-id="${e.id}">${icon("camera")}دیدن تصویر رسید</button>` : ""}
      ${attachmentsBlock(attachments, "expense", e.id)}`,
    footer: `<button class="btn ghost block" data-action="close-modal">بستن</button>`,
  });
}

function exportExpensesCsv() {
  const rep = state.report;
  if (!rep || !rep.expenses?.length) return;
  const cell = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const lines = [["ردیف", "تاریخ", "موضوع", "دفتر", "مبلغ (تومان)", "توضیح"]];
  rep.expenses.forEach((e, i) => {
    lines.push([J.faNum(i + 1), J.formatJalali(e.date), e.category, e.office_name, String(e.amount), e.note || ""]);
  });
  lines.push(["", "", "جمع کل", "", String(rep.total), ""]);
  const csv = "\uFEFF" + lines.map((row) => row.map(cell).join(",")).join("\r\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `gozaresh-tankhah-${rep.jy}-${String(rep.jm).padStart(2, "0")}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

/* ---------------- forms: offices & members ---------------- */
function openOfficeForm() {
  openModal({
    title: "دفتر جدید",
    body: `<form data-form="office">
      <label class="field"><span>نام دفتر</span><input id="name" type="text" placeholder="مثلاً دفتر فروش" required /></label>
      <button class="btn primary block" type="submit">ساخت دفتر</button>
    </form>`,
  });
}

function featureChecks(selected = FEATURE_ORDER) {
  return `<div class="feat-grid">${FEATURE_ORDER.map(
    (k) => `<label class="feat-check">
      <input type="checkbox" data-feature="${k}" ${selected.includes(k) ? "checked" : ""} />
      <span>${FEATURE_LABELS[k]}</span>
    </label>`,
  ).join("")}</div>`;
}

function readFeatureChecks() {
  return [...document.querySelectorAll("[data-feature]")].filter((x) => x.checked).map((x) => x.dataset.feature);
}

function openMemberForm(officeId) {
  const isOwner = state.me.role === "owner";
  const fallback = Number(officeId) || Number(state.me.office_id) || Number(state.offices[0]?.id) || 0;
  openModal({
    title: "عضو جدید",
    body: `<form data-form="member" data-office-id="${fallback}">
      <label class="field"><span>نام و نام خانوادگی</span><input id="name" type="text" required /></label>
      <label class="field"><span>شمارهٔ موبایل</span><input id="phone" class="phone-input" type="tel" inputmode="tel" placeholder="09121234567" required /></label>
      <label class="field"><span>رمز موقت ۴ رقمی</span><input id="temp_pin" class="pin-input" type="text" inputmode="numeric" maxlength="4" placeholder="••••" required /></label>
      ${isOwner ? `<label class="field"><span>نقش</span><select id="role"><option value="team">همکار دفتر</option><option value="office_manager">رئیس دفتر</option></select></label>` : ""}
      ${isOwner ? `<label class="field"><span>دسترسی‌های این شخص</span>${featureChecks(["appointments", "tasks"])}</label>` : ""}
      <p class="muted small" style="margin-bottom:12px">همکار با «فراموشی رمز» می‌تواند رمز خودش را بسازد.</p>
      <button class="btn primary block" type="submit">افزودن عضو</button>
    </form>`,
  });
  const roleSelect = el("role");
  if (roleSelect) {
    roleSelect.addEventListener("change", () => {
      const keys = roleSelect.value === "office_manager" ? FEATURE_ORDER : ["appointments", "tasks"];
      document.querySelectorAll("[data-feature]").forEach((box) => {
        box.checked = keys.includes(box.dataset.feature);
      });
    });
  }
}

function openPermissionsForm(member) {
  openModal({
    title: `دسترسی‌های ${member.name}`,
    body: `<form data-form="member-perms" data-id="${member.id}">
      <p class="muted small" style="margin-bottom:10px">هر بخش را جداگانه برای ${esc(member.name)} روشن یا خاموش کنید.</p>
      ${featureChecks(member.permissions || [])}
      <button class="btn primary block" type="submit" style="margin-top:14px">ذخیرهٔ دسترسی‌ها</button>
    </form>`,
  });
}

async function openOfficeMembers(officeId) {
  const office = state.offices.find((o) => o.id === Number(officeId));
  const { members } = await api(`/api/offices/${officeId}/members`);
  state.users = members;
  openModal({
    title: `اعضای ${office?.name || "دفتر"}`,
    body: members.length
      ? members
          .map(
            (m) => `<div class="member-row col">
              <div style="display:flex;align-items:center;gap:10px;width:100%">
                <span class="avatar ${m.role === "office_manager" ? "" : "green"}">${esc(m.name.trim().charAt(0))}</span>
                <div class="grow"><strong style="font-size:13.5px">${esc(m.name)}</strong>
                  <span class="meta small muted" style="display:block" dir="ltr">${J.faNum(m.phone)}</span></div>
                <span class="tag-role">${roleLabel(m.role)}</span>
              </div>
              <div class="feat-line">${featureChips(m)}</div>
              <div class="row-2" style="margin-top:8px">
                <button class="btn ghost sm" data-action="member-perms" data-id="${m.id}">${icon("shield")}دسترسی‌ها</button>
                <button class="btn ${m.active ? "ghost" : "danger"} sm" data-action="toggle-member" data-id="${m.id}" data-active="${m.active}">${m.active ? "غیرفعال" : "فعال"}</button>
              </div>
            </div>`,
          )
          .join("")
      : `<div class="empty"><p>هنوز عضوی اضافه نشده است.</p></div>`,
    footer: `<button class="btn ghost block" data-action="new-member" data-office-id="${officeId}">${icon("plus")}افزودن عضو</button>`,
  });
}

async function openManagerForm(officeId) {
  const { users } = await api("/api/users");
  const office = state.offices.find((o) => o.id === officeId);
  openModal({
    title: `رئیس دفتر ${office?.name || ""}`,
    body: `<form data-form="manager" data-office-id="${officeId}">
      <label class="field"><span>انتخاب رئیس دفتر</span><select id="user_id"><option value="">بدون رئیس دفتر</option>${users
        .map((u) => `<option value="${u.id}" ${office?.manager_name === u.name ? "selected" : ""}>${esc(u.name)} — ${roleLabel(u.role)}</option>`)
        .join("")}</select></label>
      <p class="muted small" style="margin-bottom:12px">رئیس دفتر قبلی به نقش همکار برمی‌گردد.</p>
      <button class="btn primary block" type="submit">ذخیره</button>
    </form>`,
  });
}

function openProfileForm() {
  openModal({
    title: "ویرایش نام",
    body: `<form data-form="profile">
      <label class="field"><span>نام و نام خانوادگی</span><input id="name" type="text" value="${esc(state.me.name)}" required /></label>
      <button class="btn primary block" type="submit">ذخیره</button>
    </form>`,
  });
}

function openChangePinForm() {
  openModal({
    title: "تغییر رمز",
    body: `<form data-form="change-pin">
      <label class="field"><span>رمز فعلی</span><input id="current_pin" class="pin-input" type="password" inputmode="numeric" maxlength="4" required /></label>
      <label class="field"><span>رمز جدید</span><input id="new_pin" class="pin-input" type="password" inputmode="numeric" maxlength="4" required /></label>
      <button class="btn primary block" type="submit">تغییر رمز</button>
    </form>`,
  });
}

function openCompanyLimitForm() {
  openModal({
    title: "سقف تنخواه شرکت",
    body: `<form data-form="company-limit">
      <label class="field"><span>سقف (تومان)</span><input id="limit" class="phone-input" type="text" inputmode="numeric" value="${state.company?.petty_cash_limit || 0}" required /></label>
      <p class="muted small" style="margin-bottom:12px">هزینه بیش از موجودی یا بیش از این سقف ثبت نمی‌شود.</p>
      <button class="btn primary block" type="submit">ذخیره</button>
    </form>`,
  });
}

/* ---------------- action handlers ---------------- */
const actions = {
  "close-modal": () => closeModal(),
  noop: () => {},
  refresh: () => render(),
  menu: () => openMenu(),
  go: (d) => goRoute(d),
  home: () => goRoute({ route: "today" }),
  "auth-mode": (d) => {
    state.authMode = d.mode;
    state.forgotStep = 1;
    renderAuth();
  },
  "filter-tasks": (d) => {
    state.taskFilter = d.filter;
    render();
  },
  "task-priority": (d) => {
    state.taskPriority = d.priority || "";
    render();
  },
  "appt-status-filter": (d) => {
    state.apptStatus = d.status || "";
    render();
  },
  "report-month": (d) => {
    state.reportOffset = Math.max(0, (state.reportOffset || 0) + (d.dir === "prev" ? 1 : -1));
    render();
  },
  "export-expenses": () => {
    exportExpensesCsv();
    toast("فایل خروجی ساخته شد");
  },
  "expense-detail": (d) => openExpenseDetail(Number(d.id)),
  "att-view": (d) => showAttachment(Number(d.id)),
  "att-delete": (d) =>
    confirmDialog("این پیوست حذف شود؟", async () => {
      await api(`/api/attachments/${d.id}`, { method: "DELETE" });
      toast("پیوست حذف شد");
      const owner = d.owner;
      const ownerId = Number(d.ownerId);
      setTimeout(() => {
        render();
        if (owner === "appointment") openAppointmentDetail(ownerId);
        else openExpenseDetail(ownerId);
      }, 80);
    }),
  "cash-tab": (d) => {
    state.cashTab = d.tab;
    render();
  },
  "new-appointment": () => openAppointmentForm(),
  "new-task": () => openTaskForm(),
  "new-contact": () => openContactForm(),
  "new-expense": () => openExpenseForm(),
  "new-deposit": () => openDepositForm(),
  "appt-detail": (d) => openAppointmentDetail(Number(d.id)),
  "task-detail": (d) => openTaskDetail(Number(d.id)),
  "contact-detail": (d) => openContactDetail(Number(d.id)),
  "edit-appt": (d) => {
    const a = state.appointments.find((x) => x.id === Number(d.id));
    if (a) openAppointmentForm(a);
  },
  "edit-task": (d) => {
    const t = state.tasks.find((x) => x.id === Number(d.id));
    if (t) openTaskForm(t);
  },
  "edit-contact": (d) => {
    const c = state.contacts.find((x) => x.id === Number(d.id));
    if (c) openContactForm(c);
  },
  "appt-approve": async (d) => {
    try {
      const res = await api(`/api/appointments/${d.id}/approval`, { method: "POST", body: { approve: d.approve === "1" } });
      toast(res.status === "confirmed" ? "جلسه تأیید شد" : "جلسه تأیید نشد");
      render();
    } catch (err) {
      toast(err.message, "error");
    }
  },
  "appt-status": async (d) => {
    try {
      await setApptStatus(Number(d.id), d.status);
    } catch (err) {
      toast(err.message, "error");
    }
  },
  "task-set": async (d) => {
    try {
      await setTaskStatus(Number(d.id), d.status);
    } catch (err) {
      toast(err.message, "error");
    }
  },
  "task-toggle": async (d) => {
    const status = d.status === "done" ? "todo" : d.status === "todo" ? "in_progress" : "done";
    try {
      await api(`/api/tasks/${d.id}`, { method: "PATCH", body: { status } });
      render();
    } catch (err) {
      toast(err.message, "error");
    }
  },
  "delete-appt": (d) =>
    confirmDialog("این جلسه حذف شود؟", async () => {
      await api(`/api/appointments/${d.id}`, { method: "DELETE" });
      toast("جلسه حذف شد");
      render();
    }),
  "delete-task": (d) =>
    confirmDialog("این وظیفه حذف شود؟", async () => {
      await api(`/api/tasks/${d.id}`, { method: "DELETE" });
      toast("وظیفه حذف شد");
      render();
    }),
  "delete-contact": (d) =>
    confirmDialog("این مخاطب حذف شود؟ جلسه‌های مرتبط بدون مخاطب می‌مانند.", async () => {
      await api(`/api/contacts/${d.id}`, { method: "DELETE" });
      toast("مخاطب حذف شد");
      render();
    }),
  "read-all": async () => {
    await api("/api/notifications/read-all", { method: "POST" });
    state.unread = 0;
    render();
  },
  "notif-read": async (d) => {
    await api(`/api/notifications/${d.id}/read`, { method: "PATCH" });
    render();
  },
  receipt: (d) => showReceipt(Number(d.id)),
  "new-office": () => openOfficeForm(),
  "new-member": (d) => openMemberForm(Number(d["office-id"])),
  "office-members": (d) => openOfficeMembers(Number(d.id)),
  "member-perms": (d) => {
    const member = state.users.find((u) => u.id === Number(d.id));
    if (member) openPermissionsForm(member);
  },
  "dashboard-layout": () => openDashboardLayout(),
  "office-manager": (d) => openManagerForm(Number(d.id)),
  "delete-office": (d) =>
    confirmDialog("این دفتر حذف شود؟ فقط دفتر بدون دادهٔ کاری حذف می‌شود.", async () => {
      await api(`/api/offices/${d.id}`, { method: "DELETE" });
      toast("دفتر حذف شد");
      render();
    }),
  "toggle-member": async (d) => {
    try {
      await api(`/api/users/${d.id}`, { method: "PATCH", body: { active: d.active === "1" ? 0 : 1 } });
      toast(d.active === "1" ? "کاربر غیرفعال شد" : "کاربر فعال شد");
      render();
    } catch (err) {
      toast(err.message, "error");
    }
  },
  "edit-profile": () => openProfileForm(),
  "change-pin": () => openChangePinForm(),
  "company-limit": () => openCompanyLimitForm(),
  "push-on": async () => {
    await enablePush();
    toast("اعلان‌ها روشن شد");
    render();
  },
  "push-off": async () => {
    await disablePush();
    toast("اعلان‌ها خاموش شد");
    render();
  },
  "push-test": async () => {
    await api("/api/push/test", { method: "POST" });
    toast("اعلان آزمایشی فرستاده شد");
  },
  logout: async () => {
    try {
      await api("/api/auth/logout", { method: "POST" });
    } catch {
      /* ignore */
    }
    state.me = null;
    navStack.length = 0;
    closeModal();
    renderAuth();
    toast("از حساب خارج شدید");
  },
};

/* ---------------- form handlers ---------------- */
const forms = {
  async login(form) {
    const payload = { phone: val("phone"), pin: val("pin") };
    await api("/api/auth/login", { method: "POST", body: payload });
    await afterLogin();
    toast("خوش آمدید");
  },
  async register(form) {
    const payload = {
      company_name: val("company_name"),
      owner_name: val("owner_name"),
      phone: val("phone"),
      pin: val("pin"),
    };
    await api("/api/auth/companies", { method: "POST", body: payload });
    await afterLogin();
    toast("شرکت ساخته شد");
  },
  async forgot(form) {
    const phone = val("phone");
    const res = await api("/api/auth/forgot", { method: "POST", body: { phone } });
    state.forgotPhone = J.toLatinDigits(phone).replace(/\D/g, "");
    state.forgotStep = 2;
    state.smsSandbox = res.sandbox;
    renderAuth();
    if (res.code) toast(`دیدگاه آزمایشی: کد ${res.code}`);
  },
  async reset(form) {
    await api("/api/auth/reset", {
      method: "POST",
      body: { phone: state.forgotPhone, code: val("code"), new_pin: val("new_pin") },
    });
    state.authMode = "login";
    state.forgotStep = 1;
    await afterLogin();
    toast("رمز جدید ثبت شد");
  },
  async appointment(form) {
    const id = form.dataset.id;
    const start = readTimeField("start");
    if (!start || !val("start")) throw new Error("ساعت شروع را ۲۴ ساعتی بنویسید، مثلاً ۱۴:۳۰.");
    const end = val("end") ? readTimeField("end") : null;
    if (val("end") && !end) throw new Error("ساعت پایان را ۲۴ ساعتی بنویسید، مثلاً ۱۵:۳۰.");
    const payload = {
      title: val("title"),
      date: readDate("appt-date"),
      start_time: start,
      end_time: end,
      contact_id: val("contact") || null,
      location: val("location"),
      note: val("note"),
    };
    if (el("needs_approval")) payload.needs_approval = el("needs_approval").checked;
    if (val("office_id")) payload.office_id = Number(val("office_id"));
    let apptId = id ? Number(id) : 0;
    if (id) {
      if (val("status")) payload.status = val("status");
      await api(`/api/appointments/${id}`, { method: "PATCH", body: payload });
    } else {
      const res = await api("/api/appointments", { method: "POST", body: payload });
      apptId = Number(res.appointment?.id || 0);
    }
    const files = el("attachments")?.files;
    if (files && files.length && apptId) {
      toast("در حال بارگذاری پیوست‌ها…");
      try {
        await uploadAttachments(files, "appointment", apptId);
      } catch (err) {
        closeModal();
        toast(err.message || "بارگذاری پیوست‌ها ناقص ماند", "error");
        render();
        return;
      }
    }
    closeModal();
    toast(id ? "جلسه به‌روز شد" : "جلسه ثبت شد");
    render();
  },
  async task(form) {
    const id = form.dataset.id;
    const payload = {
      title: val("title"),
      priority: val("priority"),
      status: val("status"),
      note: val("note"),
      due_date: el("no-due")?.checked ? null : readDate("task-due"),
    };
    if (el("contact")) payload.contact_id = val("contact") || null;
    if (val("office_id")) payload.office_id = Number(val("office_id"));
    if (el("assignee")) payload.assignee_user_id = val("assignee") || null;
    if (id) {
      await api(`/api/tasks/${id}`, { method: "PATCH", body: payload });
    } else {
      await api("/api/tasks", { method: "POST", body: payload });
    }
    closeModal();
    toast(id ? "وظیفه به‌روز شد" : "وظیفه ثبت شد");
    render();
  },
  async contact(form) {
    const id = form.dataset.id;
    const payload = {
      name: val("name"),
      phone: val("phone"),
      email: val("email"),
      company_name: val("company_name"),
      note: val("note"),
    };
    if (val("office_id")) payload.office_id = Number(val("office_id"));
    if (id) await api(`/api/contacts/${id}`, { method: "PATCH", body: payload });
    else await api("/api/contacts", { method: "POST", body: payload });
    closeModal();
    toast(id ? "مخاطب به‌روز شد" : "مخاطب ثبت شد");
    render();
  },
  async deposit() {
    const payload = { amount: J.toLatinDigits(val("amount")), date: readDate("dep-date"), note: val("note") };
    await api("/api/petty-cash/deposits", { method: "POST", body: payload });
    closeModal();
    toast("واریز ثبت شد");
    render();
  },
  async expense() {
    const payload = {
      amount: J.toLatinDigits(val("amount")),
      category: val("category"),
      date: readDate("exp-date"),
      note: val("note"),
    };
    if (val("office_id")) payload.office_id = Number(val("office_id"));
    const res = await api("/api/petty-cash/expenses", { method: "POST", body: payload });
    const files = el("attachments")?.files;
    if (files && files.length && res.id) {
      toast("در حال بارگذاری پیوست‌ها…");
      try {
        await uploadAttachments(files, "expense", res.id);
      } catch (err) {
        closeModal();
        toast(err.message || "بارگذاری پیوست‌ها ناقص ماند", "error");
        render();
        return;
      }
    }
    closeModal();
    toast("هزینه ثبت شد");
    render();
  },
  async office() {
    await api("/api/offices", { method: "POST", body: { name: val("name") } });
    closeModal();
    toast("دفتر ساخته شد");
    render();
  },
  async "dashboard-layout"(form) {
    const shown = [...form.querySelectorAll("[data-feature]")].filter((b) => b.checked).map((b) => b.dataset.feature);
    const hidden = FEATURE_ORDER.filter((k) => canFeature(k) && !shown.includes(k));
    const res = await api("/api/me", { method: "PATCH", body: { dashboard_hidden: hidden } });
    state.me = res.user;
    closeModal();
    toast("چیدمان داشبورد ذخیره شد");
    render();
  },
  async member(form) {
    const officeId = Number(form.dataset.officeId) || Number(state.me.office_id) || Number(state.offices[0]?.id);
    if (!officeId) throw new Error("اول یک دفتر بسازید، بعد عضو اضافه کنید.");
    const payload = {
      name: val("name"),
      phone: val("phone"),
      temp_pin: val("temp_pin"),
      role: val("role") || "team",
    };
    if (state.me.role === "owner") payload.permissions = readFeatureChecks();
    await api(`/api/offices/${officeId}/members`, { method: "POST", body: payload });
    closeModal();
    toast("عضو اضافه شد");
    render();
  },
  async "member-perms"(form) {
    await api(`/api/users/${form.dataset.id}`, {
      method: "PATCH",
      body: { permissions: readFeatureChecks() },
    });
    closeModal();
    toast("دسترسی‌ها ذخیره شد");
    render();
  },
  async manager(form) {
    const officeId = form.dataset["officeId"] || form.dataset.officeId;
    await api(`/api/offices/${officeId}/manager`, { method: "PATCH", body: { user_id: val("user_id") || null } });
    closeModal();
    toast("رئیس دفتر تعیین شد");
    render();
  },
  async profile() {
    await api("/api/me", { method: "PATCH", body: { name: val("name") } });
    state.me = (await api("/api/me")).user;
    closeModal();
    toast("نام به‌روز شد");
    render();
  },
  async "change-pin"() {
    await api("/api/auth/change-pin", {
      method: "POST",
      body: { current_pin: val("current_pin"), new_pin: val("new_pin") },
    });
    closeModal();
    toast("رمز تغییر کرد");
  },
  async "company-limit"() {
    const res = await api("/api/company", {
      method: "PATCH",
      body: { petty_cash_limit: J.toLatinDigits(val("limit")) },
    });
    state.company = res.company;
    closeModal();
    toast("سقف تنخواه ذخیره شد");
    render();
  },
};

/* ---------------- events ---------------- */
document.addEventListener("click", async (event) => {
  const btn = event.target.closest("[data-action]");
  if (!btn) return;
  const handler = actions[btn.dataset.action];
  if (!handler) return;
  event.preventDefault();
  try {
    await handler(btn.dataset, btn);
  } catch (err) {
    toast(err.message || "خطا رخ داد", "error");
  }
});

document.addEventListener("submit", async (event) => {
  const form = event.target.closest("form[data-form]");
  if (!form) return;
  event.preventDefault();
  const handler = forms[form.dataset.form];
  if (!handler) return;
  const buttons = form.querySelectorAll("button");
  buttons.forEach((b) => (b.disabled = true));
  try {
    await handler(form);
  } catch (err) {
    toast(err.message || "خطا رخ داد", "error");
  } finally {
    buttons.forEach((b) => (b.disabled = false));
  }
});

document.addEventListener("change", (event) => {
  const target = event.target;
  if (target.matches(".datefield select")) {
    const box = target.closest(".datefield");
    syncDateField(box);
  }
  if (target.matches(".time-input")) {
    const clean = readTimeValue(target.value);
    if (clean) target.value = clean;
  }
  if (target.matches("[data-feature]")) {
    const label = target.closest(".layout-switch")?.querySelector("span");
    if (label) label.textContent = target.checked ? "در داشبورد" : "در منو";
  }
});

let searchTimer;
document.addEventListener("input", (event) => {
  const target = event.target;
  const kind = target.matches("input[data-search]") ? target.dataset.search : "";
  if (!kind) return;
  if (kind === "contacts") {
    clearTimeout(searchTimer);
    const value = target.value;
    searchTimer = setTimeout(() => {
      state.contactsQuery = value;
      if (state.route === "contacts") {
        api(`/api/contacts${value ? `?q=${encodeURIComponent(value)}` : ""}`)
          .then(({ contacts }) => {
            state.contacts = contacts;
            render().then(() => {
              const field = el("contact-search");
              if (field) {
                field.focus();
                field.setSelectionRange(field.value.length, field.value.length);
              }
            });
          })
          .catch(() => {});
      }
    }, 320);
    return;
  }
  clearTimeout(searchTimer);
  const value = target.value;
  searchTimer = setTimeout(() => {
    if (kind === "tasks") {
      state.taskQuery = value;
      if (state.route === "tasks") {
        render().then(() => {
          const field = el("task-search");
          if (field) {
            field.focus();
            field.setSelectionRange(field.value.length, field.value.length);
          }
        });
      }
    } else if (kind === "appointments") {
      state.apptQuery = value;
      if (state.route === "calendar") {
        render().then(() => {
          const field = el("appt-search");
          if (field) {
            field.focus();
            field.setSelectionRange(field.value.length, field.value.length);
          }
        });
      }
    }
  }, 320);
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") closeModal();
});

/* ---------------- boot ---------------- */
async function boot() {
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
    navigator.serviceWorker.addEventListener("message", (event) => {
      if (event.data?.type === "open-route" && state.me) goRoute({ route: event.data.route || "notifications" });
    });
  }
  try {
    await afterLogin();
  } catch {
    state.me = null;
    renderAuth();
  }
}

boot();
