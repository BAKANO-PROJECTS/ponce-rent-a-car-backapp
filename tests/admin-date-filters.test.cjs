const test = require("node:test");
const assert = require("node:assert/strict");
const { adminDateRange, optionalDate } = require("../dist/utils/dateInput");

test("Sin fechas no se filtra. Un límite omitido conserva el otro", () => {
  const start = new Date("2028-02-29T05:00:00Z");
  assert.equal(optionalDate(undefined, "from"), undefined);
  assert.equal(adminDateRange(undefined, undefined), null);
  assert.deepEqual(adminDateRange("2028-02-29", undefined), { $gte: start });
  assert.deepEqual(adminDateRange(undefined, "2028-02-29"), {
    $lte: new Date("2028-03-01T04:59:59.999Z"),
  });
  assert.deepEqual(adminDateRange("2028-02-29", "2028-02-29", "exclusive"), {
    $gte: start,
    $lt: new Date("2028-03-01T05:00:00Z"),
  });
});

test("El límite con hora conserva el instante y el tipo de comparación", () => {
  const stop = new Date("2027-01-01T01:15:00Z");
  assert.deepEqual(adminDateRange(undefined, "2026-12-31T20:15"), { $lte: stop });
  assert.deepEqual(adminDateRange(undefined, stop, "exclusive"), { $lt: stop });
  assert.deepEqual(adminDateRange(undefined, "2027-01-01T02:15+0100", "exclusive"), { $lt: stop });
});

test("Un filtro enviado e inválido nunca se convierte en un límite abierto", () => {
  for (const bad of ["", "  ", null, false, 0, {}, ["2028-02-29"], "2027-02-29", "2027-04-31Z"]) {
    assert.throws(() => adminDateRange(bad, "2028-01-01"), { status: 400, message: /from/ });
    assert.throws(() => adminDateRange("2026-01-01", bad), { status: 400, message: /to/ });
  }
});

test("Listados y exportación rechazan límites inválidos antes de consultar o vencer bloqueos", async (t) => {
  // Configuración aislada. Nunca abrir una conexión ni ejecutar consultas.
  require.cache[require.resolve("../dist/config/env")] = { exports: { env: {} } };
  const { Model } = require("mongoose");
  const forbidden = () => assert.fail("No se debe consultar la base de datos");
  const find = t.mock.method(Model, "find", forbidden);
  const count = t.mock.method(Model, "countDocuments", forbidden);
  const reservations = require("../dist/services/reservation.service");
  const audit = require("../dist/services/auditLog.service");
  const partners = require("../dist/services/partner.service");
  const leads = require("../dist/services/lead.service");
  const timestamp = "2028-02-29T10:00";
  assert.deepEqual(leads.dateRange(timestamp, "2028-02-29"), {
    $gte: new Date(timestamp),
    $lte: new Date("2028-03-01T04:59:59.999Z"),
  });
  const readers = [
    reservations.adminListReservations,
    reservations.adminListCustomers,
    reservations.adminListPayments,
    audit.listAudit,
    audit.exportAuditCsv,
    require("../dist/services/catalog.service").adminAvailability,
    leads.listLeads,
    partners.listPartners,
    partners.listClubMembers,
  ];
  for (const read of readers) {
    for (const field of ["from", "to"]) {
      await assert.rejects(
        read({ [field]: "2027-02-29" }),
        { status: 400, message: new RegExp(field) },
        read.name,
      );
    }
  }
  assert.equal(find.mock.callCount() + count.mock.callCount(), 0);
});
