// pnpm build && node --test tests/conversions.test.cjs
// Para incluir los flujos persistentes, definir TEST_MONGOD con la ruta al binario local.
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash, randomUUID } = require("node:crypto");
const { spawn } = require("node:child_process");
const { mkdtempSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { once } = require("node:events");
const net = require("node:net");
const mongoose = require("mongoose");
const axios = require("axios");

// Aislar la configuración antes de importar servicios. Sin lectura de .env ni red externa.
const config = require.resolve("../dist/config/env");
const mock = randomUUID();
require.cache[config] = { exports: { env: {
  FRONTEND_URL: "https://example.org",
  META_API_VERSION: "v24.0", META_PIXEL_ID: "123", META_CAPI_TOKEN: mock,
  GA4_MEASUREMENT_ID: "G-TEST", GA4_API_SECRET: mock,
  GOOGLE_CLIENT_ID: mock, GOOGLE_CLIENT_SECRET: mock, GOOGLE_REFRESH_TOKEN: mock,
  GOOGLE_ADS_CUSTOMER_ID: "1234567890", GOOGLE_ADS_CONFIRMED_ACTION_ID: "41",
  GOOGLE_ADS_PAYMENT_ACTION_ID: "42", PAYPHONE_TOKEN: mock, PAYPHONE_STORE_ID: mock,
} } };
const { sanitizeAttribution, campaignOnly } = require("../dist/services/attribution.service");
const { adsPayload, gaPayload, deliverAds } = require("../dist/services/googleConversions.service");
const { metaPayload } = require("../dist/services/metaCapi.service");
const { queueConversions, retryConversions, destinations } = require("../dist/services/conversion.service");
const { Conversion } = require("../dist/models/conversion.model");
const { Reservation } = require("../dist/models/reservation.model");
const { Payment } = require("../dist/models/payment.model");
const { Customer } = require("../dist/models/customer.model");
const { addManualPayment, refundPayment } = require("../dist/services/payment.service");
const { voidPayment } = require("../dist/services/paymentVoid.service");
const { adminUpdateReservation } = require("../dist/services/reservation.service");
const { confirmPayment } = require("../dist/services/payphone.service");

const fields = {
  utmSource: "google", gaClientId: "123.456", gaSessionId: String(Math.floor(Date.now()/1000)),
  gclid: "sample", fbc: "fb.1.1700000000000.sample", fbp: "fb.1.1700000000000.123",
  landingPage: "/reserva/PON-123?t=private", referrer: "https://example.org/private?secret",
  visitId: "abc123abc123abc123abc123",
};
const attribution = sanitizeAttribution({ ...fields, analyticsConsent: "granted", marketingConsent: "granted" });
const input = {
  kind: "purchase", id: "test-1", userAgent: "test", at: new Date(), attribution, cents: 1250,
  email: "X.Y+abc@gmail.com", phone: "+1 202-555-0123", category: "sedan", online: true,
};
const hash = (s) => createHash("sha256").update(s).digest("hex");

test("Ausencia, categorías independientes y rechazo de consentimiento", () => {
  assert.deepEqual(sanitizeAttribution(fields), { analyticsConsent: "denied", marketingConsent: "denied" });
  assert.deepEqual(destinations(undefined, "purchase"), []);
  const analytics = sanitizeAttribution({ ...fields, analyticsConsent: "granted" });
  assert.deepEqual(destinations(analytics, "purchase"), ["ga4"]);
  assert.equal(analytics.gclid, undefined);
  assert.equal(metaPayload({ ...input, attribution: analytics }), undefined);
  assert.equal(adsPayload({ ...input, attribution: analytics }), undefined);
  assert.equal(gaPayload({ ...input, attribution: analytics }).consent.ad_user_data, "DENIED");
  const ads = sanitizeAttribution({ ...fields, marketingConsent: "granted" });
  assert.deepEqual(destinations(ads, "purchase"), ["meta", "ads"]);
  assert.equal(ads.gaClientId, undefined);
  assert.equal(gaPayload({ ...input, attribution: ads }), undefined);
  assert.equal(attribution.landingPage, undefined);
  assert.equal(attribution.referrer, "https://example.org");
  assert.equal(campaignOnly(attribution).gaClientId, undefined);
});

test("Meta usa el ID del Pixel y normaliza los identificadores antes de aplicar SHA-256", () => {
  const event = metaPayload({ ...input, event: "Lead", eventId: "pixel-1" }).data[0];
  assert.equal(event.event_id, "pixel-1");
  assert.equal(event.user_data.em[0], hash("x.y+abc@gmail.com"));
  assert.equal(event.user_data.ph[0], hash("12025550123"));
  assert.equal(event.user_data.fbc, fields.fbc);
  assert.equal(event.user_data.fbp, fields.fbp);
  assert.equal(event.event_source_url, "https://example.org/");
});

test("Meta sanea páginas de entrada antiguas antes de construir la URL del evento", () => {
  for (const landingPage of [
    "/pay-response", "/en/contrato/123", "/en/?x=?&t=secret",
    "https://example.invalid/reserva/id?t=secret", "/" + "x".repeat(500),
  ]) {
    const payload = metaPayload({ ...input, event: "Lead", attribution: { ...attribution, landingPage } });
    assert.equal(payload.data[0].event_source_url, "https://example.org/");
  }
  const legacy = { ...attribution, landingPage: "/en/vehicles?utm_source=google#top" };
  const payload = metaPayload({ ...input, event: "Lead", attribution: legacy });
  assert.equal(payload.data[0].event_source_url, "https://example.org/en/vehicles");
});

test("Google recibe valor cobrado, moneda, ID y consentimiento con datos normalizados", () => {
  const ads = adsPayload(input);
  assert.equal(ads.destinations[0].productDestinationId, "42");
  assert.equal(ads.events[0].userData.userIdentifiers[0].emailAddress, hash("xy@gmail.com"));
  assert.equal(ads.events[0].userData.userIdentifiers[1].phoneNumber, hash("+12025550123"));
  assert.equal(ads.events[0].adIdentifiers.gclid, fields.gclid);
  assert.equal(ads.events[0].conversionValue, 12.5);
  assert.equal(ads.events[0].transactionId, "test-1");
  assert.equal(ads.events[0].currency, "USD");
  const ga = gaPayload(input);
  assert.equal(ga.events[0].params.value, 12.5);
  assert.equal(ga.events[0].params.transaction_id, "test-1");
  assert.equal(ga.events[0].params.items[0].price, 12.5);
  assert.ok(!JSON.stringify(ga).includes(input.email));
  assert.equal(gaPayload({ ...input, kind: "confirmed" }).events[0].params.value, undefined);
  const refund = adsPayload({ ...input, kind: "refund" });
  assert.equal(refund.events[0].conversionValue, 0);
  assert.equal(refund.events[0].transactionId, "test-1");
  assert.equal(refund.destinations[0].productDestinationId, "42");
});

test("La comprobación de Google Ads solicita validación sin registrar conversiones", async t => {
  const calls = [];
  t.mock.method(axios, "post", async (url, body) => {
    if (url.includes("oauth2.")) return { data: { access_token: mock } };
    calls.push(body);
    return { data: {} };
  });
  assert.equal(await deliverAds(input, true), true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].validateOnly, true);
  assert.equal(calls[0].destinations[0].productDestinationId, "42");
});

async function localDb(t) {
  const server = net.createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  server.close();
  await once(server, "close");
  const db = spawn(process.env.TEST_MONGOD, [
    "--dbpath", mkdtempSync(join(tmpdir(), "conversion-test-")),
    "--port", String(port), "--bind_ip", "127.0.0.1", "--nounixsocket",
  ], { stdio: "ignore" });
  t.after(async () => {
    await mongoose.disconnect();
    db.kill();
  });
  await mongoose.connect(`mongodb://127.0.0.1:${port}/integration`, { serverSelectionTimeoutMS: 10000 });
}

test("Confirmación, abonos, anulación, reembolso, reintento y Payphone en Mongo aislado", {
  skip: !process.env.TEST_MONGOD,
}, async (t) => {
  await localDb(t);
  const calls = [];
  let unavailable = true;
  t.mock.method(axios, "post", async (url, body) => {
    if (url.includes("oauth2.")) return { data: { access_token: mock } };
    if (url.includes("payphone")) return { data: { statusCode: 3, amount: 4500 } };
    if (url.includes("facebook") && unavailable) {
      unavailable = false;
      throw new Error("fallo de prueba");
    }
    calls.push(body);
    return { data: { requestId: mock, events_received: 1 } };
  });
  const customer = await Customer.create({ name: "Test", phone: input.phone, email: "test@example.org" });
  const booking = {
    customer: customer._id, category: new mongoose.Types.ObjectId(), categorySlug: "sedan",
    status: "pending_payment", pricing: { total: 10000 }, pickupAt: new Date(), returnAt: new Date(),
    pickupLocation: "test", returnLocation: "test", attribution, accessToken: mock,
  };
  const r = await Reservation.create({ ...booking, code: "PON-1" });
  await adminUpdateReservation(String(r._id), { status: "confirmed" });
  await adminUpdateReservation(String(r._id), { status: "confirmed" });
  assert.equal(await Conversion.countDocuments(), 3);
  assert.equal(await Conversion.countDocuments({ state: "pending" }), 1);
  await Conversion.updateOne({ state: "pending" }, { $set: { nextAttempt: new Date(0) } });
  await Promise.all([retryConversions(), retryConversions()]);
  assert.equal(await Conversion.countDocuments({ state: "sent" }), 3);
  assert.equal(calls.length, 3);
  assert.equal(calls.find((c) => c.data).data[0].event_name, "Schedule");
  const staff = { id: "test" };
  const partial = await addManualPayment(String(r._id), { method: "cash", amount: 1500 }, staff);
  const balance = await addManualPayment(String(r._id), { method: "card", amount: 8500 }, staff);
  await queueConversions("purchase", r._id, partial._id);
  assert.equal(calls.length, 9);
  assert.deepEqual(calls.filter((c) => c.client_id && c.events[0].name === "purchase")
    .map((c) => c.events[0].params.value), [15, 85]);
  await voidPayment(String(balance._id), { reason: "error" }, staff, true);
  await refundPayment(String(partial._id));
  assert.equal(calls.filter((c) => c.client_id && c.events[0].name === "refund").length, 2);
  const adjustments = calls.filter((c) => c.destinations?.[0].productDestinationId === "42" && c.events[0].conversionValue === 0);
  assert.deepEqual(adjustments.map(c => c.events[0].transactionId), [balance.clientTransactionId, partial.clientTransactionId]);
  const online = await Reservation.create({ ...booking, code: "PON-2" });
  await Payment.create({ reservation: online._id, reservationCode: online.code, clientTransactionId: "test-2", mode: "deposit", amount: 4500 });
  const confirm = () => confirmPayment({ clientTransactionId: "test-2", id: 1 }, { userAgent: "test" });
  assert.equal((await confirm()).status, "approved");
  assert.equal((await confirm()).status, "approved");
  assert.equal(calls.length, 19);
  assert.equal(calls.filter(c => c.data?.[0].event_id === "purchase-test-2").length, 1);
  await Payment.create({ reservation: online._id, reservationCode: online.code, clientTransactionId: "test-3", mode: "balance", amount: 5500, status: "canceled" });
  const canceled = await confirmPayment({ clientTransactionId: "test-3", id: 2 }, { userAgent: "test" });
  assert.equal(canceled.status, "canceled");
  const denied = await Reservation.create({ ...booking, code: "PON-3", attribution: {} });
  await adminUpdateReservation(String(denied._id), { status: "confirmed" });
  await addManualPayment(String(denied._id), { method: "cash", amount: 1000 }, staff);
  assert.equal(calls.length, 19);
  assert.ok(!JSON.stringify(calls).includes("test@example.org"));
  const rows = await Conversion.find().lean();
  assert.ok(rows.every((row) => row.state === "sent"));
  assert.ok(!JSON.stringify(rows).includes("test@example.org"));
  assert.ok(!JSON.stringify(rows).includes(mock));
});
