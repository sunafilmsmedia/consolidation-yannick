import { createHmac, timingSafeEqual } from "crypto";

/**
 * Vérification du téléphone par SMS (Twilio Verify).
 *
 * Flux : /api/verify-phone/send envoie un code à 6 chiffres →
 * /api/verify-phone/check valide le code et renvoie un jeton signé →
 * /api/submit-lead refuse le lead si le jeton ne correspond pas au numéro.
 *
 * Sans les variables TWILIO_* la vérification est désactivée (le formulaire
 * fonctionne comme avant) — elle s'active dès que les clés sont dans Vercel.
 */

const ACCOUNT_SID = process.env.TWILIO_ACCOUNT_SID;
const AUTH_TOKEN = process.env.TWILIO_AUTH_TOKEN;
const SERVICE_SID = process.env.TWILIO_VERIFY_SERVICE_SID;
const TOKEN_SECRET = process.env.PHONE_VERIFY_SECRET || AUTH_TOKEN || "";

// Le jeton reste valide 30 min après la vérification (le temps de soumettre).
const TOKEN_TTL_MS = 30 * 60 * 1000;

export function isVerificationEnabled(): boolean {
  return !!(ACCOUNT_SID && AUTH_TOKEN && SERVICE_SID);
}

/* ------------------------------ Numéro ------------------------------ */

/**
 * Normalise un numéro canadien/américain en E.164 (+1XXXXXXXXXX).
 * Retourne null si le numéro est invalide ou manifestement bidon.
 */
export function normalizePhone(raw: string): string | null {
  let digits = raw.replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("1")) digits = digits.slice(1);
  if (digits.length !== 10) return null;

  const area = digits.slice(0, 3);
  const exchange = digits.slice(3, 6);
  const line = digits.slice(6);

  // Plan de numérotation nord-américain : indicatif et central commencent par 2-9.
  if (!/^[2-9]/.test(area) || !/^[2-9]/.test(exchange)) return null;
  // N11 (411, 911…) ne sont pas des indicatifs.
  if (area[1] === "1" && area[2] === "1") return null;
  // Faux numéros classiques : 555-01XX, tous les chiffres identiques, 1234567890.
  if (exchange === "555" && line.startsWith("01")) return null;
  if (/^(\d)\1{9}$/.test(digits)) return null;
  if (digits === "1234567890" || digits === "0123456789") return null;

  return `+1${digits}`;
}

export function maskPhone(e164: string): string {
  const d = e164.replace(/\D/g, "").slice(-10);
  return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-••${d.slice(8)}`;
}

/* ------------------------------ Twilio ------------------------------ */

type TwilioResult = { ok: true; status?: string } | { ok: false; error: string; status: number };

async function twilioPost(path: string, params: Record<string, string>): Promise<TwilioResult> {
  const res = await fetch(`https://verify.twilio.com/v2/Services/${SERVICE_SID}/${path}`, {
    method: "POST",
    headers: {
      Authorization: "Basic " + Buffer.from(`${ACCOUNT_SID}:${AUTH_TOKEN}`).toString("base64"),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams(params).toString(),
    cache: "no-store",
  });
  const data = (await res.json().catch(() => ({}))) as { status?: string; code?: number; message?: string };

  if (res.ok) return { ok: true, status: data.status };

  console.error("[verify] Twilio", res.status, data.code, data.message);
  return { ok: false, status: res.status, error: twilioErrorMessage(data.code) };
}

function twilioErrorMessage(code?: number): string {
  switch (code) {
    case 60200:
    case 21211:
    case 21614:
      return "Ce numéro ne peut pas recevoir de texto. Vérifie-le ou utilise un cellulaire.";
    case 60203:
      return "Trop de codes envoyés à ce numéro. Réessaie dans 10 minutes.";
    case 60202:
      return "Trop d'essais. Demande un nouveau code.";
    case 20404:
      return "Ce code a expiré. Demande un nouveau code.";
    case 60410:
    case 60605:
      return "Ce numéro ne peut pas être vérifié pour le moment.";
    default:
      return "Impossible d'envoyer le code pour l'instant. Réessaie dans un instant.";
  }
}

export async function sendVerificationCode(phoneE164: string, channel: "sms" | "call" = "sms") {
  return twilioPost("Verifications", { To: phoneE164, Channel: channel, Locale: "fr" });
}

export async function checkVerificationCode(phoneE164: string, code: string): Promise<boolean | TwilioResult> {
  const res = await twilioPost("VerificationCheck", { To: phoneE164, Code: code });
  if (!res.ok) return res;
  return res.status === "approved";
}

/* ------------------------------ Jeton signé ------------------------------ */

function sign(payload: string): string {
  return createHmac("sha256", TOKEN_SECRET).update(payload).digest("base64url");
}

/** Jeton prouvant que `phoneE164` a été vérifié (sans base de données). */
export function createVerificationToken(phoneE164: string): string {
  const exp = Date.now() + TOKEN_TTL_MS;
  const payload = `${phoneE164}.${exp}`;
  return `${Buffer.from(payload).toString("base64url")}.${sign(payload)}`;
}

export function isValidVerificationToken(token: unknown, phoneE164: string): boolean {
  if (typeof token !== "string" || !TOKEN_SECRET) return false;
  const [encoded, signature] = token.split(".");
  if (!encoded || !signature) return false;

  const payload = Buffer.from(encoded, "base64url").toString();
  const expected = sign(payload);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return false;

  const lastDot = payload.lastIndexOf(".");
  const phone = payload.slice(0, lastDot);
  const exp = Number(payload.slice(lastDot + 1));
  return phone === phoneE164 && Number.isFinite(exp) && exp > Date.now();
}
