# AlgoBridge · Evaluación desde el cliente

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

En el perfil B, las preparaciones de contrato y swap incluyen operationId y txIds. Use Idempotency-Key para recuperar la misma preparación al repetir la solicitud. Si cambia el contenido, use otra clave. La API devuelve 409 si la misma clave identifica un contenido distinto.

Después de firmar y transmitir fuera de la API, comunique un identificador esperado mediante `POST /api/v1/bridge/operations/{id}/track` con el cuerpo `{"txId":"<identificador esperado>"}`. Consulte después `GET /api/v1/bridge/operations/{id}` con su credencial. Un estado SUBMITTED todavía requiere confirmación. Si la red no responde, repita la consulta sin volver a transmitir.

Para probar una consulta de solo lectura, configure BRIDGE_OPERATION_ID y BRIDGE_DEMO_KEY además de BRIDGE_URL. Use una instancia de confianza con HTTPS o el entorno local.
