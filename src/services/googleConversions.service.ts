import { createHash } from "node:crypto";
import axios from "axios";
import { env } from "../config/env";
import type { Attribution } from "../models/shared.schema";
import type { ConversionKind } from "../models/conversion.model";
import { toE164 } from "../utils/phone";

export interface ConversionInput {
  kind: ConversionKind;
  at: Date;
  id: string;
  cents?: number;
  category: string;
  attribution: Partial<Attribution>;
  email?: string;
  phone?: string;
  online: boolean;
}

const config = { timeout: 4500, maxRedirects: 0 };

export function gaPayload(input: ConversionInput) {
  const a = input.attribution;
  if (a.analyticsConsent !== "granted" || !a.gaClientId) return;
  const consent = a.marketingConsent === "granted" ? "GRANTED" : "DENIED";
  const session = Number(a.gaSessionId);
  const elapsed = input.at.getTime() / 1000 - session;
  const value = (input.cents ?? 0) / 100;
  return {
    client_id: a.gaClientId,
    timestamp_micros: input.at.getTime() * 1000,
    consent: { ad_user_data: consent, ad_personalization: consent },
    events: [
      {
        name: input.kind === "confirmed" ? "reservation_confirmed" : input.kind,
        params: {
          event_id: `${input.kind}-${input.id}`,
          session_id: session > 0 && elapsed >= 0 && elapsed < 86400 ? session : undefined,
          engagement_time_msec: 1,
          ...(input.kind === "confirmed"
            ? {}
            : {
                transaction_id: input.id,
                currency: "USD",
                value,
                items: [{ item_id: input.category || "rental", price: value, quantity: 1 }],
              }),
        },
      },
    ],
  };
}

export async function deliverGA(
  input: ConversionInput,
  authorize: () => Promise<Partial<Attribution>>,
): Promise<boolean> {
  if (!env.GA4_MEASUREMENT_ID || !env.GA4_API_SECRET) return false;
  const payload = gaPayload({ ...input, attribution: await authorize() });
  if (!payload) return false;
  // La respuesta 2xx acredita transporte. Comprobar procesamiento en DebugView.
  await axios.post("https://www.google-analytics.com/mp/collect", payload, {
    ...config,
    params: { measurement_id: env.GA4_MEASUREMENT_ID, api_secret: env.GA4_API_SECRET },
  });
  return true;
}

export function actionId(kind: ConversionKind) {
  if (kind === "confirmed") return env.GOOGLE_ADS_CONFIRMED_ACTION_ID;
  return env.GOOGLE_ADS_PAYMENT_ACTION_ID;
}

export function adsEnabled(kind: ConversionKind) {
  return Boolean(
    env.GOOGLE_CLIENT_ID &&
    env.GOOGLE_CLIENT_SECRET &&
    env.GOOGLE_REFRESH_TOKEN &&
    env.GOOGLE_ADS_PAYMENT_ACTION_ID !== env.GOOGLE_ADS_CONFIRMED_ACTION_ID &&
    (!env.GOOGLE_ADS_LOGIN_CUSTOMER_ID || /^\d{10}$/.test(env.GOOGLE_ADS_LOGIN_CUSTOMER_ID)) &&
    /^\d{10}$/.test(env.GOOGLE_ADS_CUSTOMER_ID) &&
    /^\d+$/.test(actionId(kind)),
  );
}

function hash(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

/** Data Manager API, destino UPLOAD_CLICKS. La acción de reserva no declara ingresos. */
export function adsPayload(input: ConversionInput) {
  const a = input.attribution;
  if (a.marketingConsent !== "granted") return;
  const phone = toE164(input.phone);
  let email = input.email?.trim().toLowerCase();
  if (email && /@(gmail|googlemail)\.com$/.test(email)) {
    const [local, domain] = email.split("@");
    email = local.split("+")[0].replace(/\./g, "") + "@" + domain;
  }
  const userIdentifiers = [
    ...(email ? [{ emailAddress: hash(email) }] : []),
    ...(phone ? [{ phoneNumber: hash(phone) }] : []),
  ];
  const adIdentifiers = a.gclid
    ? { gclid: a.gclid }
    : a.wbraid
      ? { wbraid: a.wbraid }
      : a.gbraid
        ? { gbraid: a.gbraid }
        : undefined;
  if (!adIdentifiers && !userIdentifiers.length) return;
  const operatingAccount = { accountType: "GOOGLE_ADS", accountId: env.GOOGLE_ADS_CUSTOMER_ID };
  return {
    destinations: [
      {
        operatingAccount,
        loginAccount: {
          ...operatingAccount,
          accountId: env.GOOGLE_ADS_LOGIN_CUSTOMER_ID || operatingAccount.accountId,
        },
        productDestinationId: actionId(input.kind),
      },
    ],
    consent: { adUserData: "CONSENT_GRANTED", adPersonalization: "CONSENT_GRANTED" },
    encoding: "HEX",
    events: [
      {
        eventTimestamp: input.at.toISOString(),
        eventSource: input.online ? "WEB" : "OTHER",
        transactionId: input.id,
        adIdentifiers,
        userData: userIdentifiers.length ? { userIdentifiers } : undefined,
        // Mismo transactionId + acción original: corrige el valor, no el conteo.
        conversionValue: input.kind === "refund" ? 0 : (input.cents ?? 0) / 100,
        currency: "USD",
      },
    ],
  };
}

export async function deliverAds(
  input: ConversionInput,
  validateOnly: boolean,
  authorize: () => Promise<Partial<Attribution>>,
): Promise<boolean> {
  if (!adsEnabled(input.kind) || !adsPayload(input)) return false;
  const { data } = await axios.post(
    "https://oauth2.googleapis.com/token",
    new URLSearchParams({
      grant_type: "refresh_token",
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      refresh_token: env.GOOGLE_REFRESH_TOKEN,
    }),
    config,
  );
  if (!data?.access_token) throw new Error("Falta autorización de Data Manager");
  // La autorización de Ads puede tardar. Revisar el permiso después de esa espera.
  const payload = adsPayload({ ...input, attribution: await authorize() });
  if (!payload) return false;
  const response = await axios.post(
    "https://datamanager.googleapis.com/v1/events:ingest",
    { ...payload, validateOnly },
    {
      ...config,
      headers: { Authorization: `Bearer ${data.access_token}` },
    },
  );
  if (!validateOnly && !response.data?.requestId)
    throw new Error("Data Manager no aceptó el envío");
  if (response.data?.fieldWarnings?.length)
    console.warn("[conversiones] Data Manager devolvió advertencias");
  return true;
}
