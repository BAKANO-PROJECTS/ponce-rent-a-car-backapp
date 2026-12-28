import { campaignOnly } from "./attribution.service";
import { authorizeAttribution } from "./consent.service";
import { isObjectIdOrHexString } from "mongoose";
import crypto from "crypto";
import axios from "axios";
import { env } from "../config/env";
import { Setting } from "../models/setting.model";
import { waitUntil } from "@vercel/functions";

export type WebhookEvent =
  | "lead.created"
  | "lead.updated"
  | "reservation.created"
  | "reservation.confirmed"
  | "payment.approved";

/**
 * Webhook saliente para conectar un CRM externo sin tocar código.
 * Nunca lanza: un CRM caído no puede romper una reserva.
 */
export function emitWebhook(event: WebhookEvent, data: unknown): Promise<void> {
  // Se llama sin await desde los servicios: waitUntil mantiene viva la función
  // en Vercel hasta que el CRM reciba el evento.
  const work = deliver(event, data);
  waitUntil(work);
  return work;
}

async function deliver(event: WebhookEvent, data: unknown): Promise<void> {
  try {
    const setting = await Setting.findOne({ key: "main" }).lean<{ integrations?: { webhookUrl?: string } }>();
    const url = setting?.integrations?.webhookUrl || env.WEBHOOK_URL;
    if (!url) return;

    const body = JSON.stringify({ event, data: await crmData(event, data), at: new Date().toISOString() });
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (env.WEBHOOK_SECRET) {
      headers["X-Ponce-Signature"] = crypto.createHmac("sha256", env.WEBHOOK_SECRET).update(body).digest("hex");
    }
    await axios.post(url, body, { headers, timeout: 5000 });
  } catch (error) {
    console.error(`[webhook] ${event} no se pudo entregar:`, (error as Error).message);
  }
}

/** El CRM operativo no depende del permiso comercial. Solo la atribución del
 * sujeto verificado se añade después de quitar objetos y credenciales heredados. */
async function crmData(event: WebhookEvent, data: unknown) {
  const operational = JSON.parse(JSON.stringify(data, (key, value) =>
    ["attribution", "consent", "consentProof", "consentProofHash", "accessToken"].includes(key)
      ? undefined : value,
  ));
  if (event === "payment.approved") return operational;
  const subject = event.startsWith("lead.") ? "lead" : "reservation";
  const id = subject === "lead" ? operational._id : operational.id;
  if (!isObjectIdOrHexString(id)) return operational;
  try {
    const fresh = await authorizeAttribution(subject, id, "campaign");
    if (fresh.analyticsConsent === "granted" || fresh.marketingConsent === "granted")
      operational.attribution = campaignOnly(fresh);
  } catch {
    // Sin verificación vigente, enviar únicamente la información operativa.
  }
  return operational;
}
