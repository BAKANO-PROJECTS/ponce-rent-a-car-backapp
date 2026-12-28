import { publicLandingPage, referrerOrigin } from "../utils/landingPage";
import { Schema } from "mongoose";

/** Texto bilingüe. El frontend elige el idioma; el admin edita ambos. */
export interface I18nText {
  es: string;
  en: string;
}

export const i18nText = {
  es: { type: String, default: "" },
  en: { type: String, default: "" },
};

export const I18nTextSchema = new Schema<I18nText>(i18nText, { _id: false });

/** De dónde llegó un lead o una reserva: base para saber qué campaña vende. */
export interface Attribution {
  utmSource: string;
  utmMedium: string;
  utmCampaign: string;
  utmContent: string;
  utmTerm: string;
  fbclid: string;
  gclid: string;
  referrer: string;
  landingPage: string;
  analyticsConsent?: string;
  marketingConsent?: string;
  gaClientId?: string;
  gaSessionId?: string;
  fbp?: string;
  fbc?: string;
  gbraid?: string;
  wbraid?: string;
  visitId?: string;
}

/** Estado vigente independiente de la atribución original. Sin estado, no hay autorización. */
export interface Consent {
  version: number;
  analytics: boolean;
  marketing: boolean;
  changedAt: Date;
  authorizations: number;
}

export const ConsentSchema = new Schema<Consent>(
  {
    version: { type: Number, required: true, min: 1 },
    analytics: { type: Boolean, required: true },
    marketing: { type: Boolean, required: true },
    changedAt: { type: Date, required: true },
    authorizations: { type: Number, default: 0 },
  },
  { _id: false },
);

export const AttributionSchema = new Schema<Attribution>(
  {
    utmSource: { type: String, default: "" },
    utmMedium: { type: String, default: "" },
    utmCampaign: { type: String, default: "" },
    utmContent: { type: String, default: "" },
    utmTerm: { type: String, default: "" },
    fbclid: { type: String, default: "" },
    gclid: { type: String, default: "" },
    referrer: { type: String, default: "", set: (v: unknown) => referrerOrigin(v) ?? "" },
    landingPage: { type: String, default: "", set: (v: unknown) => publicLandingPage(v) ?? "" },
    analyticsConsent: { type: String, default: "denied" },
    marketingConsent: { type: String, default: "denied" },
    gaClientId: { type: String, default: "" },
    gaSessionId: { type: String, default: "" },
    fbp: { type: String, default: "" },
    fbc: { type: String, default: "" },
    gbraid: { type: String, default: "" },
    wbraid: { type: String, default: "" },
    visitId: { type: String, default: "" },
  },
  { _id: false },
);

export interface SeoFields {
  title: I18nText;
  description: I18nText;
  ogImage: string;
}

export const SeoSchema = new Schema<SeoFields>(
  {
    title: { type: I18nTextSchema, default: () => ({}) },
    description: { type: I18nTextSchema, default: () => ({}) },
    ogImage: { type: String, default: "" },
  },
  { _id: false },
);
