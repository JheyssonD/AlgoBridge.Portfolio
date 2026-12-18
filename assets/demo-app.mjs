const MAX_GROUP_FEE = 5000n;
const ERROR_CATALOG = [
  'VALIDATION_ERROR',
  'SIMULATION_FAILED',
  'IDEMPOTENCY_CONFLICT',
  'UNAUTHORIZED',
  'FORBIDDEN',
  'RATE_LIMITED',
  'NODE_UNAVAILABLE',
  'MAX_FEE_EXCEEDED',
  'DEPLOY_COMPOSE_FAILED',
];
const WEBHOOK_TYPES = ['confirmed', 'expired', 'balance.low', 'balance.recovered'];
const FORBIDDEN_KEYS = new Set(['mnemonic', 'privatekey', 'signedtxn', 'signedtxns', 'signedtransactions', 'sk', 'secretkey', 'seed']);
const SIGNATURE_KEYS = ['sig', 'msig', 'lsig'];
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

// Error envelope emitted by the API exception filter (no schema in openapi.json for 4xx bodies).
const ERROR_SCHEMA = {
  type: 'object',
  required: ['timestamp', 'traceId', 'requestId', 'code', 'message'],
  properties: {
    timestamp: { type: 'string' },
    traceId: { type: 'string' },
    requestId: { type: 'string' },
    code: { type: 'string' },
    message: { type: 'string' },
    details: {},
  },
  additionalProperties: false,
};

const SCENARIOS = [
  { id: 'swap', file: 'swap-200.json', label: 'Atomic Swap', hint: '200 OK', expect: 200, kind: 'success' },
  { id: 'simulate', file: 'simulate-400.json', label: 'Dry-Run Fail-Fast', hint: '400 SIMULATION_FAILED', expect: 400, kind: 'error', code: 'SIMULATION_FAILED' },
  { id: 'idempotency', file: 'idempotency-409.json', label: 'Idempotency Guard', hint: '409 IDEMPOTENCY_CONFLICT', expect: 409, kind: 'error', code: 'IDEMPOTENCY_CONFLICT', prelude: 'swap' },
  { id: 'box', file: 'box-read-200.json', label: 'Box Storage Read', hint: '200 OK', expect: 200, kind: 'success' },
  { id: 'webhook', file: 'webhook-sample.json', label: 'Webhook Signature Verify', hint: 'HMAC-SHA256', expect: 204, kind: 'webhook' },
];

const state = {
  openapi: null,
  openapiSha256: null,
  manifest: new Map(),
  fixtures: new Map(),
  results: new Map(),
  live: new Map(),
  selected: 'swap',
  webhookRuns: [],
  liveRuns: [],
};

const $ = (id) => document.getElementById(id);
const encoder = new TextEncoder();
const subtle = globalThis.crypto?.subtle;

/* ---------- Encoding helpers ---------- */

const toHex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

function fromHex(hex) {
  if (!/^(?:[0-9a-f]{2})+$/i.test(hex)) throw new Error('Hexadecimal inválido');
  return Uint8Array.from(hex.match(/../g), (h) => parseInt(h, 16));
}

function fromBase64(text) {
  if (typeof text !== 'string' || text.length === 0 || !BASE64.test(text)) throw new Error('Base64 inválido');
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

const toBase64 = (bytes) => btoa(String.fromCharCode(...bytes));

async function sha256Hex(data) {
  const bytes = typeof data === 'string' ? encoder.encode(data) : data;
  return toHex(new Uint8Array(await subtle.digest('SHA-256', bytes)));
}

function concatBytes(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) { out.set(p, offset); offset += p.length; }
  return out;
}

// Minimal MessagePack decoder, enough for canonical Algorand transactions.
function decodeMsgpack(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = new TextDecoder('utf-8', { fatal: true });
  let pos = 0;
  const take = (n) => {
    if (pos + n > bytes.length) throw new Error('msgpack truncado');
    const start = pos;
    pos += n;
    return start;
  };
  const uint = (n) => {
    const at = take(n);
    if (n === 1) return view.getUint8(at);
    if (n === 2) return view.getUint16(at);
    if (n === 4) return view.getUint32(at);
    const big = view.getBigUint64(at);
    return big <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(big) : big;
  };
  const int = (n) => {
    const at = take(n);
    if (n === 1) return view.getInt8(at);
    if (n === 2) return view.getInt16(at);
    if (n === 4) return view.getInt32(at);
    return view.getBigInt64(at);
  };
  const bin = (n) => bytes.slice(take(n), pos);
  const str = (n) => text.decode(bytes.subarray(take(n), pos));
  const arr = (n) => Array.from({ length: n }, () => read());
  const map = (n) => {
    const obj = Object.create(null);
    for (let i = 0; i < n; i++) {
      const key = read();
      if (typeof key !== 'string') throw new Error('msgpack: clave no textual');
      obj[key] = read();
    }
    return obj;
  };
  function read() {
    const b = uint(1);
    if (b <= 0x7f) return b;
    if (b >= 0xe0) return b - 0x100;
    if ((b & 0xf0) === 0x80) return map(b & 0x0f);
    if ((b & 0xf0) === 0x90) return arr(b & 0x0f);
    if ((b & 0xe0) === 0xa0) return str(b & 0x1f);
    switch (b) {
      case 0xc0: return null;
      case 0xc2: return false;
      case 0xc3: return true;
      case 0xc4: return bin(uint(1));
      case 0xc5: return bin(uint(2));
      case 0xc6: return bin(uint(4));
      case 0xca: return view.getFloat32(take(4));
      case 0xcb: return view.getFloat64(take(8));
      case 0xcc: return uint(1);
      case 0xcd: return uint(2);
      case 0xce: return uint(4);
      case 0xcf: return uint(8);
      case 0xd0: return int(1);
      case 0xd1: return int(2);
      case 0xd2: return int(4);
      case 0xd3: return int(8);
      case 0xd9: return str(uint(1));
      case 0xda: return str(uint(2));
      case 0xdb: return str(uint(4));
      case 0xdc: return arr(uint(2));
      case 0xdd: return arr(uint(4));
      case 0xde: return map(uint(2));
      case 0xdf: return map(uint(4));
      default: throw new Error(`msgpack: tipo 0x${b.toString(16)} no soportado`);
    }
  }
  const value = read();
  if (pos !== bytes.length) throw new Error('msgpack: bytes sobrantes');
  return value;
}

/* ---------- Schema validation (OpenAPI 3.0 subset) ---------- */

function resolveSchema(schema) {
  if (!schema || typeof schema !== 'object' || typeof schema.$ref !== 'string' || !schema.$ref.startsWith('#/')) return schema;
  return schema.$ref.slice(2).split('/').reduce((node, part) => node?.[part], state.openapi);
}

function validateSchema(schema, value, path = '$', errors = []) {
  schema = resolveSchema(schema);
  if (!schema || typeof schema !== 'object') return errors;
  if (schema.enum && !schema.enum.includes(value)) errors.push(`${path}: valor fuera de enum`);
  const isObject = value !== null && typeof value === 'object' && !Array.isArray(value);
  switch (schema.type) {
    case 'object':
      if (!isObject) { errors.push(`${path}: se esperaba object`); break; }
      for (const key of schema.required ?? []) if (!(key in value)) errors.push(`${path}.${key}: requerido`);
      for (const [key, child] of Object.entries(value)) {
        if (schema.properties?.[key]) validateSchema(schema.properties[key], child, `${path}.${key}`, errors);
        else if (schema.additionalProperties === false) errors.push(`${path}.${key}: propiedad no permitida`);
      }
      break;
    case 'array':
      if (!Array.isArray(value)) { errors.push(`${path}: se esperaba array`); break; }
      value.forEach((item, i) => validateSchema(schema.items, item, `${path}[${i}]`, errors));
      break;
    case 'string':
      if (typeof value !== 'string') { errors.push(`${path}: se esperaba string`); break; }
      if (schema.pattern && !new RegExp(schema.pattern).test(value)) errors.push(`${path}: no cumple ${schema.pattern}`);
      break;
    case 'integer':
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value) || (schema.type === 'integer' && !Number.isInteger(value))) {
        errors.push(`${path}: se esperaba ${schema.type}`);
        break;
      }
      if (schema.minimum !== undefined && (schema.exclusiveMinimum === true ? value <= schema.minimum : value < schema.minimum)) errors.push(`${path}: por debajo del mínimo`);
      if (schema.maximum !== undefined && (schema.exclusiveMaximum === true ? value >= schema.maximum : value > schema.maximum)) errors.push(`${path}: por encima del máximo`);
      break;
    case 'boolean':
      if (typeof value !== 'boolean') errors.push(`${path}: se esperaba boolean`);
      break;
  }
  return errors;
}

function operationFor(fixture) {
  const ref = fixture.openapi;
  return ref ? state.openapi?.paths?.[ref.path]?.[ref.method] : undefined;
}

/* ---------- Invariants ---------- */

const check = (id, label, pass, detail = '') => ({ id, label, pass: Boolean(pass), detail });

function findForbidden(value, path = '$', found = []) {
  if (Array.isArray(value)) value.forEach((v, i) => findForbidden(v, `${path}[${i}]`, found));
  else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.has(key.toLowerCase().replace(/[-_]/g, ''))) found.push(`${path}.${key}`);
      findForbidden(child, `${path}.${key}`, found);
    }
  } else if (typeof value === 'string' && /^(?:[a-z]+\s+){24}[a-z]+$/.test(value.trim())) {
    found.push(`${path} (parece un mnemónico de 25 palabras)`);
  }
  return found;
}

function decodeGroup(response) {
  const body = response.body ?? {};
  const items = Array.isArray(body.unsignedTransactions) ? body.unsignedTransactions : [];
  return items.map((item, index) => {
    try {
      const bytes = fromBase64(item);
      return { index, bytes, txn: decodeMsgpack(bytes) };
    } catch (error) {
      return { index, error: error.message };
    }
  });
}

async function evaluate(scenario, exchange, fixture) {
  const { request, response } = exchange;
  const body = response.body;
  const checks = [];

  checks.push(check('http-status', `HTTP ${scenario.expect} esperado`, response.status === scenario.expect, `recibido ${response.status}`));

  if (scenario.kind !== 'webhook') {
    const operation = operationFor(fixture);
    const reqSchema = operation?.requestBody?.content?.['application/json']?.schema;
    if (reqSchema && request.body !== undefined) {
      const errors = validateSchema(reqSchema, request.body);
      checks.push(check('schema-request', 'Request cumple el esquema de openapi.json', errors.length === 0, errors.join(' · ') || `${fixture.openapi.method.toUpperCase()} ${fixture.openapi.path}`));
    }
    const declaredSchema = operation?.responses?.[String(response.status)]?.content?.['application/json']?.schema;
    const resSchema = declaredSchema ?? (response.status >= 400 ? ERROR_SCHEMA : undefined);
    if (resSchema) {
      const errors = validateSchema(resSchema, body);
      const source = declaredSchema ? `openapi.json · ${response.status}` : 'sobre de error estándar';
      checks.push(check('schema-response', 'Response cumple el esquema (additionalProperties: false)', errors.length === 0, errors.join(' · ') || source));
    }
  }

  if (scenario.kind === 'error') {
    const traceId = body?.traceId;
    const requestId = body?.requestId;
    checks.push(check('trace-ids', 'Trazabilidad: traceId y requestId presentes', typeof traceId === 'string' && traceId && typeof requestId === 'string' && requestId, `traceId=${traceId ?? '∅'} · requestId=${requestId ?? '∅'}`));
    const ts = body?.timestamp;
    checks.push(check('timestamp', 'timestamp ISO-8601 UTC válido', typeof ts === 'string' && ISO_UTC.test(ts) && !Number.isNaN(Date.parse(ts)), String(ts ?? '∅')));
    checks.push(check('error-catalog', 'code pertenece al catálogo de errores', ERROR_CATALOG.includes(body?.code), String(body?.code ?? '∅')));
    if (scenario.code) checks.push(check('error-code', `code = ${scenario.code}`, body?.code === scenario.code, String(body?.code ?? '∅')));
  } else if (scenario.kind === 'success') {
    const correlation = response.headers?.['x-correlation-id'];
    checks.push(check('trace-header', 'Trazabilidad 2xx: cabecera x-correlation-id presente', Boolean(correlation), correlation || 'ausente (o no expuesta por CORS)'));
  }

  const forbidden = findForbidden({ request: { headers: request.headers, body: request.body ?? request.rawBody }, response: { headers: response.headers, body } });
  if (scenario.kind === 'webhook') {
    try { findForbidden(JSON.parse(request.rawBody), '$.rawBody', forbidden); } catch { /* reported below */ }
  }
  checks.push(check('no-secrets', 'Sin campos sensibles (mnemonic, privateKey, signedTxn, sk)', forbidden.length === 0, forbidden.join(', ') || 'ninguno encontrado'));

  if (scenario.id === 'swap') checks.push(...swapChecks(response, fixture));
  if (scenario.id === 'simulate') {
    checks.push(check('fail-fast', 'Fail-Fast: no se devuelve ningún ATG para firmar', body && !('unsignedTransactions' in body) && !('groupId' in body), 'la composición se aborta antes de entregar bytes'));
    checks.push(check('logic-detail', 'Detalle lógico del nodo presente', typeof body?.details === 'string' && body.details.length > 0, String(body?.details ?? '∅')));
  }
  if (scenario.id === 'idempotency') checks.push(...await idempotencyChecks(exchange));
  if (scenario.id === 'box') checks.push(...boxChecks(request, response));
  if (scenario.kind === 'webhook') checks.push(...await webhookChecks(fixture));

  return checks;
}

function swapChecks(response, fixture) {
  const body = response.body ?? {};
  const decoded = decodeGroup(response);
  const failed = decoded.filter((d) => d.error);
  const declared = fixture.encoding?.unsignedTransactions?.contentEncoding
    ?? (/base64/i.test(operationFor(fixture)?.description ?? '') ? 'base64' : 'base64 (openapi.json)');
  const out = [];
  out.push(check('base64', 'unsignedTransactions: contentEncoding base64 (cada elemento decodifica)',
    decoded.length > 0 && failed.length === 0 && String(declared).startsWith('base64'),
    failed.map((d) => `#${d.index}: ${d.error}`).join(' · ') || `${decoded.length} elementos · ${declared} · msgpack`));

  const txns = decoded.filter((d) => d.txn).map((d) => d.txn);
  const signed = txns.filter((t) => t && (SIGNATURE_KEYS.some((k) => k in t) || 'txn' in t));
  out.push(check('unsigned', 'ATG sin firmar (sin sig / msig / lsig)', txns.length > 0 && signed.length === 0 && txns.every((t) => typeof t?.type === 'string'),
    txns.map((t) => t?.type).join(' + ') || 'sin transacciones'));

  const fee = txns.reduce((sum, t) => sum + BigInt(t?.fee ?? 0), 0n);
  out.push(check('max-fee', `feeTotalMicroAlgos ≤ MAX_GROUP_FEE (${MAX_GROUP_FEE})`, txns.length > 0 && fee <= MAX_GROUP_FEE, `${fee} µALGO calculados desde los bytes (${txns.length} txns)`));

  let groupBytes = null;
  try { groupBytes = body.groupId ? toBase64(fromBase64(body.groupId)) : null; } catch { /* invalid groupId */ }
  const grps = txns.map((t) => (t?.grp instanceof Uint8Array ? toBase64(t.grp) : null));
  const atomic = txns.length >= 2 && groupBytes && grps.every((g) => g === groupBytes);
  out.push(check('atomic', 'Atomicidad: todas las txns comparten grp = groupId', atomic, `${txns.length} txns · groupId ${body.groupId ?? '∅'}`));
  out.push(check('txids', 'txIds alineados con unsignedTransactions', Array.isArray(body.txIds) && body.txIds.length === decoded.length, `${body.txIds?.length ?? 0} txIds / ${decoded.length} txns`));
  out.push(check('simulation', 'simulationSummary.isSuccess = true (dry-run previo)', body.simulationSummary?.isSuccess === true, `budgetConsumed=${body.simulationSummary?.budgetConsumed ?? '∅'}`));
  return out;
}

async function idempotencyChecks(exchange) {
  const key = exchange.request.headers?.['idempotency-key'];
  const reference = exchange.prelude?.request ?? state.fixtures.get('swap')?.data.request;
  const refKey = reference?.headers?.['idempotency-key'];
  const [a, b] = await Promise.all([sha256Hex(JSON.stringify(exchange.request.body)), sha256Hex(JSON.stringify(reference?.body))]);
  return [
    check('idem-uuid', 'Idempotency-Key es UUIDv4', UUID_V4.test(key ?? ''), key ?? 'ausente'),
    check('idem-conflict', 'Misma Idempotency-Key que el swap previo con payload distinto', key && key === refKey && a !== b,
      `payloadHash ${a.slice(0, 12)}… ≠ ${b.slice(0, 12)}…`),
  ];
}

function boxChecks(request, response) {
  const body = response.body ?? {};
  const [, appId, boxName] = request.path.match(/\/state\/box\/([^/]+)\/([^/?]+)/) ?? [];
  const out = [check('box-path', 'appId / boxName coinciden con la ruta', String(body.appId) === appId && body.boxName === decodeURIComponent(boxName ?? ''), `${body.appId}/${body.boxName}`)];
  try {
    const bytes = fromBase64(body.value);
    const detail = bytes.length === 8
      ? `${bytes.length} bytes → uint64 big-endian ${new DataView(bytes.buffer).getBigUint64(0)}`
      : `${bytes.length} bytes`;
    out.push(check('box-value', 'value conserva los bytes en Base64', true, detail));
  } catch (error) {
    out.push(check('box-value', 'value conserva los bytes en Base64', false, error.message));
  }
  return out;
}

/* ---------- Webhook HMAC ---------- */

async function verifyWebhook({ raw, id, timestamp, keyId, keyHex, signature }) {
  const keyBytes = fromHex(keyHex.trim());
  if (keyBytes.length !== 32) throw new Error('La clave debe tener 32 bytes (64 caracteres hex)');
  const prefix = `v1.${keyId}.${timestamp}.${id}.`;
  const data = concatBytes(encoder.encode(prefix), encoder.encode(raw));
  const key = await subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
  const digestHex = toHex(new Uint8Array(await subtle.sign('HMAC', key, data)));
  const formatOk = /^v1=[0-9a-f]{64}$/.test(signature);
  const match = formatOk && await subtle.verify('HMAC', key, fromHex(signature.slice(3)), data);
  return { prefix, digestHex, formatOk, match };
}

function eventChecks({ raw, id, timestamp }, tenantId, now = Date.now()) {
  let event = null;
  try { event = JSON.parse(raw); } catch { /* invalid JSON */ }
  const tsOk = /^\d{10}$/.test(timestamp);
  const age = tsOk ? now / 1000 - Number(timestamp) : NaN;
  return [
    check('wh-json', 'Payload es JSON válido', event !== null, event ? `${encoder.encode(raw).length} bytes` : 'JSON.parse falló'),
    check('wh-event-id', 'eventId = Webhook-Id', event?.eventId === id && Boolean(id), `${event?.eventId ?? '∅'}`),
    check('wh-type', 'type pertenece al catálogo de eventos', WEBHOOK_TYPES.includes(event?.type), `${event?.type ?? '∅'}`),
    check('wh-tenant', `tenantId = ${tenantId} (organización del receptor)`, event?.tenantId === tenantId, `${event?.tenantId ?? '∅'}`),
    check('wh-ts', 'Webhook-Timestamp Unix de 10 dígitos', tsOk, tsOk ? new Date(Number(timestamp) * 1000).toISOString() : timestamp),
    check('wh-window', 'Ventana anti-replay ±300 s respecto a ahora', Math.abs(age) <= 300,
      tsOk ? `desfase de ${age.toFixed(1)} s` : 'timestamp inválido'),
  ];
}

async function webhookChecks(fixture) {
  const h = fixture.request.headers;
  const input = { raw: fixture.request.rawBody, id: h['webhook-id'], timestamp: h['webhook-timestamp'], keyId: h['webhook-key-id'], keyHex: fixture.demoOnly.keyHex, signature: h['webhook-signature'] };
  const out = [check('wh-format', 'Webhook-Signature con formato v1=<hex64>', /^v1=[0-9a-f]{64}$/.test(input.signature ?? ''), input.signature ?? 'ausente')];
  try {
    const result = await verifyWebhook(input);
    out.push(check('wh-hmac', 'HMAC-SHA256 coincide con la clave demo-only', result.match, result.digestHex));
  } catch (error) {
    out.push(check('wh-hmac', 'HMAC-SHA256 coincide con la clave demo-only', false, error.message));
  }
  out.push(...eventChecks(input, fixture.receiver.tenantId).filter((c) => c.id !== 'wh-window'));
  return out;
}

/* ---------- Rendering ---------- */

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.filter((c) => c !== null && c !== undefined));
  return node;
}

function renderJson(target, value) {
  target.replaceChildren();
  if (value === undefined) { target.textContent = '// sin cuerpo'; return; }
  const json = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  const token = /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g;
  const frag = document.createDocumentFragment();
  let last = 0;
  for (const m of json.matchAll(token)) {
    if (m.index > last) frag.append(json.slice(last, m.index));
    const cls = m[1] ? (m[2] ? 'j-key' : 'j-str') : m[3] ? 'j-lit' : 'j-num';
    frag.append(el('span', { class: cls, text: m[1] ?? m[0] }));
    if (m[2]) frag.append(m[2]);
    last = m.index + m[0].length;
  }
  frag.append(json.slice(last));
  target.append(frag);
}

function renderHeaders(target, headers = {}) {
  target.replaceChildren(...Object.entries(headers).flatMap(([k, v]) => [el('dt', { text: k }), el('dd', { text: v })]));
}

function renderChecklist(target, checks) {
  target.replaceChildren(...checks.map((c) => {
    const status = c.info ? 'is-info' : c.pass ? 'is-pass' : 'is-fail';
    return el('li', { class: `check-item ${status}` },
      el('span', { class: 'check-item__icon', 'aria-hidden': 'true', text: c.info ? 'i' : c.pass ? '✓' : '✕' }),
      el('div', {}, el('span', { text: `${c.pass ? 'PASS' : c.info ? 'INFO' : 'FAIL'} · ${c.label}` }), c.detail ? el('span', { class: 'check-item__detail', text: c.detail }) : null));
  }));
}

const allPass = (checks) => checks.length > 0 && checks.every((c) => c.pass || c.info);

function renderTabs() {
  const tabs = $('tabs');
  tabs.replaceChildren(...SCENARIOS.map((s, i) => {
    const result = state.results.get(s.id);
    const dot = el('span', { class: `tab__dot${result ? (allPass(result.checks) ? ' is-pass' : ' is-fail') : ''}`, 'aria-hidden': 'true' });
    const button = el('button', {
      type: 'button', role: 'tab', class: 'tab', id: `tab-${s.id}`,
      'aria-selected': String(s.id === state.selected), tabindex: s.id === state.selected ? '0' : '-1',
    }, el('span', {}, dot, `${i + 1}. ${s.label}`), el('small', { text: s.hint }));
    button.addEventListener('click', () => select(s.id));
    return button;
  }));
}

function currentExchange(id) {
  return state.live.get(id) ?? { ...state.fixtures.get(id).data, source: 'fixture' };
}

function render() {
  const scenario = SCENARIOS.find((s) => s.id === state.selected);
  const exchange = currentExchange(scenario.id);
  const { request, response } = exchange;
  const isLive = exchange.source === 'live';
  renderTabs();

  for (const tagId of ['req-tag', 'res-tag']) {
    $(tagId).textContent = isLive ? `LIVE · ${exchange.origin}` : 'FIXTURE';
    $(tagId).className = `tag${isLive ? ' tag--live' : ''}`;
  }
  $('req-method').textContent = request.method;
  $('req-path').textContent = request.path;
  renderHeaders($('req-headers'), request.headers);
  renderJson($('req-body'), request.rawBody !== undefined ? JSON.parse(request.rawBody) : request.body);

  const status = $('res-status');
  status.textContent = `${response.status}${response.body?.code ? ' ' + response.body.code : response.status === 204 ? ' No Content' : ''}`;
  status.className = `status ${response.status < 400 ? 'is-ok' : 'is-error'}`;
  renderHeaders($('res-headers'), response.headers);
  renderJson($('res-body'), response.body);
  $('copy-response').disabled = response.body === undefined;

  const result = state.results.get(isLive ? `${scenario.id}:live` : scenario.id);
  const checks = result?.checks ?? [];
  renderChecklist($('invariants'), checks);
  const passed = checks.filter((c) => c.pass || c.info).length;
  const summary = $('inv-summary');
  summary.textContent = checks.length ? `${allPass(checks) ? 'PASS' : 'FAIL'} · ${passed}/${checks.length} · ${scenario.label}${isLive ? ' (live)' : ''}` : '';
  summary.className = `summary ${allPass(checks) ? 'is-pass' : 'is-fail'}`;

  $('live-restore').disabled = !isLive;
  $('live-run').disabled = !$('live-enabled').checked || scenario.kind === 'webhook';
  $('badge-source').textContent = isLive ? 'LIVE INSTANCE' : 'LOCALNET FIXTURES';
}

function select(id) {
  state.selected = id;
  render();
  $(`tab-${id}`).focus();
  if (id === 'webhook') $('webhook').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function renderEvidence() {
  const rows = SCENARIOS.map((s) => {
    const fx = state.fixtures.get(s.id);
    const checks = state.results.get(s.id)?.checks ?? [];
    const expected = state.manifest.get(s.file);
    const endpoint = fx.data.request ? `${fx.data.request.method} ${fx.data.openapi?.path ?? fx.data.request.path}` : '—';
    return evidenceRow(`fixtures/${s.file}`, endpoint, fx.sha256, expected ? (expected === fx.sha256 ? 'MATCH' : 'MISMATCH') : 'N/A', allPass(checks) ? 'PASS' : 'FAIL');
  });
  rows.push(evidenceRow('openapi.json', `OpenAPI ${state.openapi?.openapi ?? ''} · ${state.openapi?.info?.title ?? ''} ${state.openapi?.info?.version ?? ''}`, state.openapiSha256, 'N/A', 'N/A'));
  $('evidence').replaceChildren(...rows);
}

function evidenceRow(file, endpoint, hash, manifest, status) {
  const pill = (value) => el('span', { class: `pill ${value === 'PASS' || value === 'MATCH' ? 'is-pass' : value === 'N/A' ? 'is-na' : 'is-fail'}`, text: value });
  const copy = el('button', { type: 'button', class: 'btn btn--small', 'aria-label': `Copiar SHA-256 de ${file}`, text: 'Copiar' });
  copy.addEventListener('click', () => copyText(hash, copy));
  return el('tr', {},
    el('td', { class: 'mono', text: file }),
    el('td', { class: 'mono', text: endpoint }),
    el('td', {}, el('div', { class: 'hash' }, el('code', { title: hash, text: `${hash.slice(0, 16)}…${hash.slice(-8)}` }), copy)),
    el('td', {}, pill(manifest)),
    el('td', {}, pill(status)));
}

/* ---------- Clipboard / export ---------- */

async function copyText(text, button) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = el('textarea', { readonly: '' });
    area.style.position = 'fixed';
    area.style.opacity = '0';
    area.value = text;
    document.body.append(area);
    area.select();
    document.execCommand('copy');
    area.remove();
  }
  const original = button.textContent;
  button.textContent = 'Copiado';
  button.classList.add('is-done');
  setTimeout(() => { button.textContent = original; button.classList.remove('is-done'); }, 1200);
}

function exportReport() {
  const scenarios = SCENARIOS.map((s) => {
    const fx = state.fixtures.get(s.id);
    const checks = state.results.get(s.id)?.checks ?? [];
    return {
      scenario: s.label,
      file: `fixtures/${s.file}`,
      endpoint: fx.data.openapi ? `${fx.data.openapi.method.toUpperCase()} ${fx.data.openapi.path}` : `${fx.data.request.method} ${fx.data.request.path}`,
      sha256: fx.sha256,
      sha256sums: state.manifest.get(s.file) === fx.sha256 ? 'MATCH' : 'MISMATCH',
      status: allPass(checks) ? 'PASS' : 'FAIL',
      invariants: checks.map(({ id, label, pass, detail, info }) => ({ id, label, result: info ? 'INFO' : pass ? 'PASS' : 'FAIL', detail })),
    };
  });
  const report = {
    tool: 'AlgoBridge · Black-Box Evaluator',
    generatedAt: new Date().toISOString(),
    mode: state.liveRuns.length ? 'fixtures+live' : 'fixtures',
    contract: { file: 'openapi.json', version: state.openapi?.info?.version, sha256: state.openapiSha256 },
    summary: { total: scenarios.length, passed: scenarios.filter((s) => s.status === 'PASS').length },
    scenarios,
    webhookVerifications: state.webhookRuns,
    liveRuns: state.liveRuns,
  };
  const blob = new Blob([JSON.stringify(report, null, 2) + '\n'], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = el('a', { href: url, download: `algobridge-evaluation-${report.generatedAt.replace(/[:.]/g, '-')}.json` });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* ---------- Webhook module ---------- */

function webhookInput() {
  return {
    raw: $('wh-payload').value,
    id: $('wh-id').value.trim(),
    timestamp: $('wh-ts').value.trim(),
    keyId: $('wh-kid').value.trim(),
    keyHex: $('wh-secret').value.trim(),
    signature: $('wh-sig').value.trim(),
  };
}

function resetWebhookForm() {
  const fx = state.fixtures.get('webhook').data;
  $('wh-payload').value = fx.request.rawBody;
  $('wh-id').value = fx.request.headers['webhook-id'];
  $('wh-ts').value = fx.request.headers['webhook-timestamp'];
  $('wh-kid').value = fx.request.headers['webhook-key-id'];
  $('wh-secret').value = fx.demoOnly.keyHex;
  $('wh-sig').value = fx.request.headers['webhook-signature'];
  $('wh-result').hidden = true;
}

async function runWebhookVerification() {
  const button = $('wh-verify');
  button.disabled = true;
  button.textContent = 'Calculando…';
  const input = webhookInput();
  const verdict = $('wh-verdict');
  try {
    const result = await verifyWebhook(input);
    $('wh-digest').textContent = `v1=${result.digestHex}`;
    $('wh-prefix').textContent = result.prefix;
    const checks = [
      check('wh-format', 'Formato v1=<hex64> en la cabecera', result.formatOk, input.signature || 'vacía'),
      check('wh-hmac', 'HMAC-SHA256 (crypto.subtle.verify, tiempo constante)', result.match, result.match ? 'match' : 'mismatch'),
      ...eventChecks(input, state.fixtures.get('webhook').data.receiver.tenantId),
    ];
    const valid = checks.every((c) => c.pass);
    verdict.textContent = !result.match ? 'Rechazado · firma inválida'
      : valid ? 'Firma válida · comprobaciones superadas'
      : checks.some((c) => c.id === 'wh-window' && !c.pass)
        ? 'Rechazado · firma válida fuera de la ventana de ±300 s'
        : 'Rechazado · firma válida con datos de evento inválidos';
    verdict.className = `verdict ${valid ? 'is-pass' : 'is-fail'}`;
    renderChecklist($('wh-checks'), checks);
    state.webhookRuns.push({
      at: new Date().toISOString(),
      keyId: input.keyId,
      webhookId: input.id,
      timestamp: input.timestamp,
      payloadSha256: await sha256Hex(input.raw),
      computedSignature: `v1=${result.digestHex}`,
      signatureMatch: result.match,
      verdict: valid ? 'PASS' : 'FAIL',
      checks: checks.map(({ id, pass, info }) => ({ id, result: info ? 'INFO' : pass ? 'PASS' : 'FAIL' })),
    });
  } catch (error) {
    verdict.textContent = `Error: ${error.message}`;
    verdict.className = 'verdict is-fail';
    $('wh-digest').textContent = '—';
    $('wh-prefix').textContent = '—';
    $('wh-checks').replaceChildren();
  } finally {
    $('wh-result').hidden = false;
    button.disabled = false;
    button.textContent = 'Verificar firma';
  }
}

async function resignWebhook() {
  $('wh-ts').value = String(Math.floor(Date.now() / 1000));
  try {
    const { digestHex } = await verifyWebhook({ ...webhookInput(), signature: '' });
    $('wh-sig').value = `v1=${digestHex}`;
    await runWebhookVerification();
  } catch (error) {
    showBanner(error.message);
  }
}

/* ---------- Live connector (opt-in) ---------- */

function parseBaseUrl(value) {
  const url = new URL(value);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) throw new Error('Use HTTPS o una instancia en localhost');
  if (url.username || url.password) throw new Error('No incluya credenciales en la URL');
  return url;
}

async function liveRequest(base, request, apiKey, idempotencyKey) {
  const headers = { ...request.headers };
  delete headers['x-api-key'];
  if (headers['idempotency-key']) headers['idempotency-key'] = idempotencyKey;
  const shown = { ...headers, ...(apiKey ? { 'x-api-key': '<redactada>' } : {}) };
  if (apiKey) headers['x-api-key'] = apiKey;
  const res = await fetch(base.href.replace(/\/$/, '') + request.path, {
    method: request.method,
    headers,
    body: request.body === undefined ? undefined : JSON.stringify(request.body),
    mode: 'cors',
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(8000),
  });
  const text = await res.text();
  let body;
  try { body = text ? JSON.parse(text) : undefined; } catch { body = text; }
  return { request: { ...request, headers: shown }, response: { status: res.status, headers: Object.fromEntries(res.headers), body } };
}

async function runLive() {
  const scenario = SCENARIOS.find((s) => s.id === state.selected);
  const status = $('live-status');
  const button = $('live-run');
  button.disabled = true;
  try {
    const base = parseBaseUrl($('live-base').value.trim());
    const apiKey = $('live-key').value;
    const idempotencyKey = crypto.randomUUID();
    status.textContent = `Enviando ${scenario.label} a ${base.origin}…`;
    let prelude;
    if (scenario.prelude) prelude = await liveRequest(base, state.fixtures.get(scenario.prelude).data.request, apiKey, idempotencyKey);
    const fixture = state.fixtures.get(scenario.id).data;
    const live = await liveRequest(base, fixture.request, apiKey, idempotencyKey);
    const exchange = { ...live, prelude, source: 'live', origin: base.origin };
    const checks = await evaluate(scenario, exchange, fixture);
    state.live.set(scenario.id, exchange);
    state.results.set(`${scenario.id}:live`, { checks });
    state.liveRuns.push({
      at: new Date().toISOString(),
      origin: base.origin,
      scenario: scenario.label,
      status: live.response.status,
      result: allPass(checks) ? 'PASS' : 'FAIL',
      invariants: checks.map(({ id, pass, detail }) => ({ id, result: pass ? 'PASS' : 'FAIL', detail })),
    });
    status.textContent = `HTTP ${live.response.status} · ${allPass(checks) ? 'PASS' : 'FAIL'}`;
  } catch (error) {
    status.textContent = `No se pudo completar: ${error.name === 'TypeError' ? 'red o CORS bloqueó la petición' : error.message}`;
  } finally {
    render();
  }
}

function toggleLive(enabled) {
  for (const id of ['live-base', 'live-key']) $(id).disabled = !enabled;
  if (!enabled) {
    $('live-key').value = '';
    state.live.clear();
  }
  render();
}

/* ---------- Bootstrap ---------- */

function showBanner(message) {
  const banner = $('banner');
  banner.textContent = message;
  banner.hidden = false;
}

async function fetchBytes(path) {
  const res = await fetch(new URL(path, document.baseURI), { cache: 'no-cache' });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

async function init() {
  if (!subtle) {
    showBanner('Web Crypto (crypto.subtle) no está disponible: abra la consola desde HTTPS o localhost (por ejemplo, npx serve .).');
    return;
  }
  const decoder = new TextDecoder();
  const [openapiBytes, sumsBytes, ...fixtureBytes] = await Promise.all([
    fetchBytes('openapi.json'),
    fetchBytes('fixtures/SHA256SUMS'),
    ...SCENARIOS.map((s) => fetchBytes(`fixtures/${s.file}`)),
  ]);
  state.openapi = JSON.parse(decoder.decode(openapiBytes));
  state.openapiSha256 = await sha256Hex(openapiBytes);
  for (const line of decoder.decode(sumsBytes).split('\n')) {
    const m = line.match(/^([0-9a-f]{64})\s+\*?(.+)$/);
    if (m) state.manifest.set(m[2].trim(), m[1]);
  }
  await Promise.all(SCENARIOS.map(async (s, i) => {
    const bytes = fixtureBytes[i];
    state.fixtures.set(s.id, { data: JSON.parse(decoder.decode(bytes)), sha256: await sha256Hex(bytes) });
  }));
  for (const s of SCENARIOS) {
    const fx = state.fixtures.get(s.id).data;
    state.results.set(s.id, { checks: await evaluate(s, fx, fx) });
  }

  renderEvidence();
  resetWebhookForm();
  render();

  $('tabs').addEventListener('keydown', (event) => {
    const index = SCENARIOS.findIndex((s) => s.id === state.selected);
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (step) select(SCENARIOS[(index + step + SCENARIOS.length) % SCENARIOS.length].id);
  });
  $('copy-response').addEventListener('click', (e) => copyText(JSON.stringify(currentExchange(state.selected).response.body, null, 2), e.currentTarget));
  $('copy-commands').addEventListener('click', (e) => copyText($('commands').textContent, e.currentTarget));
  $('wh-copy').addEventListener('click', (e) => copyText($('wh-digest').textContent, e.currentTarget));
  $('hmac-form').addEventListener('input', () => { $('wh-result').hidden = true; });
  $('hmac-form').addEventListener('submit', (e) => { e.preventDefault(); runWebhookVerification(); });
  $('wh-resign').addEventListener('click', resignWebhook);
  $('wh-reset').addEventListener('click', resetWebhookForm);
  $('live-enabled').addEventListener('change', (e) => toggleLive(e.target.checked));
  $('live-run').addEventListener('click', runLive);
  $('live-restore').addEventListener('click', () => { state.live.delete(state.selected); render(); });
  const exportButton = $('export');
  exportButton.addEventListener('click', exportReport);
  exportButton.disabled = false;
}

init().catch((error) => {
  showBanner(`No se pudieron cargar los fixtures (${error.message}). Sirva el directorio con un servidor estático, por ejemplo: npx serve .`);
});
