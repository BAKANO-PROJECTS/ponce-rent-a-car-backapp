const test = require("node:test");
const assert = require("node:assert/strict");
const { sanitizeAttribution } = require("../dist/services/attribution.service");

test("Atribución excluye rutas privadas y descarta parámetros y fragmentos", () => {
  const page = (landingPage) =>
    sanitizeAttribution({ analyticsConsent: "granted", landingPage }).landingPage;
  for (const path of [
    "/pay-response",
    "/PAY-RESPONSE/",
    "/pago/respuesta",
    "/reserva/",
    "/admin",
    "/contrato",
    "/en/?t=1",
  ]) {
    assert.equal(page(path), undefined, path);
  }
  assert.equal(page("/reservar?utm_source=google#top"), "/reservar");
  assert.equal(page("/en/guayaquil-airport-car-rental"), "/en/guayaquil-airport-car-rental");
});

test("El parámetro privado t se detecta en toda la consulta sin ampliar el límite", () => {
  const clean = (landingPage) =>
    sanitizeAttribution({ marketingConsent: "granted", landingPage, utmSource: "google" });
  for (const path of [
    "/en/?x=?&t=1",
    "/en/?x=" + "a".repeat(500) + "&t=1",
    "/?%74=1",
    "/?a=1&t&t=2#fragment",
    "/?t=",
    "/pay-response/result",
    "/" + "a".repeat(500),
  ]) {
    const result = clean(path);
    assert.equal(result.landingPage, undefined, path);
    assert.equal(result.utmSource, "google");
  }
  assert.equal(clean("/en/?next=a?b#t=1").landingPage, "/en/");
  assert.equal(clean("/reservar?utm_content=t").landingPage, "/reservar");
  assert.equal(clean("/" + "a".repeat(499)).landingPage.length, 500);
  assert.equal(sanitizeAttribution({ landingPage: "/en/" }).landingPage, undefined);
});

test("El límite de privacidad cubre rutas sensibles, alias, segmentos anidados y parámetros", () => {
  const { campaignOnly } = require("../dist/services/attribution.service");
  const { AttributionSchema } = require("../dist/models/shared.schema");
  const field = AttributionSchema.path("landingPage");
  for (const landingPage of [
    "/admin/login", "/ADMIN/flota/unidades/id", "/reserva/codigo", "/pago/respuesta",
    "/pay-response", "/contrato/firma", "/en/admin/audit", "/en/reserva/codigo",
    "/en/payment/response", "/es/pago/respuesta", "/es-EC/admin/login", "/en/contract",
    "/foo/pay-response", "/api/public/reservations/id/contract", "/en/reservations/id",
    "/%61dmin/login", "//example.invalid", "/en/../admin", "/en/?T", "/?token=x",
    "/?access_token=x", "/?a=b?c&%74=x#public", "/?id=1&clientTransactionId=x",
    "https://example.invalid/reserva/codigo?t=x", "/admin#fragment",
    "/en/reserva/PON-123/contrato", "/es/privado/contrato/firma",
    "/admin/contratos", "/admin/reservas/123", "/en/pay-response?clientTxId=123",
    "/en/?accessToken=x", "/?reservation_token=x", "/?%20t%20=x", "/?auth-token=x",
    "/en/?a=" + "x".repeat(495) + "&t=secret", "/" + "a".repeat(500),
  ]) {
    const a = { analyticsConsent: "granted", landingPage };
    assert.equal(sanitizeAttribution(a).landingPage, undefined, landingPage);
    assert.equal(campaignOnly(a).landingPage, undefined, landingPage);
    assert.equal(field.applySetters(landingPage, null), "", landingPage);
  }
  for (const page of ["/", "/en", "/reservar", "/en/vehicles", "/vehiculos/a/b",
    "/guias-de-viaje/guayaquil", "/en/guayaquil-airport-car-rental", "/ayudame-a-elegir"]) {
    const landingPage = page + "?utm_source=google#t=omitir";
    assert.equal(field.applySetters(landingPage, null), page);
    assert.equal(campaignOnly({ landingPage }).landingPage, page);
    assert.equal(sanitizeAttribution({ marketingConsent: "granted", landingPage }).landingPage, page);
  }
});

test("El CRM sanea atribuciones antiguas anidadas al serializar, sin modificar los registros", async (t) => {
  const env = { WEBHOOK_URL: "https://crm.example.invalid" };
  require.cache[require.resolve("../dist/config/env")] = { exports: { env } };
  require.cache[require.resolve("@vercel/functions")] = { exports: { waitUntil: () => {} } };
  const { Setting } = require("../dist/models/setting.model");
  const { Lead } = require("../dist/models/lead.model");
  const { emitWebhook } = require("../dist/services/webhook.service");
  t.mock.method(Setting, "findOne", () => ({ lean: async () => null }));
  const send = t.mock.method(require("axios"), "post", async () => {});
  const legacy = {
    utmSource: "meta_ads", utmCampaign: "gye", visitId: "private-session",
    landingPage: "https://ad.example.invalid/reserva/PON-123?t=secret",
    referrer: "https://user:secret@ref.example.invalid/admin?token=secret",
  };
  t.mock.method(Lead, "findOneAndUpdate", () => ({
    select: () => ({ lean: async () => ({
      consent: { version: 1, analytics: true, marketing: false },
      attribution: { ...legacy, analyticsConsent: "granted" },
    }) }),
  }));
  const data = {
    _id: "000000000000000000000001",
    attribution: legacy,
    leads: [
      { attribution: { landingPage: "/en/contrato/123?t=secret" } },
      { attribution: { landingPage: "/reservar?utm_source=google#top" } },
      { attribution: { landingPage: "/en?x=" + "a".repeat(500), referrer: "javascript:alert(1)" } },
    ],
  };
  const original = structuredClone(data);
  await emitWebhook("lead.updated", data);
  assert.equal(send.mock.callCount(), 1);
  const body = send.mock.calls[0].arguments[1];
  assert.doesNotMatch(body, /secret|private-session|PON-123|ad\.example|javascript:/);
  assert.deepEqual(JSON.parse(body).data, {
    _id: data._id,
    attribution: { utmSource: "meta_ads", utmCampaign: "gye", referrer: "https://ref.example.invalid" },
    leads: [{}, {}, {}],
  });
  assert.deepEqual(data, original);
});

test("Solo se conserva el origen de las referencias válidas de hasta 500 caracteres", () => {
  const { campaignOnly } = require("../dist/services/attribution.service");
  const { AttributionSchema } = require("../dist/models/shared.schema");
  const origin = "https://example.invalid";
  const long = origin + "/" + "x".repeat(500 - origin.length);
  for (const [referrer, expected] of [
    [origin + "/reserva/id?t=secret", origin], [long.slice(0, 500), origin],
    [long, undefined], ["file:///admin", undefined], ["//example.invalid", undefined],
  ]) {
    assert.equal(sanitizeAttribution({ analyticsConsent: "granted", referrer }).referrer, expected);
    assert.equal(campaignOnly({ referrer }).referrer, expected);
    assert.equal(AttributionSchema.path("referrer").applySetters(referrer, null), expected ?? "");
  }
});
