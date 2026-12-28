// Comparar segmentos completos, incluso dentro de alias localizados. /reservar es pública.
const PRIVATE_SEGMENT = /\/(?:admin|api|guia|reserva|reservas|reservations?|pago|pagos|payments?|pay-response|contrato|contracts?)(?:\/|$)/i;
const PRIVATE_QUERY = /^(?:t|token|(?:access|reservation|auth|refresh|id)[_-]?token|client(?:transaction|tx)id)$/i;

/** Solo una ruta relativa del sitio. Nunca recortar antes de comprobar la consulta completa. */
export function publicLandingPage(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 500) return;
  const raw = value.trim().split("#", 1)[0];
  const separator = raw.indexOf("?");
  const page = separator < 0 ? raw : raw.slice(0, separator);
  if (!/^\/[a-z0-9/_-]*$/i.test(page) || page.includes("//") || PRIVATE_SEGMENT.test(page)) return;
  if (separator >= 0) {
    for (const key of new URLSearchParams(raw.slice(separator + 1)).keys()) {
      if (PRIVATE_QUERY.test(key.trim())) return;
    }
  }
  return page;
}

/** La referencia externa se limita al origen, incluso para registros antiguos. */
export function referrerOrigin(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 500) return;
  try {
    const url = new URL(value);
    if (url.protocol === "http:" || url.protocol === "https:") return url.origin;
  } catch {
    // Acceso directo o referencia inválida.
  }
}
