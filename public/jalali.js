// Jalali (Persian) calendar helpers. Pure JS, shared by server and client.

const FA_DIGITS = ["۰", "۱", "۲", "۳", "۴", "۵", "۶", "۷", "۸", "۹"];
const AR_DIGITS = ["٠", "١", "٢", "٣", "٤", "٥", "٦", "٧", "٨", "٩"];

export const MONTHS = [
  "فروردین", "اردیبهشت", "خرداد", "تیر", "مرداد", "شهریور",
  "مهر", "آبان", "آذر", "دی", "بهمن", "اسفند",
];

export const WEEKDAYS = ["یکشنبه", "دوشنبه", "سه‌شنبه", "چهارشنبه", "پنجشنبه", "جمعه", "شنبه"];
export const WEEKDAYS_SHORT = ["ی", "د", "س", "چ", "پ", "ج", "ش"];

export function toLatinDigits(value) {
  return String(value ?? "")
    .replace(/[۰-۹]/g, (d) => String(FA_DIGITS.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d)));
}

export function faNum(value) {
  return String(value ?? "").replace(/[0-9]/g, (d) => FA_DIGITS[Number(d)]);
}

export function faMoney(value) {
  const n = Math.round(Number(value) || 0);
  const sign = n < 0 ? "-" : "";
  const grouped = Math.abs(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, "٬");
  return sign + faNum(grouped);
}

const div = (a, b) => Math.trunc(a / b);
const mod = (a, b) => a - Math.trunc(a / b) * b;

const BREAKS = [-61, 9, 38, 199, 426, 686, 756, 818, 1111, 1181, 1210, 1635, 2060, 2097, 2192, 2262, 2324, 2394, 2456, 3178];

function jalCal(jy) {
  const gy = jy + 621;
  let leapJ = -14;
  let jp = BREAKS[0];
  let jump = 0;
  let jm = 0;
  let n;
  for (let i = 1; i < BREAKS.length; i += 1) {
    jm = BREAKS[i];
    jump = jm - jp;
    if (jy < jm) break;
    leapJ = leapJ + div(jump, 33) * 8 + div(mod(jump, 33), 4);
    jp = jm;
  }
  n = jy - jp;
  leapJ = leapJ + div(n, 33) * 8 + div(mod(n, 33) + 3, 4);
  if (mod(jump, 33) === 4 && jump - n === 4) leapJ += 1;
  const leapG = div(gy, 4) - div((div(gy, 100) + 1) * 3, 4) - 150;
  const march = 20 + leapJ - leapG;
  if (jump - n < 6) n = n - jump + div(jump + 4, 33) * 33;
  let leap = mod(mod(n + 1, 33) - 1, 4);
  if (leap === -1) leap = 4;
  return { leap, gy, march };
}

function g2d(gy, gm, gd) {
  let d = div((gy + div(gm - 8, 6) + 100100) * 1461, 4) +
    div(153 * mod(gm + 9, 12) + 2, 5) + gd - 34840408;
  d = d - div(div(gy + 100100 + div(gm - 8, 6), 100) * 3, 4) + 752;
  return d;
}

function d2g(jdn) {
  let j = 4 * jdn + 139361631;
  j = j + div(div(4 * jdn + 183187720, 146097) * 3, 4) * 4 - 3908;
  const i = div(mod(j, 1461), 4) * 5 + 308;
  const gd = div(mod(i, 153), 5) + 1;
  const gm = mod(div(i, 153), 12) + 1;
  const gy = div(j, 1461) - 100100 + div(8 - gm, 6);
  return { gy, gm, gd };
}

function j2d(jy, jm, jd) {
  const r = jalCal(jy);
  return g2d(r.gy, 3, r.march) + (jm - 1) * 31 - div(jm, 7) * (jm - 7) + jd - 1;
}

function d2j(jdn) {
  const gy = d2g(jdn).gy;
  let jy = gy - 621;
  const r = jalCal(jy);
  let k = jdn - g2d(gy, 3, r.march);
  if (k >= 0) {
    if (k <= 185) return { jy, jm: 1 + div(k, 31), jd: mod(k, 31) + 1 };
    k -= 186;
  } else {
    jy -= 1;
    k += 179;
    if (r.leap === 1) k += 1;
  }
  return { jy, jm: 7 + div(k, 30), jd: mod(k, 30) + 1 };
}

const pad = (n) => String(n).padStart(2, "0");

/** ISO date string (YYYY-MM-DD) for today in Tehran. */
export function todayISO() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tehran", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date());
  return parts;
}

export function isoToDate(iso) {
  return new Date(`${iso}T00:00:00Z`);
}

export function dateToISO(date) {
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

export function addDays(iso, days) {
  const d = isoToDate(iso);
  d.setUTCDate(d.getUTCDate() + days);
  return dateToISO(d);
}

export function isoToJ(iso) {
  const d = isoToDate(iso);
  return d2j(g2d(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()));
}

export function jToISO(jy, jm, jd) {
  const g = d2g(j2d(jy, jm, jd));
  return `${g.gy}-${pad(g.gm)}-${pad(g.gd)}`;
}

export function isLeapJalali(jy) {
  return jalCal(jy).leap === 0;
}

export function jalaliMonthDays(jy, jm) {
  if (jm <= 6) return 31;
  if (jm <= 11) return 30;
  return isLeapJalali(jy) ? 30 : 29;
}

/** "۱۴ دی ۱۴۰۵" or "۱۴ دی". */
export function formatJalali(iso, { withYear = true, withWeekday = false } = {}) {
  if (!iso) return "—";
  const { jy, jm, jd } = isoToJ(iso);
  const body = `${faNum(jd)} ${MONTHS[jm - 1]}`;
  const out = withYear ? `${body} ${faNum(jy)}` : body;
  return withWeekday ? `${weekdayName(iso)}، ${out}` : out;
}

export function formatJalaliShort(iso) {
  return formatJalali(iso, { withYear: false });
}

export function weekdayName(iso) {
  return WEEKDAYS[isoToDate(iso).getUTCDay()];
}

export function weekdayShort(iso) {
  return WEEKDAYS_SHORT[isoToDate(iso).getUTCDay()];
}

export function weekdayIndex(iso) {
  return isoToDate(iso).getUTCDay();
}

/** Range of a given Jalali month as ISO dates. */
export function jalaliMonthRange(jy, jm) {
  const from = jToISO(jy, jm, 1);
  const next = jm === 12 ? { y: jy + 1, m: 1 } : { y: jy, m: jm + 1 };
  const to = addDays(jToISO(next.y, next.m, 1), -1);
  return { from, to, jy, jm };
}

/** Current Jalali month range as ISO dates. */
export function currentJalaliMonthRange(baseISO = todayISO()) {
  const { jy, jm } = isoToJ(baseISO);
  const from = jToISO(jy, jm, 1);
  const next = jm === 12 ? { y: jy + 1, m: 1 } : { y: jy, m: jm + 1 };
  const to = addDays(jToISO(next.y, next.m, 1), -1);
  return { from, to, jy, jm };
}

export function relativeDayLabel(iso, today = todayISO()) {
  if (iso === today) return "امروز";
  if (iso === addDays(today, 1)) return "فردا";
  if (iso === addDays(today, -1)) return "دیروز";
  return formatJalaliShort(iso);
}
