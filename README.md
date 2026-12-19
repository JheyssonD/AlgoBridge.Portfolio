# AlgoBridge · Evaluación y Demostración de la API

> **Demo interactiva en línea (GitHub Pages):** [Abrir demostración interactiva de AlgoBridge](https://jheyssond.github.io/AlgoBridge.Portfolio/demo.html)

**Kit de evaluación y portafolio técnico.** Consulte la [licencia de evaluación limitada](LICENSE.md). El servidor privado (`AlgoBridge`) y el núcleo de negocio (`AlgoBridge.Core.Business`) se mantienen en repositorios privados; este repositorio expone el contrato OpenAPI, la demostración navegable, el cliente verificador de caja negra y el receptor HMAC-SHA256 de webhooks.

Abra [la consola de evaluación](demo.html) desde GitHub Pages o un servidor estático local (`npx serve .`). Sobre las respuestas capturadas en LocalNet (`fixtures/`), el navegador valida el esquema de `openapi.json`, la trazabilidad de errores, la ausencia de material de firma, la atomicidad y el límite de comisiones del grupo sin firmar, la detección temprana de fallos de simulación y el conflicto de idempotencia. También verifica firmas HMAC-SHA256 de webhooks con una clave ficticia `demo-only` y calcula el SHA-256 de cada fixture para compararlo con `fixtures/SHA256SUMS`. El navegador usa `crypto.subtle` para las firmas y huellas. En modo local solo solicita los archivos estáticos. El panel de invariantes reproduce la captura original. El verificador interactivo también aplica la ventana temporal de ±300 segundos. Use «Re-firmar» para simular una entrega reciente. La deduplicación persistente corresponde al receptor. El resultado de la sesión puede exportarse en JSON.

El conector a una instancia real está desactivado por defecto. Solo acepta HTTPS o `localhost`, requiere que la instancia permita CORS desde el origen de la consola y no conserva la credencial temporal.

## Video de presentación

[![Presentación de AlgoBridge, 2 min 07 s](marketing/product-pitch/AlgoBridge-Product-Pitch.png)](marketing/product-pitch/AlgoBridge-Product-Pitch.mp4)

Presentación del producto de 2 minutos y 7 segundos, con subtítulos en español. Incluye una verificación en vivo de la consola sobre los fixtures de LocalNet.

- [Ver el video](marketing/product-pitch/AlgoBridge-Product-Pitch.mp4)
- [Subtítulos (.srt)](marketing/product-pitch/AlgoBridge-Product-Pitch.srt)
- [Versión sin audio](marketing/product-pitch/AlgoBridge-Product-Pitch-noaudio.mp4), para montar otra narración o música.
- [Pista de música](marketing/product-pitch/AlgoBridge-Product-Pitch-stem-music.wav).
- [Fuentes de grabación y montaje](marketing/product-pitch/).

## Rendimiento y recuperación ante fallos

[Consultar los resultados de la Fase 6 en la consola](https://jheyssond.github.io/AlgoBridge.Portfolio/demo.html#resiliencia).

En LocalNet, k6 completó 144 solicitudes con un usuario virtual y dos perfiles. Las 114 solicitudes válidas devolvieron el resultado esperado. Las otras 30 comprobaron conflictos de idempotencia y límites de cuota. En un ensayo independiente, nueve interrupciones controladas de Redis, MongoDB y el receptor HTTPS produjeron nueve efectos únicos, sin pérdidas ni duplicados observados.

Se verificó la captura de métricas protegidas con Prometheus y Grafana y la correlación de reintentos con OpenTelemetry. Estas mediciones locales describen pruebas sintéticas. La consola muestra un resumen estático y no consulta servicios de monitorización.

## Retos de diseño y decisiones de integración

### ¿Qué significa que una operación haya tenido éxito?

Durante el análisis surgió una ambigüedad entre preparar una operación, confirmarla en cadena y notificarla. Una respuesta de preparación correcta devuelve bytes sin firmar. El cliente revisa las rondas de validez, firma y transmite. El seguimiento permite comprobar la confirmación y la entrega del aviso puede ocurrir después. Esta separación mantiene la firma bajo control del cliente y exige que su aplicación gestione cada estado.

### ¿Qué ocurre si se pierde la respuesta de un webhook?

El receptor puede haber aplicado el efecto antes de que el emisor reciba la respuesta. Reintentar ayuda a recuperar fallos temporales, pero una misma notificación puede llegar varias veces. La integración debe verificar cada firma y guardar el efecto una sola vez por organización y evento. Consulte la [guía de recepción](#recepción-de-webhooks).

### ¿Cómo interpretar las mediciones?

Reutilizar una preparación redujo la latencia mediana en ambos perfiles. En el perfil B, el percentil 95 de reutilización alcanzó 33,17 ms frente a 25,07 ms para una preparación nueva. Con 12 muestras por escenario, esa variación merece más mediciones antes de prometer un tiempo máximo. La reutilización tampoco renueva las rondas de validez del grupo.

## Redes y alcance del contrato

La consola reproduce capturas sintéticas de LocalNet. El despliegue de demostración requiere esa red. En TestNet el intercambio admite ALGO y el ASA 10458941 en ambos sentidos. El importe se expresa en unidades base y la tolerancia debe ser mayor o igual que cero y menor que uno. Un par no admitido devuelve `422 UNSUPPORTED_ASSET`. MainNet está bloqueada, incluso si el esquema de respuesta contempla ese nombre de red.

El contrato de consumo cubre siete rutas. Las funciones de administración y observabilidad quedan fuera del kit. Una simulación correcta no acredita una transacción confirmada. El cliente conserva el control de la firma y del envío.

## Pruebas contra una instancia

API de preparación de transacciones de Algorand. El cliente conserva la firma. La aplicación devuelve bytes sin firmar y el resultado de la preparación no acredita confirmación en cadena.

El contrato [OpenAPI](openapi.json) describe cinco rutas del perfil básico y dos rutas de seguimiento del perfil B. La prueba requiere Node.js 26 y una instancia de demostración proporcionada por el operador. No incluye un servidor ni credenciales. Defina BRIDGE_URL con la URL de la instancia de confianza y ejecute:

```sh
node verify.mjs
```

Se comprueban disponibilidad, conectividad y rechazo de una identidad declarada sin autenticar. Con BRIDGE_DEMO_KEY de acceso temporal también se prueba la validación del cuerpo. No use claves de billetera. No se firma ni se transmite ninguna operación a la cadena.

## Ejemplo de consulta

```http
GET /api/v1/bridge/state/box/1002/last?encoding=utf8 HTTP/1.1
X-API-Key: <credencial temporal>
```

Ejemplo de una sesión local de prueba tras una transferencia de 1000 unidades. El identificador cambia entre sesiones.

```json
{"appId":1002,"boxName":"last","value":"AAAAAAAAA+g="}
```

La respuesta conserva los bytes de la caja en Base64. La red de prueba utiliza un activo sintético y una tasa fija.


## Seguimiento desde el cliente

En swap y deploy, `Idempotency-Key` es opcional. Si se incluye, debe tener entre 1 y 128 caracteres y contener al menos un carácter distinto de espacio en blanco. No se exige UUID. En el perfil A, swap reutiliza la respuesta en memoria mientras esté disponible en la instancia. Deploy valida la clave sin guardar la respuesta.

Una simulación rechazada devuelve HTTP 400 con `SIMULATION_FAILED`. Si el nodo no está disponible o su respuesta de simulación es inválida, la API devuelve HTTP 503 con `NODE_UNAVAILABLE`. El servidor limita la espera y solo reintenta lecturas transitorias. En swap, `simulationSummary.budgetConsumed` indica el consumo AVM informado por el nodo. También puede ser cero cuando no hay datos. La telemetría operativa queda fuera del contrato público.

En el perfil B, las preparaciones de contrato y swap incluyen operationId y txIds. Use Idempotency-Key para recuperar la misma preparación al repetir la solicitud. Si cambia el contenido, use otra clave. La API devuelve 409 si la misma clave identifica un contenido distinto.

Después de firmar y transmitir fuera de la API, comunique un identificador esperado mediante `POST /api/v1/bridge/operations/{id}/track` con el cuerpo `{"txId":"<identificador esperado>"}`. Consulte después `GET /api/v1/bridge/operations/{id}` con su credencial. Un estado SUBMITTED todavía requiere confirmación. Si la red no responde, repita la consulta sin volver a transmitir.

Para probar una consulta de solo lectura, configure BRIDGE_OPERATION_ID y BRIDGE_DEMO_KEY además de BRIDGE_URL. Use una instancia de confianza con HTTPS o el entorno local.

## Recepción de webhooks

Ejecute `node --test webhook.test.mjs` sin conexión. En su servidor, limite el cuerpo a 64 KiB antes de leerlo. Pase a `receiveWebhook(raw, headers, keys, tenantId, applyOnce)` los bytes originales como Buffer y las cabeceras de Node en minúsculas. Determine la organización desde su configuración. Use un Map por organización con identificadores de clave y valores Buffer de 32 bytes decodificados desde hexadecimal. Durante la rotación admita ambas claves y luego retire la anterior.

El receptor verifica Webhook-Signature (v1=hex) mediante HMAC-SHA256 sobre el prefijo UTF-8 `v1.<Webhook-Key-Id>.<Webhook-Timestamp>.<Webhook-Id>.` seguido del cuerpo original. La ventana es de ±300 segundos Unix. Se aceptan eventos confirmed, expired, balance.low y balance.recovered.

Implemente `applyOnce({tenantId, eventId}, event)` con una restricción única y el efecto en la misma transacción. Un reenvío conserva el identificador. Devuelva el 204 resultante también ante duplicados. Rechace entradas inválidas y devuelva 5xx ante fallos temporales de persistencia.

## Alertas de saldo

Solicite al administrador la inscripción de una dirección pública y un destino autorizado para cada tipo de aviso. En una alerta verificada, `balance.low` indica saldo disponible inferior al umbral y `balance.recovered` indica recuperación. Los campos `network`, `asset` (`ALGO` o el ID numérico entero de un ASA) y `address` identifican la cuenta; en ASAs se incluye también `decimals` (`0..19`). Use `BigInt` para `round`, `available` y `threshold`, enviados como cadenas decimales enteras (en `microALGO` o unidades base del ASA, sin redondeo en punto flotante).

Por ejemplo, con threshold igual a "1000000", available igual a "999999" corresponde a saldo bajo. Una lectura de "1000000" recupera esa cuenta. Deduzca el estado más reciente por ronda, ya que un reintento puede llegar después de la recuperación. La ausencia de avisos no garantiza que el nodo esté disponible.
