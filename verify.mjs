import assert from 'node:assert/strict';

const base = new URL(process.env.BRIDGE_URL ?? 'http://127.0.0.1:3000');
const request = (path, options = {}) =>
  fetch(new URL(path, base), {
    ...options,
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
  });

for (const path of ['/health/live', '/health/ready']) {
  const res = await request(path);
  assert.equal(res.status, 200, path);
  console.log(path, (await res.json()).status);
}

const path = '/api/v1/bridge/contracts/deploy';
const post = (headers) =>
  request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: '{}',
  });

assert.equal((await post({ 'x-tenant-id': 'sample' })).status, 401);
console.log('Una cabecera de organización sin credencial devuelve 401');

if (process.env.BRIDGE_DEMO_KEY) {
  assert.ok(base.protocol === 'https:' || ['localhost','127.0.0.1','api'].includes(base.hostname));
  const response = await post({ 'x-api-key': process.env.BRIDGE_DEMO_KEY });
  assert.equal(response.status, 400);
  assert.ok(response.headers.has('x-correlation-id'));
  assert.equal((await response.json()).code, 'VALIDATION_ERROR');
  console.log('La petición autenticada sin remitente devuelve 400 y un ID de correlación');
}

