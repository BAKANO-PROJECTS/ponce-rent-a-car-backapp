const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID, createHmac } = require("node:crypto");
const env = { WHATSAPP_PHONE_NUMBER_ID: "test" };
require.cache[require.resolve("../dist/config/env")] = { exports: { env } };
const { isValidSignature, processWebhook } = require("../dist/services/whatsapp.service");
const { walkInOrigin } = require("../dist/services/walkInOrigin.service");
const { MarketingVisit } = require("../dist/models/marketing.model");
const { Lead } = require("../dist/models/lead.model");

test("WhatsApp solo admite firmas válidas de la aplicación", () => {
  const raw = Buffer.from('{"entry":[]}');
  assert.equal(isValidSignature(raw, undefined), false);
  env.WHATSAPP_APP_SECRET = randomUUID();
  const sig = "sha256=" + createHmac("sha256", env.WHATSAPP_APP_SECRET).update(raw).digest("hex");
  assert.equal(isValidSignature(raw, sig), true);
  assert.equal(isValidSignature(Buffer.from("{}"), sig), false);
  assert.equal(isValidSignature(raw, sig + "00"), false);
});

test("El mensaje WEB se asocia al chat y al cierre interno, sin atribuir consentimiento publicitario", async (t) => {
  const visitId = "abcdef123456789012345678";
  const lead = {
    whatsapp: "15555550111",
    attribution: {},
    isModified: () => true,
    set(k, v) {
      this[k] = v;
    },
    async save() {
      this.saved = true;
    },
  };
  t.mock.method(MarketingVisit, "findOne", ({ visitId: id, createdAt }) => {
    assert.ok(createdAt.$gte instanceof Date);
    return {
      sort: () => ({
        lean: async () =>
          id === visitId ? { source: "google", campaign: "gye-search-es", medium: "cpc" } : null,
      }),
    };
  });
  t.mock.method(Lead, "findOne", () => ({ sort: async () => lead }));
  const payload = (n) => ({
    entry: [
      {
        changes: [
          {
            value: {
              metadata: { phone_number_id: n },
              messages: [
                {
                  id: randomUUID(),
                  from: lead.whatsapp,
                  type: "text",
                  text: { body: "Hola [WEB-" + visitId + "]" },
                },
              ],
            },
          },
        ],
      },
    ],
  });
  await processWebhook(payload("otro"));
  assert.equal(lead.saved, undefined);
  await processWebhook(payload("test"));
  assert.equal(lead.saved, true);
  assert.equal(lead.attribution.utmCampaign, "gye-search-es");
  const result = await walkInOrigin("WEB-" + visitId, "");
  assert.deepEqual(result.attribution, lead.attribution);
  assert.equal(result.attribution.marketingConsent, "denied");
  await assert.rejects(walkInOrigin("WEB-" + "0".repeat(24), ""));
});

test("Los anuncios de WhatsApp conservan la campaña sin guardar ni enviar source_url", async (t) => {
  const { Counter } = require("../dist/models/counter.model");
  const { Setting } = require("../dist/models/setting.model");
  const webhook = require("../dist/services/webhook.service");
  t.mock.method(Counter, "updateOne", async () => {});
  t.mock.method(Counter, "findOneAndUpdate", async () => ({ seq: 1001 }));
  t.mock.method(Lead, "findOne", () => ({ sort: async () => null }));
  t.mock.method(Setting, "findOne", () => ({ lean: async () => null }));
  t.mock.method(require("axios"), "post", async () => assert.fail("No se debe usar la red"));
  const create = t.mock.method(Lead, "create", async (data) => new Lead(data));
  const send = t.mock.method(webhook, "emitWebhook", async () => {});
  for (const source_url of [
    "https://ad.example.invalid/reserva/PON-123?t=secret", "/en/admin/login",
    "https://ad.example.invalid/" + "x".repeat(500), "/reservar",
  ]) {
    const message = {
      id: randomUUID(), from: "15555550111", type: "text", text: { body: "Hola" },
      referral: { source_id: "123456789012345", headline: "Oferta", source_url },
    };
    const value = { metadata: { phone_number_id: "test" }, messages: [message] };
    await processWebhook({ entry: [{ changes: [{ value }] }] });
    const saved = create.mock.calls.at(-1).arguments[0].attribution;
    assert.deepEqual(saved, {
      utmSource: "meta_ads", utmMedium: "click_to_whatsapp",
      utmCampaign: "123456789012345", utmContent: "Oferta",
    });
    const [event, data] = send.mock.calls.at(-1).arguments;
    assert.equal(event, "lead.created");
    assert.equal(data.attribution.landingPage, "");
    assert.equal(data.attribution.marketingConsent, "denied");
    assert.doesNotMatch(JSON.stringify(data), /secret|ad\.example|PON-123/);
  }
  assert.equal(create.mock.callCount(), 4);
  assert.equal(send.mock.callCount(), 4);
});

test("El cierre por código R exige teléfono compatible y evita reutilizar el lead", async (t) => {
  const lead = {
    _id: "lead",
    phone: "+593998765432",
    consent: { version: 1, analytics: false, marketing: true },
    attribution: {
      utmSource: "instagram",
      utmCampaign: "gye",
      gaClientId: "a",
      marketingConsent: "granted",
    },
  };
  t.mock.method(Lead, "findOne", () => ({ lean: async () => lead }));
  const row = await walkInOrigin("R1234", "0998765432");
  assert.equal(row.attribution.utmSource, "instagram");
  assert.equal(row.attribution.marketingConsent, "denied");
  assert.equal(row.attribution.gaClientId, undefined);
  await assert.rejects(walkInOrigin("R1234", "0987654321"));
  lead.reservation = "previous";
  await assert.rejects(walkInOrigin("R1234", "0998765432"));
});
