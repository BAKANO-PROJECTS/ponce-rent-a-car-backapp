import { CustomError } from "../errors/customError.error";

// Separar la fecha civil antes de aplicar la zona. Date normaliza el 31 de abril al 1 de mayo.
const ISO_INPUT =
  /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)(Z|[+-]\d{2}:?\d{2})?|(Z))?$/i;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

export function parseDateInput(value: unknown): Date | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value !== "string") return null;
  const match = ISO_INPUT.exec(value.trim());
  if (!match) return null;
  const [, day, time, zone, utcDay] = match;
  const civil = new Date(day + "T00:00:00Z");
  if (Number.isNaN(+civil) || civil.toISOString().slice(0, 10) !== day) return null;

  // Sin zona explícita, usar siempre la hora de Guayaquil.
  const date = new Date(day + "T" + (time ?? "00:00") + (zone ?? utcDay ?? "-05:00"));
  return Number.isNaN(+date) ? null : date;
}

/** Solo la ausencia del parámetro permite omitir el filtro o aplicar un valor por defecto. */
export function optionalDate(value: unknown, field: "from" | "to"): Date | undefined {
  if (value === undefined) return undefined;
  const date = parseDateInput(value);
  if (!date) throw new CustomError(`Fecha inválida en ${field}`, 400);
  return date;
}

/** Los listados incluyen el límite superior. Auditoría usa un límite exclusivo. */
export function adminDateRange(
  from: unknown,
  to: unknown,
  end: "inclusive" | "exclusive" = "inclusive",
) {
  const start = optionalDate(from, "from");
  const stop = optionalDate(to, "to");
  if (!start && !stop) return null;
  const range: Record<string, Date> = {};
  if (start) range.$gte = start;
  if (stop) {
    const exclusive = end === "exclusive";
    const dayOnly = typeof to === "string" && DATE_ONLY.test(to.trim());
    range[exclusive ? "$lt" : "$lte"] = dayOnly
      ? new Date(stop.getTime() + DAY_MS - (exclusive ? 0 : 1))
      : stop;
  }
  return range;
}
