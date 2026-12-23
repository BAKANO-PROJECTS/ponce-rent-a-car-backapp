import { createHash } from "node:crypto";
import { CustomError } from "../errors/customError.error";
import { MarketingSpend, MarketingVisit } from "../models/marketing.model";

const DAY = 86400000;
const today = () => new Date(Date.now() - 5 * 3600000).toISOString().slice(0, 10);

function day(value: unknown): string {
  if (typeof value === "string" && /^20\d\d-\d\d-\d\d$/.test(value)) {
    const date = new Date(value);
    if (Number.isFinite(+date) && date.toISOString().startsWith(value)) return value;
  }
  throw new CustomError("Usa una fecha válida en formato AAAA-MM-DD.", 400);
}

export function period(start: unknown, end: unknown) {
  const from = day(start);
  const to = day(end);
  const first = new Date(from + "T00:00:00-05:00");
  const after = new Date(Date.parse(to + "T00:00:00-05:00") + DAY);
  if (+after <= +first || +after - +first > 366 * DAY) {
    throw new CustomError("Elige un período de 1 a 366 días.", 400);
  }
  return { from, to, createdAt: { $gte: first, $lt: after } };
}

const sources = new Map([
  ["fb", "facebook"],
  ["ig", "instagram"],
  ["meta_ads", "meta"],
  ["googleads", "google"],
]);
const validSources = [
  "google",
  "facebook",
  "instagram",
  "meta",
  "whatsapp",
  "bing",
  "tiktok",
  "directo",
  "otro",
];

function slug(value: unknown): string {
  if (typeof value !== "string" || value.length > 80) return "";
  const s = value.trim().toLowerCase().replace(/ +/g, "-");
  // No guardar URLs, correos, teléfonos ni texto libre de los visitantes.
  return /^[a-z0-9][a-z0-9_-]*$/.test(s) && !/\d{9}/.test(s) ? s : "";
}

export function campaignKey(attr: Record<string, unknown>) {
  const raw = slug(attr.utmSource);
  const source =
    sources.get(raw) ||
    raw ||
    (attr.gclid || attr.gbraid || attr.wbraid ? "google" : attr.fbclid ? "meta" : "directo");
  return {
    source: validSources.includes(source) ? source : "otro",
    campaign: slug(attr.utmCampaign) || "sin-campana",
  };
}

// Límite local por instancia, con memoria acotada y sin guardar la IP en la base.
const counts = new Map<string, number>();
let minute = 0;
function limit(ip: string) {
  const current = Math.floor(Date.now() / 60000);
  if (current !== minute) {
    counts.clear();
    minute = current;
  }
  const n = counts.get(ip) || 0;
  if (n >= 60 || (!n && counts.size >= 5000)) {
    throw new CustomError("Demasiados eventos. Inténtalo más tarde.", 429);
  }
  counts.set(ip, n + 1);
}

export async function recordVisit(body: any, ip: string) {
  limit(ip);
  const { attribution, event } = body || {};
  if (attribution?.analyticsConsent !== "granted") return;
  const { visitId } = attribution;
  if (
    !["visit", "availability"].includes(event) ||
    typeof visitId !== "string" ||
    !/^[a-zA-Z0-9_-]{12,100}$/.test(visitId)
  ) {
    throw new CustomError("Evento o identificador de visita inválido.", 400);
  }
  const { visitorId } = attribution;
  const browserKey =
    typeof visitorId === "string" && /^[a-f0-9]{24}$/i.test(visitorId)
      ? createHash("sha256").update(visitorId).digest("hex")
      : undefined;
  const filter = { visitId, day: today() };
  const update = {
    $setOnInsert: { ...campaignKey(attribution), browserKey, medium: slug(attribution.utmMedium) },
    ...(event === "availability" && { $set: { availability: true } }),
  };
  try {
    await MarketingVisit.updateOne(filter, update, { upsert: true });
  } catch (e) {
    if ((e as { code?: number }).code !== 11000) throw e;
    // Dos pestañas pudieron abrirse a la vez.
    if (event === "availability")
      await MarketingVisit.updateOne(filter, { $set: { availability: true } });
  }
}

export async function saveSpend(body: any, actor: string) {
  const { source, campaign, amount, revision = 0 } = body || {};
  const date = day(body?.day);
  if (date > today()) throw new CustomError("La fecha de gasto debe ser hoy o anterior.", 400);
  if (!validSources.includes(source) || !campaign || slug(campaign) !== campaign) {
    throw new CustomError(
      "Revisa el origen y el identificador de campaña. Usa letras minúsculas, números y guiones.",
      400,
    );
  }
  if (
    !Number.isInteger(amount) ||
    amount < 0 ||
    amount > 100000000 ||
    !Number.isSafeInteger(revision) ||
    revision < 0
  ) {
    throw new CustomError("Revisa la inversión en centavos y la versión del registro.", 400);
  }
  // La revisión impide que dos administradores pisen los cambios del otro.
  const filter = { source, campaign, day: date };
  const entry = { amount, actor, at: new Date() };
  const conflict = new CustomError(
    "Ya hay otro registro para ese día. Actualiza el informe antes de corregirlo.",
    409,
  );
  if (!revision) {
    try {
      await MarketingSpend.create({ ...filter, amount, revision: 1, history: [entry] });
    } catch (e) {
      if ((e as { code?: number }).code === 11000) throw conflict;
      throw e;
    }
  } else {
    const { matchedCount } = await MarketingSpend.updateOne(
      { ...filter, revision },
      {
        $set: { amount },
        $inc: { revision: 1 },
        $push: { history: entry },
      },
    );
    if (!matchedCount) throw conflict;
  }
  return { ...filter, amount, revision: revision + 1 };
}
