# Medición de solicitudes y reservas

## Qué cuenta cada evento

| Hito | Meta | GA4 de servidor | Google Ads Data Manager |
| --- | --- | --- | --- |
| Lead nuevo | Lead | Lo emite el navegador | Sin importación |
| Solicitud nueva | InitiateCheckout | Lo emite el navegador | Sin importación |
| Primera confirmación manual o por Payphone | Schedule | reservation_confirmed | Acción para confirmaciones |
| Cada pago aprobado, incluido un abono | Purchase | purchase | Acción para cobros |
| Reembolso o anulación | Conciliar manualmente | refund | Valor corregido a cero |

La confirmación no agrega ingresos. Cada abono se registra en USD por el importe efectivamente recibido, con el identificador único de la transacción. Una reserva puede tener varios cobros. El indicador de reservas pagadas en el panel cuenta reservas confirmadas con el saldo cubierto. Para conciliar, usar el panel y sus pagos aprobados. Los ajustes de Google Ads mantienen el conteo original.

Los eventos de servidor se habilitan solo para nuevas solicitudes con consentimiento expreso. La analítica requiere `analyticsConsent=granted` y un client ID de GA4. Para Meta y Google Ads se exige `marketingConsent=granted`. Las reservas anteriores sin señal de consentimiento y los cierres en mostrador vinculados solo mediante referencia de chat se excluyen del envío a plataformas. Los identificadores de contacto se normalizan y procesan con SHA-256 antes de enviarlos a Meta o Ads. El hash sigue siendo información sensible.

## Conectar en un entorno autorizado

1. GA4. Usar el mismo flujo web que el navegador. Agregar `GA4_MEASUREMENT_ID` y el secreto de Measurement Protocol `GA4_API_SECRET` al backend. Validar en Tiempo real. Marcar el evento de confirmación como evento clave si se desea informar ese hito.
2. Meta. Conectar el mismo dataset en Pixel y `META_PIXEL_ID`. Configurar `META_CAPI_TOKEN` y una versión vigente en `META_API_VERSION`. En el entorno de prueba añadir `META_TEST_EVENT_CODE` desde Probar eventos. Retirarlo antes de producción. El navegador y la API deben compartir nombre e ID cuando envían el mismo Lead o InitiateCheckout. Las conversiones exclusivas del servidor no deben duplicarse mediante reglas automáticas del Pixel o GTM.
3. Google Ads. Aceptar las condiciones de datos de clientes, habilitar conversiones mejoradas de clientes potenciales y configurar la etiqueta de datos proporcionados por usuarios con las señales de consentimiento correspondientes. Crear dos acciones distintas de importación desde clics, de tipo `UPLOAD_CLICKS`. Para optimizar por reservas, seleccionar la confirmación como principal y los cobros como secundarios. Evitar importar desde GA4 los mismos objetivos de puja.
4. En el proyecto de Google Cloud autorizado, habilitar Data Manager API y conceder OAuth con el alcance `https://www.googleapis.com/auth/datamanager`. El usuario debe tener acceso a la cuenta propietaria de las acciones. En el gestor de secretos del backend configurar `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN`, `GOOGLE_ADS_CUSTOMER_ID` (10 dígitos), `GOOGLE_ADS_CONFIRMED_ACTION_ID` y `GOOGLE_ADS_PAYMENT_ACTION_ID` (IDs numéricos). Si el acceso es por administrador, añadir `GOOGLE_ADS_LOGIN_CUSTOMER_ID` sin guiones. Nunca exponer credenciales en variables VITE ni en el repositorio.

## Comprobación

- Ejecutar `pnpm build` y luego `node --test tests/conversions.test.cjs`. Para la prueba de persistencia definir `TEST_MONGOD` con la ruta a un binario local de mongod. Se crea una instancia temporal en localhost, con datos sintéticos y las llamadas a terceros simuladas.
- Ejecutar `node tests/validateGoogle.cjs` para enviar ejemplos sintéticos al validador estricto de GA4. No comprueba las credenciales ni genera tráfico en los informes.
- Con el entorno de pruebas seleccionado y las credenciales configuradas, ejecutar `node tests/validateGoogle.cjs --validate-ads`. Usa `validateOnly` en Data Manager. Esta validación no prueba atribución ni coincidencia.
- En un entorno separado, con propiedades y destinatarios de prueba, recorrer el flujo con y sin consentimiento. Comprobar que una segunda confirmación de la misma reserva no registra otra conversión. Para USD 15 de abono y USD 85 de saldo, esperar una reserva pagada y dos cobros por USD 100 en total. Reembolsar el primer abono y contrastar el panel con GA4 y el ajuste en Ads. Verificar coincidencia y deduplicación en el administrador de eventos de Meta.
- Las entregas de confirmaciones, cobros y ajustes se registran en la colección `conversions`. Filtrar por `destination`, `kind` y `state`. `sent` acredita recepción HTTP, sin garantizar atribución o procesamiento final. El cron autenticado `/api/cron/expire-holds` revisa hasta 12 entregas pendientes por ejecución. Revisar `failed` y `skipped`, la configuración y los diagnósticos del proveedor antes de corregir manualmente. Una cuenta de destino modificada impide reutilizar la cola anterior.

## Referencias

- [GA4 Measurement Protocol](https://developers.google.com/analytics/devguides/collection/protocol/ga4/reference)
- [Validación de eventos de GA4](https://developers.google.com/analytics/devguides/collection/protocol/ga4/validating-events)
- [Parámetros de Meta Conversions API](https://developers.facebook.com/docs/marketing-api/conversions-api/parameters/)
- [Conversiones mejoradas de clientes potenciales](https://developers.google.com/data-manager/api/devguides/events/google-ads/offline/send-events)
- [Ajuste de valor en Google Ads](https://developers.google.com/data-manager/api/devguides/events/google-ads/conversion-adjustments)
