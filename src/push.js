/**
 * Web Push sender for the browser notification services (Android/Chrome, Windows
 * Chrome/Edge, Firefox, iOS Home Screen app). No third-party account is needed:
 * the VAPID key pair is generated once and kept in app_meta.
 * Uses WebCrypto only, so it runs on Bun and Cloudflare Workers.
 */
const encoder = new TextEncoder();
let config = null;

/** Cloudflare Workers have no process.env, so the Worker passes its env here. */
export function configurePush(env) {
  config = env || {};
}

function settings() {
  if (config) return config;
  if (typeof process !== "undefined" && process.env) return process.env;
  return {};
}

function b64uEncode(bytes) {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function b64uDecode(text) {
  const norm = String(text).replace(/-/g, "+").replace(/_/g, "/");
  const padded = norm + "=".repeat((4 - (norm.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

function concatBytes(...parts) {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

async function hkdf(salt, ikm, info, length) {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, length * 8);
  return new Uint8Array(bits);
}

/** RFC 8291 aes128gcm encryption for one push subscription. */
export async function encryptPushPayload(subscription, payloadBytes) {
  const uaPublic = b64uDecode(subscription.p256dh);
  const authSecret = b64uDecode(subscription.auth);
  const eph = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey("raw", eph.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, eph.privateKey, 256));
  const keyInfo = concatBytes(encoder.encode("WebPush: info\0"), uaPublic, asPublic);
  const ikm = await hkdf(authSecret, shared, keyInfo, 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, encoder.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, encoder.encode("Content-Encoding: nonce\0"), 12);
  const aesKey = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const record = concatBytes(payloadBytes, new Uint8Array([2]));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, tagLength: 128 }, aesKey, record));
  const header = new Uint8Array(21);
  header.set(salt, 0);
  header[18] = 16; // record size 4096 (big-endian at bytes 16..19)
  header[20] = 65; // public key length
  return concatBytes(header, asPublic, cipher);
}

async function readVapid(db) {
  let row = await db.query("SELECT value FROM app_meta WHERE key = 'vapid_private'").get();
  if (!row) {
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
    await db.query("INSERT OR IGNORE INTO app_meta (key, value) VALUES ('vapid_private', ?)").run(JSON.stringify(jwk));
    row = await db.query("SELECT value FROM app_meta WHERE key = 'vapid_private'").get();
  }
  const jwk = JSON.parse(row.value);
  const privateKey = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const x = b64uDecode(jwk.x);
  const y = b64uDecode(jwk.y);
  const pub = new Uint8Array(65);
  pub[0] = 4;
  pub.set(x, 1);
  pub.set(y, 33);
  return { privateKey, publicKey: b64uEncode(pub) };
}

/** Public key the browser needs for pushManager.subscribe. */
export async function getVapidPublicKey(db) {
  return (await readVapid(db)).publicKey;
}

async function vapidAuthorization(endpoint, vapid) {
  const header = b64uEncode(encoder.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64uEncode(encoder.encode(JSON.stringify({
    aud: new URL(endpoint).origin,
    exp: Math.floor(Date.now() / 1000) + 12 * 3600,
    sub: settings().PUSH_CONTACT || "mailto:support@daftarkar.app",
  })));
  const unsigned = `${header}.${claims}`;
  const signature = new Uint8Array(
    await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, vapid.privateKey, encoder.encode(unsigned)),
  );
  return `vapid t=${unsigned}.${b64uEncode(signature)}, k=${vapid.publicKey}`;
}

/** Send one notification to every device that the user turned on. */
export async function sendPushToUser(db, userId, { title, body = "", tag, kind = "general" }) {
  const subs = await db.query("SELECT * FROM push_subscriptions WHERE user_id = ?").all(userId);
  if (!subs.length) return { sent: 0, failed: 0 };
  const vapid = await readVapid(db);
  const payload = encoder.encode(JSON.stringify({
    title,
    body,
    kind,
    tag: tag || kind,
    url: "/?open=notifications",
  }));
  let sent = 0;
  let failed = 0;
  await Promise.all(subs.map(async (sub) => {
    try {
      const encrypted = await encryptPushPayload(sub, payload);
      const authorization = await vapidAuthorization(sub.endpoint, vapid);
      const res = await fetch(sub.endpoint, {
        method: "POST",
        headers: {
          TTL: String(24 * 3600),
          Urgency: "high",
          "Content-Encoding": "aes128gcm",
          "Content-Type": "application/octet-stream",
          Authorization: authorization,
        },
        body: encrypted,
      });
      if (res.status === 404 || res.status === 410) {
        await db.query("DELETE FROM push_subscriptions WHERE id = ?").run(sub.id);
        failed += 1;
      } else if (res.ok) {
        sent += 1;
      } else {
        console.error("push rejected", res.status);
        failed += 1;
      }
    } catch (error) {
      console.error("push send failed", error?.message || error);
      failed += 1;
    }
  }));
  return { sent, failed };
}
