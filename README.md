# AlgoBridge · Evaluación desde el cliente

API de preparación de transacciones de Algorand. El cliente conserva la firma. La aplicación devuelve bytes sin firmar y el resultado de la preparación no acredita confirmación en cadena.

El contrato openapi.json describe cinco rutas de demostración. La prueba requiere Node.js 26 y una instancia de demostración proporcionada por el operador. No incluye un servidor ni credenciales. Defina BRIDGE_URL con la URL de la instancia de confianza y ejecute:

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

