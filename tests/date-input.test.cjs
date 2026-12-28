const test = require("node:test");
const assert = require("node:assert/strict");
const { parseDateInput, validateWindow } = require("../dist/services/pricing.service");

test("Fechas civiles inválidas no se desplazan al mes siguiente", () => {
  for (const raw of ["2027-02-29", "2028-02-30T09:00Z", "2026-04-31T10:00:00-05:00"]) {
    assert.equal(parseDateInput(raw), null, raw);
  }
  assert.equal(parseDateInput("2028-02-29").toISOString(), "2028-02-29T05:00:00.000Z");
  assert.equal(+parseDateInput("2028-02-29T21:00"), +parseDateInput("2028-03-01T02:00Z"));
});

test("Ventana EC respeta el aviso mínimo y el último día al cambiar de año", () => {
  const now = parseDateInput("2026-12-27T23:30");
  const rules = { minHoursNotice: 3, maxDaysAhead: 5 };
  const check = (date) =>
    validateWindow(rules, parseDateInput(date), parseDateInput("2027-01-03"), now).errorCodes;
  assert.deepEqual(check("2026-12-28T02:29"), ["too_soon"]);
  assert.deepEqual(check("2026-12-28T02:30"), []);
  assert.deepEqual(check("2027-01-01T23:59:59.999"), []);
  assert.deepEqual(check("2027-01-02T00:00"), ["too_far"]);
});

test("No se normalizan fechas imposibles mediante formatos alternativos", () => {
  for (const raw of [
    "2027-02-29Z",
    "2027-2-29",
    "2027/02/29",
    "2027-02-29 09:00",
    "1900-02-29",
    "2028-00-10",
    "2028-01-00",
    "2028-04-31t00:00:00z",
    "2028-02-29T24:01",
    "2028-02-29T12:00+24:00",
    new Date(NaN),
    null,
    0,
  ])
    assert.equal(parseDateInput(raw), null, String(raw));
});

test("Fechas válidas conservan instante, zona, precisión y objetos Date", () => {
  const instant = new Date("2000-03-01T04:30:00.123Z");
  assert.equal(parseDateInput(instant), instant);
  for (const raw of [
    " 2000-02-29T23:30:00.123 ",
    "2000-02-29 23:30:00.123-0500",
    "2000-03-01t04:30:00.123z",
    "2000-03-01T10:00:00.123+05:30",
  ])
    assert.equal(+parseDateInput(raw), +instant, raw);
  assert.equal(parseDateInput("2028-02-29Z").toISOString(), "2028-02-29T00:00:00.000Z");
});

test("Las fechas canónicas rechazan solo días inexistentes en meses y años bisiestos", () => {
  for (const year of [1900, 2000, 2027, 2028, 2100]) {
    for (let month = 1; month <= 12; month++) {
      const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
      const prefix = year + "-" + String(month).padStart(2, "0") + "-";
      for (const zone of ["", "T22:00-05:00", "T01:00+0900", "T00:00Z"]) {
        assert.ok(parseDateInput(prefix + last + zone));
        assert.equal(parseDateInput(prefix + (last + 1) + zone), null);
      }
    }
  }
});
