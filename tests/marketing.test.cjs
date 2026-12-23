// pnpm build && TEST_MONGOD=/ruta/al/mongod node --test tests/marketing.test.cjs
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { mkdtempSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { spawn } = require("node:child_process");
const net = require("node:net");
const mongoose = require("mongoose");
const express = require("express");
const jwt = require("jsonwebtoken");
const key = randomUUID();
require.cache[require.resolve("../dist/config/env")] = { exports: { env: { JWT_SECRET: key } } };
const { campaignKey, period } = require("../dist/services/marketing.service");
const { MarketingSpend, MarketingVisit } = require("../dist/models/marketing.model");
const { Lead } = require("../dist/models/lead.model");
const { Reservation } = require("../dist/models/reservation.model");
const { Payment } = require("../dist/models/payment.model");
const { User } = require("../dist/models/user.model");
const routes = require("../dist/routes/marketing.routes").default;

test("Calendario de Guayaquil y claves de campaña", () => {
  const p = period("2026-11-30", "2026-12-01");
  assert.equal(p.createdAt.$gte.toISOString(), "2026-11-30T05:00:00.000Z");
  assert.equal(p.createdAt.$lt.toISOString(), "2026-12-02T05:00:00.000Z");
  assert.throws(() => period("2026-02-29", "2026-12-01"));
  assert.throws(() => period("2026-12-01", "2026-11-30"));
  assert.throws(() => period("2025-12-01", "2026-12-02"));
  assert.deepEqual(campaignKey({ utmSource: "IG", utmCampaign: "GYE EN" }), {
    source: "instagram",
    campaign: "gye-en",
  });
  assert.equal(campaignKey({ utmSource: "fb", utmCampaign: "=1+2" }).campaign, "sin-campana");
  assert.equal(campaignKey({ utmCampaign: "test@example.com" }).campaign, "sin-campana");
  assert.equal(campaignKey({ gclid: "sample" }).source, "google");
});

async function isolatedMongo(t) {
  const server = net.createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  server.close();
  await once(server, "close");
  const db = spawn(
    process.env.TEST_MONGOD,
    [
      "--dbpath",
      mkdtempSync(join(tmpdir(), "marketing-test-")),
      "--port",
      String(port),
      "--bind_ip",
      "127.0.0.1",
      "--nounixsocket",
    ],
    { stdio: "ignore" },
  );
  t.after(async () => {
    await mongoose.disconnect();
    db.kill();
  });
  await mongoose.connect("mongodb://127.0.0.1:" + port + "/marketing", {
    serverSelectionTimeoutMS: 10000,
  });
  await Promise.all([
    MarketingVisit.init(),
    MarketingSpend.init(),
    User.init(),
    Reservation.init(),
    Payment.init(),
  ]);
}

test(
  "Acceso, consentimiento, duplicados, cierre manual, pagos y corrección de inversión",
  { skip: !process.env.TEST_MONGOD },
  async (t) => {
    await isolatedMongo(t);
    const app = express();
    app.use(express.json());
    app.use("/api", routes);
    app.use((err, req, res, next) => res.status(err.status || 500).json({ message: err.message }));
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
    const base = "http://127.0.0.1:" + server.address().port + "/api";
    async function user(accountType) {
      const { insertedId } = await User.collection.insertOne({
        email: accountType + "@example.org",
        accountType,
        isActive: true,
      });
      return jwt.sign({ userId: String(insertedId) }, key);
    }
    const admin = await user("admin");
    const employee = await user("employee");
    async function call(path, status, auth, body) {
      const response = await fetch(base + path, {
        method: body ? "POST" : "GET",
        headers: {
          "Content-Type": "application/json",
          ...(auth && { Authorization: "Bearer " + auth }),
        },
        body: JSON.stringify(body),
      });
      assert.equal(response.status, status);
      if (status === 200) return response.json();
    }
    const day = new Date(Date.now() - 18000000).toISOString().slice(0, 10);
    const query = "/admin/marketing?from=" + day + "&to=" + day;
    const spendUrl = "/admin/marketing/spend";
    const visitUrl = "/public/marketing/visit";
    const attribution = {
      visitId: "123456789012345678901234",
      visitorId: "123456789012345678901235",
      analyticsConsent: "granted",
      utmSource: "google",
      utmCampaign: "gye-es",
      gclid: "sample",
    };
    const expense = { day, source: "google", campaign: "gye-es", amount: 1590 };
    await call(query, 401);
    await call(query, 403, employee);
    await call("/admin/marketing", 400, admin);
    await call(spendUrl, 401, null, expense);
    await call(spendUrl, 403, employee, expense);
    await call(visitUrl, 204, null, {
      event: "visit",
      attribution: { ...attribution, analyticsConsent: "denied" },
    });
    assert.equal(await MarketingVisit.countDocuments(), 0);
    await call(visitUrl, 400, null, { event: "payment", attribution });
    await Promise.all(
      ["visit", "availability", "visit", "availability"].map((event) =>
        call(visitUrl, 204, null, { event, attribution }),
      ),
    );
    assert.equal(await MarketingVisit.countDocuments(), 1);
    const visit = await MarketingVisit.findOne().lean();
    assert.equal(visit.availability, true);
    assert.equal(visit.gclid, undefined);
    assert.equal(visit.visitorId, undefined);
    assert.equal(visit.browserKey, undefined);
    await call(spendUrl, 400, admin, { ...expense, amount: -50 });
    await call(spendUrl, 200, admin, expense);
    await call(spendUrl, 409, admin, expense);
    await call(spendUrl, 200, admin, { ...expense, amount: 1000, revision: 1 });
    await call(spendUrl, 409, admin, { ...expense, revision: 1 });
    assert.equal((await MarketingSpend.findOne().lean()).history.length, 2);

    const createdAt = new Date();
    await Lead.collection.insertOne({ code: randomUUID(), attribution, createdAt });
    async function booking(status, payments, attr = attribution) {
      const { insertedId } = await Reservation.collection.insertOne({
        code: randomUUID(),
        createdAt,
        status,
        attribution: attr,
        pricing: { total: 10000 },
      });
      for (const [state, amount] of payments) {
        await Payment.collection.insertOne({
          reservation: insertedId,
          clientTransactionId: randomUUID(),
          status: state,
          amount,
          currency: "USD",
        });
      }
    }
    await booking("confirmed", [
      ["approved", 6000],
      ["approved", 4000],
      ["refunded", 999],
      ["voided", 800],
    ]);
    await booking("delivered", [
      ["approved", 2500],
      ["pending", 7500],
    ]);
    await booking("cancelled", [["approved", 10000]]);
    await booking("completed", [["approved", 10000]], {
      ...attribution,
      analyticsConsent: "denied",
    });
    const report = await call(query, 200, admin);
    assert.equal(report.rows.length, 1);
    assert.equal(report.bySource.length, 1);
    assert.equal(report.totals.leads, 1);
    assert.equal(report.totals.visitors, 1);
    assert.equal(report.totals.availability, 1);
    assert.equal(report.totals.requests, 3);
    assert.equal(report.totals.confirmed, 2);
    assert.equal(report.totals.paid, 1);
    assert.equal(report.totals.revenue, 12500);
    assert.equal(report.totals.requestRate, 100);
    assert.equal(report.totals.confirmationRate, 66.67);
    assert.equal(report.totals.paymentRate, 50);
    assert.equal(report.rows[0].cpa, 1000);
    assert.equal(report.rows[0].roas, 12.5);
    assert.doesNotMatch(
      JSON.stringify(report),
      /visitId|visitorId|browserKey|actor|history|gclid|email|phone|_id/,
    );
    await call(visitUrl, 204, null, {
      event: "availability",
      attribution: { ...attribution, utmSource: "ig", visitId: "123456789012345678901236" },
    });
    const multi = await call(query, 200, admin);
    assert.equal(multi.rows.length, 2);
    assert.equal(multi.bySource.length, 2);
    assert.equal(multi.totals.visitors, 1);
    assert.equal(multi.totals.availability, 1);
    assert.equal(multi.rows[1].source, "instagram");
    assert.equal(multi.rows[1].spend, null);
    assert.equal(multi.rows[1].roas, null);
    assert.equal(multi.rows[1].cpa, null);
    assert.equal(multi.rows[1].paymentRate, null);
  },
);
