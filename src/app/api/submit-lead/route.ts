import { NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { calculatorInputSchema } from "@/lib/validation";
import { processLead } from "@/lib/engine";
import { buildCrmPayload, sendToCrm } from "@/lib/crm";
import type { CalculatorInput } from "@/types/calculator";
import {
  isValidVerificationToken,
  isVerificationEnabled,
  normalizePhone,
} from "@/lib/phoneVerification";

export const runtime = "nodejs";

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { success: false, error: "Corps de requête invalide." },
      { status: 400 }
    );
  }

  const parsed = calculatorInputSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        success: false,
        error: "Il manque quelques informations avant de pouvoir générer ton résultat.",
        issues: parsed.error.flatten().fieldErrors,
      },
      { status: 422 }
    );
  }

  const input = parsed.data;

  // Numéro normalisé (+1XXXXXXXXXX) — refuse les faux numéros évidents.
  const phoneE164 = normalizePhone(input.phone);
  if (!phoneE164) {
    return NextResponse.json(
      { success: false, error: "Ce numéro ne semble pas valide. Entre un numéro à 10 chiffres." },
      { status: 422 }
    );
  }
  input.phone = phoneE164;

  // Vérification SMS obligatoire dès que Twilio est configuré.
  const verificationRequired = isVerificationEnabled();
  const verificationToken = (body as { verificationToken?: unknown }).verificationToken;
  if (verificationRequired && !isValidVerificationToken(verificationToken, phoneE164)) {
    return NextResponse.json(
      { success: false, error: "Confirme ton numéro avec le code reçu par texto.", needsVerification: true },
      { status: 403 }
    );
  }

  const leadId = randomUUID();

  try {
    const { result } = await processLead(input);

    // Tous les leads vont au CRM, même sous 300 $/mois d'économie (tag
    // « Économie - Avantage trop faible ») : la personne a des dettes et a pris
    // le temps de remplir le formulaire — Yannick décide du suivi.
    const crmPayload = buildCrmPayload(input as CalculatorInput, result);
    if (verificationRequired) crmPayload.tags.push("Téléphone vérifié");
    const crm = await sendToCrm(crmPayload);
    if (!crm.ok) {
      console.error(crm.error);
    } else {
      console.log(`[CRM] Lead envoyé à GHL — économie estimée ${result.estimatedMonthlySavings} $/mois.`);
    }

    // TODO: persister dans Supabase (table `leads`) une fois branché.

    return NextResponse.json({
      success: true,
      leadId,
      resultUrl: `/results/${leadId}`,
      result,
    });
  } catch (e) {
    console.error("LEAD_PROCESSING_FAILED", e);
    return NextResponse.json(
      { success: false, error: "Une erreur est survenue. Réessaie dans un instant." },
      { status: 500 }
    );
  }
}
