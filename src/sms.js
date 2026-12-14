/**
 * Kavenegar SMS sender.
 * Without KAVENEGAR_API_KEY the app runs in sandbox mode: nothing is sent and
 * the code is returned in the API response instead.
 */
let config = null;

/** Cloudflare Workers have no process.env, so the Worker passes its env here. */
export function configureSms(env) {
  config = env || {};
}

function settings() {
  if (config) return config;
  if (typeof process !== "undefined" && process.env) return process.env;
  return {};
}

export function smsConfigured() {
  return Boolean(settings().KAVENEGAR_API_KEY);
}

export async function sendSms({ phone, message }) {
  const env = settings();
  const key = env.KAVENEGAR_API_KEY;
  if (!key) return { ok: false, sandbox: true };
  const template = env.KAVENEGAR_TEMPLATE;
  try {
    const url = template
      ? `https://api.kavenegar.com/v1/${key}/verify/lookup.json?receptor=${encodeURIComponent(phone)}&token=${encodeURIComponent(message.slice(0, 30))}&template=${encodeURIComponent(template)}`
      : `https://api.kavenegar.com/v1/${key}/sms/send.json?receptor=${encodeURIComponent(phone)}&message=${encodeURIComponent(message)}&sender=${encodeURIComponent(env.KAVENEGAR_SENDER || "")}`;
    const res = await fetch(url, { method: "GET" });
    return { ok: res.ok, status: res.status };
  } catch (error) {
    console.error("sms failed", error?.message);
    return { ok: false, error: String(error?.message || error) };
  }
}
