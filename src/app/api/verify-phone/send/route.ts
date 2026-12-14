import { NextResponse } from "next/server";
import {
  isVerificationEnabled,
  maskPhone,
  normalizePhone,
  sendVerificationCode,
} from "@/lib/phoneVerification";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { phone?: unknown; channel?: unknown };
  const phone = normalizePhone(typeof body.phone === "string" ? body.phone : "");

  if (!phone) {
    return NextResponse.json(
      { success: false, error: "Ce numéro ne semble pas valide. Entre un numéro à 10 chiffres." },
      { status: 422 }
    );
  }

  // Clés Twilio absentes → vérification désactivée, le client soumet directement.
  if (!isVerificationEnabled()) {
    return NextResponse.json({ success: true, skipped: true });
  }

  const channel = body.channel === "call" ? "call" : "sms";
  const res = await sendVerificationCode(phone, channel);
  if (!res.ok) {
    return NextResponse.json({ success: false, error: res.error }, { status: 400 });
  }

  return NextResponse.json({ success: true, maskedPhone: maskPhone(phone) });
}
