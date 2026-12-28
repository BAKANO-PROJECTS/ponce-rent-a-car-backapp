// Ejecutar tras pnpm build. No contiene la ruta de ingestión real de GA4.
// Google Ads solo se valida al especificar --validate-ads con acceso autorizado.
const axios = require("axios");
const checkAds = process.argv.includes("--validate-ads");
if (!checkAds) {
  const config = require.resolve("../dist/config/env");
  require.cache[config] = { exports: { env: {} } };
}
const { gaPayload, deliverAds } = require("../dist/services/googleConversions.service");

async function validate() {
  for (const kind of ["confirmed", "purchase", "refund"]) {
    const sample = {
      kind,
      id: "SYNTHETIC-TEST",
      at: new Date(),
      category: "sedan",
      cents: kind === "confirmed" ? undefined : 1250,
      online: false,
      email: "sample@example.org",
      phone: "+12025550123",
      attribution: {
        gaClientId: "123456789.123456789",
        gaSessionId: String(Math.floor(Date.now() / 1000)),
        analyticsConsent: "granted",
        marketingConsent: "denied",
      },
    };
    const { data } = await axios.post(
      "https://www.google-analytics.com/debug/mp/collect",
      { ...gaPayload(sample), validation_behavior: "ENFORCE_RECOMMENDATIONS" },
      {
        params: { measurement_id: "G-TEST000000", api_secret: "test" },
        timeout: 5000,
        maxRedirects: 0,
      },
    );
    const issues = data?.validationMessages;
    if (!Array.isArray(issues) || issues.length) {
      console.error(
        "GA4 Debug rechazó el esquema",
        kind,
        issues?.map?.((i) => i.validationCode),
      );
      process.exitCode = 1;
    } else {
      console.log("GA4 Debug aceptó el esquema", kind);
    }
    if (checkAds) {
      sample.attribution.marketingConsent = "granted";
      const valid = await deliverAds(sample, true, async () => sample.attribution);
      if (!valid) throw new Error("Falta configurar Data Manager");
      console.log("Google Ads validó la solicitud sin registrar una conversión", kind);
    }
  }
}

validate().catch((error) => {
  // Nunca imprimir la excepción completa de Axios: contiene cabeceras privadas.
  console.error(
    "No se completó la validación",
    error.response?.status ?? "revisar acceso y configuración",
  );
  process.exitCode = 1;
});
