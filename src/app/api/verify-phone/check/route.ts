import { NextResponse } from "next/server";
import {
  checkVerificationCode,
  createVerificationToken,
  isVerificationEnabled,
  normalizePhone,
} from "@/lib/phoneVerification";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { phone?: unknown; code?: unknown };
  const phone = normalizePhone(typeof body.phone === "string" ? body.phone : "");
  const code = typeof body.code === "string" ? body.code.replace(/\D/g, "") : "";

  if (!phone || code.length < 4 || code.length > 10) {
    return NextResponse.json({ success: false, error: "Code invalide." }, { status: 422 });
  }
  if (!isVerificationEnabled()) {
    return NextResponse.json({ success: false, error: "Vérification non configurée." }, { status: 503 });
  }

  const res = await checkVerificationCode(phone, code);
  if (res === true) {
    return NextResponse.json({ success: true, verificationToken: createVerificationToken(phone) });
  }
  if (res === false) {
    return NextResponse.json(
      { success: false, error: "Ce code n'est pas le bon. Vérifie ton texto et réessaie." },
      { status: 400 }
    );
  }
  return NextResponse.json({ success: false, error: (res as { error: string }).error }, { status: 400 });
}
