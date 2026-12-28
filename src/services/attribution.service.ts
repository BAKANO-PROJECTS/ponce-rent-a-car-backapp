import { publicLandingPage, referrerOrigin } from "../utils/landingPage";
import type { Attribution, Consent } from "../models/shared.schema";

export function initialConsent(attribution: Partial<Attribution>): Consent {
  return {
    version: 1,
    analytics: attribution.analyticsConsent === "granted",
    marketing: attribution.marketingConsent === "granted",
    changedAt: new Date(),
    authorizations: 0,
  };
}

/** La señal original limita el permiso vigente. Una revocación nunca concede otra categoría. */
export function effectiveAttribution(record?: { attribution?: Partial<Attribution>; consent?: Consent }) {
  const { consent, attribution } = record ?? {};
  if (!consent || !Number.isSafeInteger(consent.version) || consent.version < 1 || !attribution)
    return sanitizeAttribution(undefined);
  return sanitizeAttribution({
    ...attribution,
    analyticsConsent: consent.analytics === true ? attribution.analyticsConsent : "denied",
    marketingConsent: consent.marketing === true ? attribution.marketingConsent : "denied",
  });
}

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
  const page = publicLandingPage(raw.landingPage);
  if (page) out.landingPage = page;
  const referrer = referrerOrigin(raw.referrer);
  if (referrer) out.referrer = referrer;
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
  return {
    utmSource, utmMedium, utmCampaign, utmContent, utmTerm,
    landingPage: publicLandingPage(landingPage),
    referrer: referrerOrigin(referrer),
  };
}
