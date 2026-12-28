import { CustomError } from "../errors/customError.error";
import { Lead } from "../models/lead.model";
import { MarketingVisit } from "../models/marketing.model";
import { effectiveAttribution } from "./attribution.service";

const webReference = /\bWEB-([a-f0-9]{24})\b/i;

/** El chat solo lleva una referencia aleatoria. No transferir permisos ni identificadores de anuncios. */
export async function webOrigin(text: string) {
  const visitId = webReference.exec(text)?.[1]?.toLowerCase();
  if (!visitId) return;
  const visit = await MarketingVisit.findOne({
    visitId,
    createdAt: { $gte: new Date(Date.now() - 30 * 86400000) },
  })
    .sort({ day: -1 })
    .lean<any>();
  if (!visit) return;
  return {
    utmSource: visit.source,
    utmCampaign: visit.campaign,
    utmMedium: visit.medium,
    visitId,
    marketingConsent: "denied",
    analyticsConsent: "granted",
  };
}

function phoneDigits(value: string) {
  return String(value || "")
    .replace(/\D/g, "")
    .replace(/^0(\d{9})$/, "593$1");
}

export async function walkInOrigin(input: unknown, phone: string) {
  if (!input) return { lead: null };
  const code = String(input).trim().toUpperCase();
  if (/^WEB-[A-F0-9]{24}$/.test(code)) {
    const attribution = await webOrigin(code);
    if (!attribution) throw new CustomError("La referencia web es inválida o venció", 400);
    return { lead: null, attribution };
  }
  if (!/^R\d{4,12}$/.test(code))
    throw new CustomError("Revisa el código del CRM o la referencia WEB", 400);
  const lead = await Lead.findOne({ code }).lean<any>();
  if (!lead || lead.reservation) throw new CustomError("Solicitud inexistente o ya reservada", 409);
  const phones = [lead.phone, lead.whatsapp].map(phoneDigits).filter(Boolean);
  if (phones.length && !phones.includes(phoneDigits(phone))) {
    throw new CustomError("El teléfono del conductor no coincide con la solicitud", 409);
  }
  const origin = effectiveAttribution(lead);
  const { utmSource, utmMedium, utmCampaign, utmContent, utmTerm } = origin;
  return {
    lead: lead._id,
    attribution: {
      utmSource,
      utmMedium,
      utmCampaign,
      utmContent,
      utmTerm,
      marketingConsent: "denied",
      analyticsConsent: origin.analyticsConsent,
      visitId: origin.visitId,
    },
  };
}
