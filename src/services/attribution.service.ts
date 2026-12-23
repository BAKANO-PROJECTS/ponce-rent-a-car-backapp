import type { Attribution } from "../models/shared.schema";

/** Guardar solo las categorías consentidas. Nunca guardar tokens de enlaces privados. */
export function sanitizeAttribution(input: unknown): Partial<Attribution> {
  const raw = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const analytics = raw.analyticsConsent === "granted";
  const marketing = raw.marketingConsent === "granted";
  const out: Partial<Attribution> = {
    analyticsConsent: analytics ? "granted" : "denied",
    marketingConsent: marketing ? "granted" : "denied",
  };
  if (!analytics && !marketing) return out;
  const read = (key: string) => (typeof raw[key] === "string" ? raw[key].trim().slice(0, 500) : "");
  for (const key of ["utmSource", "utmMedium", "utmCampaign", "utmContent", "utmTerm"] as const) {
    const value = read(key);
    if (/^[a-z0-9_.~ -]{1,150}$/i.test(value) && !/\d{9}/.test(value)) out[key] = value;
  }
  const page = read("landingPage").split(/[?#]/)[0];
  if (/^\/(?!\/|(?:admin|reserva|pago|contrato)(?:\/|$))[a-z0-9/_-]*$/i.test(page))
    out.landingPage = page;
  try {
    const referrer = new URL(read("referrer"));
    if (["http:", "https:"].includes(referrer.protocol)) out.referrer = referrer.origin;
  } catch {
    /* Acceso directo o referencia inválida. */
  }
  if (analytics) {
    if (/^[a-zA-Z0-9_-]{8,100}$/.test(read("visitId"))) out.visitId = read("visitId");
    if (/^\d{1,20}\.\d{1,20}$/.test(read("gaClientId"))) out.gaClientId = read("gaClientId");
    if (/^[1-9]\d{0,14}$/.test(read("gaSessionId"))) out.gaSessionId = read("gaSessionId");
  }
  if (marketing) {
    for (const key of ["gclid", "gbraid", "wbraid", "fbclid"] as const) {
      if (/^[a-zA-Z0-9._~-]+$/.test(read(key))) out[key] = read(key);
    }
    for (const key of ["fbp", "fbc"] as const) {
      if (/^fb\.\d+\.\d{13}\.[a-zA-Z0-9._~-]+$/.test(read(key))) out[key] = read(key);
    }
  }
  return out;
}

/** Para el CRM se conservan las dimensiones comerciales, sin cookies ni identificadores de sesión. */
export function campaignOnly(a?: Partial<Attribution>) {
  if (!a) return {};
  const { utmSource, utmMedium, utmCampaign, utmContent, utmTerm, landingPage, referrer } = a;
  return { utmSource, utmMedium, utmCampaign, utmContent, utmTerm, landingPage, referrer };
}
