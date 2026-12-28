import { publicLandingPage } from "../utils/landingPage";
import crypto from "crypto";
import { isIP } from "node:net";
import axios from "axios";
import { env } from "../config/env";
import { waitUntil } from "@vercel/functions";
import type { Attribution } from "../models/shared.schema";
import { toE164 } from "../utils/phone";
import { authorizeAttribution } from "./consent.service";

export type CapiEvent = "Lead" | "InitiateCheckout" | "Purchase" | "Contact" | "Schedule";

interface CapiInput {
  event: CapiEvent;
  eventId: string;
  attribution?: Partial<Attribution>;
  email?: string;
  phone?: string;
  value?: number; // centavos
  at?: Date;
  ip?: string;
  userAgent?: string;
  source?: "website" | "other";
}

function hash(value: string): string[] {
  return [crypto.createHash("sha256").update(value).digest("hex")];
}

export function metaPayload(input: CapiInput) {
  const a = input.attribution;
  if (a?.marketingConsent !== "granted") return;
  const web = (input.source ?? "website") === "website";
  if (web && !input.userAgent) return;
  const email = input.email?.trim().toLowerCase();
  const phone = toE164(input.phone);
  if (!email && !phone && !a.fbc && !a.fbp && !(web && input.ip)) return;
  const landing = publicLandingPage(a.landingPage);
  const path = landing && /^\/(?:en\/)?[a-zA-Z0-9_-]*$/.test(landing) ? landing : "/";
  return {
    data: [
      {
        event_name: input.event,
        event_time: Math.floor((input.at?.getTime() ?? Date.now()) / 1000),
        event_id: input.eventId,
        action_source: web ? "website" : "other",
        event_source_url: web ? new URL(path, env.FRONTEND_URL).href : undefined,
        user_data: {
          em: email ? hash(email) : undefined,
          ph: phone ? hash(phone.slice(1)) : undefined,
          client_ip_address: web && input.ip && isIP(input.ip) ? input.ip : undefined,
          client_user_agent: web ? input.userAgent?.slice(0, 500) : undefined,
          fbc: a.fbc || undefined,
          fbp: a.fbp || undefined,
        },
        custom_data:
          input.value !== undefined ? { currency: "USD", value: input.value / 100 } : undefined,
      },
    ],
    test_event_code: env.META_TEST_EVENT_CODE || undefined,
  };
}

export function metaEnabled() {
  return Boolean(
    env.META_CAPI_TOKEN &&
    /^\d+$/.test(env.META_PIXEL_ID) &&
    /^v\d+\.\d+$/.test(env.META_API_VERSION),
  );
}

/** Para conversiones de negocio los errores vuelven a la cola de reintentos. */
export async function deliverMeta(
  input: CapiInput,
  authorize: () => Promise<Partial<Attribution>>,
): Promise<boolean> {
  if (!metaEnabled()) return false;
  const payload = metaPayload({ ...input, attribution: await authorize() });
  if (!payload) return false;
  const { data } = await axios.post(
    `https://graph.facebook.com/${env.META_API_VERSION}/${env.META_PIXEL_ID}/events`,
    payload,
    { headers: { Authorization: `Bearer ${env.META_CAPI_TOKEN}` }, timeout: 5000, maxRedirects: 0 },
  );
  if (data?.events_received !== 1) throw new Error("Meta no recibió el evento");
  return true;
}

/** Lead y checkout comparten identificador con el Pixel y no bloquean el formulario. */
export function sendCapiEvent(
  subject: "lead" | "reservation",
  id: unknown,
  input: Omit<CapiInput, "attribution">,
): Promise<void> {
  const work = deliverMeta(input, () => authorizeAttribution(subject, id, "marketing"))
    .then(() => {})
    .catch(() => {
      console.error(`[capi] No se pudo entregar ${input.event}`);
    });
  waitUntil(work);
  return work;
}
