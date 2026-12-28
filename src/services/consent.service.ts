import { createHash, randomBytes } from "node:crypto";
import { isObjectIdOrHexString } from "mongoose";
import { CustomError } from "../errors/customError.error";
import { Conversion } from "../models/conversion.model";
import { Lead } from "../models/lead.model";
import { Reservation } from "../models/reservation.model";
import type { Attribution, Consent } from "../models/shared.schema";
import { effectiveAttribution } from "./attribution.service";

type Subject = "lead" | "reservation";
type Category = "analytics" | "marketing";
type RecordWithConsent = { consent?: Consent; attribution?: Partial<Attribution> };
type Filter = Record<string, unknown>;

function proofHash(proof: string) {
  return createHash("sha256").update(proof).digest("hex");
}

/** Se entrega una sola vez al crear el lead. El identificador público no acredita la titularidad. */
export function issueLeadProof() {
  const proof = randomBytes(32).toString("hex");
  return { proof, hash: proofHash(proof) };
}

function withdrawals(body: unknown): Category[] {
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw new CustomError("Indica los permisos que deseas retirar", 400);
  const entries = Object.entries(body);
  if (!entries.length || entries.some(([k, v]) => (k !== "analytics" && k !== "marketing") || v !== false))
    throw new CustomError("Solo se admite retirar analítica o marketing", 400);
  return entries.map(([key]) => key as Category);
}

/** El filtro y el incremento se ejecutan juntos. Dos retiros parciales no se pisan. */
async function revoke(subject: Subject, identity: Filter, body: unknown) {
  const categories = withdrawals(body);
  const filter = {
    ...identity,
    "consent.version": { $gte: 1 },
    $or: categories.map((key) => ({ [`consent.${key}`]: true })),
  };
  const update = {
    $set: {
      ...Object.fromEntries(categories.map((key) => [`consent.${key}`, false])),
      "consent.changedAt": new Date(),
    },
    $inc: { "consent.version": 1 },
  };
  const changed = subject === "lead"
    ? await Lead.findOneAndUpdate(filter, update, { new: true }).select("_id").lean<{ _id: unknown }>()
    : await Reservation.findOneAndUpdate(filter, update, { new: true }).select("_id").lean<{ _id: unknown }>();
  const row = changed ?? (subject === "lead" ? await Lead.exists(identity) : await Reservation.exists(identity));
  if (!row) throw new CustomError("Solicitud no encontrada", 404);

  // También se repite si el primer intento guardó la retirada y falló al limpiar la cola.
  if (subject === "reservation") {
    const destinations = categories.flatMap((key) => key === "analytics" ? ["ga4"] : ["ads", "meta"]);
    await Conversion.updateMany(
      { reservation: row._id, destination: { $in: destinations }, state: { $in: ["pending", "processing"] } },
      { $set: { state: "skipped", revokedAt: new Date() } },
    );
  }
}

export async function revokeLeadConsent(id: string, proof: string, body: unknown) {
  if (!isObjectIdOrHexString(id) || !/^[a-f0-9]{64}$/.test(proof))
    throw new CustomError("Solicitud no encontrada", 404);
  await revoke("lead", { _id: id, consentProofHash: proofHash(proof) }, body);
}

export async function revokeReservationConsent(code: string, token: string, body: unknown) {
  if (!code || !token || typeof token !== "string") throw new CustomError("Solicitud no encontrada", 404);
  await revoke("reservation", { code: code.toUpperCase(), accessToken: token }, body);
}

/** La autorización y la retirada compiten sobre el mismo documento. La versión devuelta
 * es la vigente en ese instante, incluso si se retiró la otra categoría. */
export async function authorizeAttribution(subject: Subject, id: unknown, category: Category | "campaign") {
  const permitted = (key: Category) => ({
    [`consent.${key}`]: true,
    [`attribution.${key}Consent`]: "granted",
  });
  const filter = {
    _id: id,
    "consent.version": { $gte: 1 },
    ...(category === "campaign" ? { $or: [permitted("analytics"), permitted("marketing")] } : permitted(category)),
  };
  const update = { $inc: { "consent.authorizations": 1 } };
  const opts = { new: true, timestamps: false };
  const fields = "consent attribution";
  const row = subject === "lead"
    ? await Lead.findOneAndUpdate(filter, update, opts).select(fields).lean<RecordWithConsent>()
    : await Reservation.findOneAndUpdate(filter, update, opts).select(fields).lean<RecordWithConsent>();
  return effectiveAttribution(row ?? undefined);
}
