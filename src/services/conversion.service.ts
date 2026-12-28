import { waitUntil } from "@vercel/functions";
import { isAxiosError } from "axios";
import { env } from "../config/env";
import { Conversion, ConversionKind, Destination, IConversion } from "../models/conversion.model";
import { Reservation } from "../models/reservation.model";
import { Payment } from "../models/payment.model";
import { Customer } from "../models/customer.model";
import type { Attribution } from "../models/shared.schema";
import {
  actionId,
  adsEnabled,
  deliverAds,
  deliverGA,
  type ConversionInput,
} from "./googleConversions.service";
import { deliverMeta, metaEnabled } from "./metaCapi.service";
import { effectiveAttribution } from "./attribution.service";
import { authorizeAttribution } from "./consent.service";

interface RequestInfo {
  ip?: string;
  userAgent?: string;
}

export function destinations(a: Partial<Attribution> | undefined, kind: ConversionKind) {
  const result: Destination[] = [];
  if (
    a?.analyticsConsent === "granted" &&
    a.gaClientId &&
    env.GA4_MEASUREMENT_ID &&
    env.GA4_API_SECRET
  ) {
    result.push("ga4");
  }
  if (a?.marketingConsent === "granted") {
    if (kind !== "refund" && metaEnabled()) result.push("meta");
    if (adsEnabled(kind)) result.push("ads");
  }
  return result;
}

// Impedir que una rotación de cuenta dirija reintentos o ajustes a otro destino.
function targetFor(destination: Destination, kind: ConversionKind) {
  if (destination === "meta") return env.META_PIXEL_ID;
  if (destination === "ga4") return env.GA4_MEASUREMENT_ID;
  return env.GOOGLE_ADS_CUSTOMER_ID + "/" + actionId(kind);
}

async function deliver(job: IConversion, meta?: RequestInfo): Promise<boolean> {
  if (job.target !== targetFor(job.destination, job.kind)) return false;
  let eventAt = job.at;
  const reservation = await Reservation.findById(job.reservation)
    .select("code attribution consent categorySlug customer status confirmedAt")
    .lean<any>();
  const attribution = effectiveAttribution(reservation);
  if (!reservation || !destinations(attribution, job.kind).includes(job.destination))
    return false;
  const payment = job.payment
    ? await Payment.findOne({ _id: job.payment, reservation: job.reservation })
        .select("status clientTransactionId amount provider")
        .lean<any>()
    : null;
  if (job.kind === "confirmed" && !reservation.confirmedAt) return false;
  if (job.kind === "purchase" && payment?.status !== "approved") return false;
  if (job.kind === "refund") {
    if (!["refunded", "voided"].includes(payment?.status)) return false;
    const original = await Conversion.findById(
      `${job.destination}:purchase:${job.payment}`,
    ).lean<IConversion>();
    if (
      !original ||
      original.target !== job.target ||
      ["failed", "skipped"].includes(original.state)
    )
      return false;
    if (original.state !== "sent") throw new Error("Compra pendiente");
    if (job.destination === "ads") eventAt = original.at;
  }

  const customer =
    job.destination === "ga4"
      ? null
      : await Customer.findById(reservation.customer).select("email phone").lean<any>();
  const input: ConversionInput = {
    kind: job.kind,
    id: payment?.clientTransactionId || reservation.code,
    cents: payment?.amount,
    at: eventAt,
    category: reservation.categorySlug,
    attribution,
    email: customer?.email,
    phone: customer?.phone,
    online: payment?.provider === "payphone",
  };

  const category = job.destination === "ga4" ? "analytics" : "marketing";
  const authorize = () => authorizeAttribution("reservation", job.reservation, category);
  if (job.destination === "ga4") return deliverGA(input, authorize);
  if (job.destination === "ads") return deliverAds(input, false, authorize);
  // Nunca atribuir al visitante la IP o el navegador del asesor.
  return deliverMeta(
    {
      ...input,
      ...meta,
      source: input.online && meta?.userAgent ? "website" : "other",
      event: job.kind === "purchase" ? "Purchase" : "Schedule",
      eventId: `${job.kind}-${input.id}`,
      value: payment?.amount,
    },
    authorize,
  );
}

const eligible = () => ({
  state: { $in: ["pending", "processing"] },
  nextAttempt: { $lte: new Date() },
});

async function processConversion(id: string, meta?: RequestInfo) {
  // El bloqueo vence si Vercel interrumpe la función durante una llamada externa.
  const job = await Conversion.findOneAndUpdate(
    { _id: id, ...eligible() },
    {
      $inc: { attempts: 1 },
      $set: { state: "processing", nextAttempt: new Date(Date.now() + 90_000) },
    },
    { new: true },
  ).lean<IConversion>();
  if (!job) return;
  const claim = { _id: id, attempts: job.attempts, state: "processing" };
  let sent = false;
  try {
    const maxAge = job.destination === "ga4" ? 72 : 7 * 24;
    if (Date.now() - job.at.getTime() > maxAge * 3600000) {
      await Conversion.updateOne(claim, { $set: { state: "failed" } });
      return;
    }
    sent = await deliver(job, meta);
  } catch (error) {
    const httpStatus = isAxiosError(error) ? error.response?.status : undefined;
    console.warn(
      "[conversiones] Falló el envío",
      job.destination,
      job.kind,
      httpStatus ?? "sin respuesta",
    );
    const nextAttempt = new Date(Date.now() + 60000 * 2 ** job.attempts);
    await Conversion.updateOne(claim, {
      $set: { state: job.attempts >= 5 ? "failed" : "pending", nextAttempt, httpStatus },
    });
    return;
  }
  await Conversion.updateOne(claim, { $set: { state: sent ? "sent" : "skipped" } });
}

/** La reserva nunca espera la red publicitaria. Persistir antes de despachar. */
export async function queueConversions(
  kind: ConversionKind,
  reservationId: unknown,
  paymentId?: unknown,
  meta?: RequestInfo,
) {
  try {
    if (!env.GA4_API_SECRET && !env.META_CAPI_TOKEN && !env.GOOGLE_REFRESH_TOKEN) return;
    const reservation = await Reservation.findById(reservationId)
      .select("attribution consent confirmedAt")
      .lean<any>();
    const targets = destinations(effectiveAttribution(reservation), kind);
    if (!targets.length) return;
    const at = kind === "confirmed" ? reservation.confirmedAt : new Date();
    const ids = await Promise.all(
      targets.map(async (destination) => {
        const _id = `${destination}:${kind}:${String(paymentId ?? reservationId)}`;
        const target = targetFor(destination, kind);
        await Conversion.updateOne(
          { _id },
          {
            $setOnInsert: {
              reservation: reservationId,
              payment: paymentId,
              at,
              destination,
              target,
              kind,
            },
          },
          { upsert: true },
        );
        return _id;
      }),
    );
    const work = Promise.all(ids.map((id) => processConversion(id, meta))).catch(() => {
      console.warn("[conversiones] Procesamiento pendiente");
    });
    waitUntil(work);
    if (!env.IS_VERCEL) await work;
  } catch {
    console.error("[conversiones] No se pudo programar el envío", kind);
  }
}

/** Reutiliza el cron autenticado y limita la concurrencia y duración de cada lote. */
export async function retryConversions() {
  const pending = await Conversion.find(eligible())
    .select("_id")
    .sort({ nextAttempt: 1 })
    .limit(12)
    .lean<IConversion[]>();
  for (let index = 0; index < pending.length; index += 4) {
    await Promise.all(pending.slice(index, index + 4).map((job) => processConversion(job._id)));
  }
  return pending.length;
}
