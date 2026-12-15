/**
 * Pin hashing and random helpers that run on both Bun and Cloudflare Workers
 * (WebCrypto only, no node:crypto).
 */
const ITERATIONS = 1000;
const KEYLEN = 32; // bytes
const encoder = new TextEncoder();

const FA = "۰۱۲۳۴۵۶۷۸۹";
const AR = "٠١٢٣٤٥٦٧٨٩";

/** Convert Persian/Arabic digits to latin digits. */
export function toLatinDigits(value) {
  return String(value ?? "")
    .replace(/[۰-۹]/g, (d) => String(FA.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String(AR.indexOf(d)));
}

/** Normalize an Iranian mobile number to 09XXXXXXXXX, or return "" when invalid. */
export function normalizePhone(value) {
  let digits = toLatinDigits(value).replace(/[^0-9]/g, "");
  if (digits.startsWith("0098")) digits = "0" + digits.slice(4);
  else if (digits.startsWith("98") && digits.length === 12) digits = "0" + digits.slice(2);
  else if (digits.length === 10 && digits.startsWith("9")) digits = "0" + digits;
  if (!/^09\d{9}$/.test(digits)) return "";
  return digits;
}

/** True when the value is a 4 digit pin. */
export function isPin(value) {
  return /^\d{4}$/.test(toLatinDigits(value));
}

function toHex(buffer) {
  return [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function fromHex(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

async function derive(pin, saltHex) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(toLatinDigits(pin)), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: fromHex(saltHex), iterations: ITERATIONS, hash: "SHA-256" },
    key,
    KEYLEN * 8,
  );
  return toHex(bits);
}

export async function hashPin(pin) {
  const salt = toHex(crypto.getRandomValues(new Uint8Array(16)));
  const hash = await derive(pin, salt);
  return `pbkdf2$${ITERATIONS}$${salt}$${hash}`;
}

export async function verifyPin(pin, stored) {
  try {
    const [alg, iterations, salt, hash] = String(stored).split("$");
    if (alg !== "pbkdf2" || Number(iterations) !== ITERATIONS) return false;
    const candidate = await derive(pin, salt);
    if (candidate.length !== hash.length) return false;
    let diff = 0;
    for (let i = 0; i < candidate.length; i += 1) diff |= candidate.charCodeAt(i) ^ hash.charCodeAt(i);
    return diff === 0;
  } catch {
    return false;
  }
}

/** SHA-256 hex digest, used to store session tokens without their plaintext. */
export async function hashToken(token) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(String(token)));
  return toHex(digest);
}

export function randomToken(bytes = 32) {
  return toHex(crypto.getRandomValues(new Uint8Array(bytes)));
}

export function randomCode() {
  const value = crypto.getRandomValues(new Uint32Array(1))[0] % 9000;
  return String(1000 + value);
}
