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
