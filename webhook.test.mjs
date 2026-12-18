import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, createHmac } from 'node:crypto';
import { receiveWebhook, verifyWebhook } from './webhook.mjs';

const keys = new Map([['previous', randomBytes(32)], ['current', randomBytes(32)]]);
const raw = Buffer.from('{"type":"confirmed", "eventId":"example", "tenantId":"demo"}');
function headers(id, age = 0, bytes = raw) {
  const ts = String(Math.floor(Date.now() / 1000) - age);
  const mac = createHmac('sha256', keys.get(id)).update('v1.' + id + '.' + ts + '.example.').update(bytes).digest('hex');
  return { 'webhook-id':'example', 'webhook-key-id':id, 'webhook-timestamp':ts, 'webhook-signature':'v1=' + mac };
}
test('rejects altered bytes, timestamps, event IDs and tenant mismatches', () => {
  const h = headers('current');
  assert.throws(() => verifyWebhook(Buffer.concat([raw, Buffer.from(' ')]), h, keys, 'demo'));
  for (const age of [301, -302]) assert.throws(() => verifyWebhook(raw, headers('current', age), keys, 'demo'));
  assert.throws(() => verifyWebhook(raw, {...h,'webhook-id':'other'}, keys, 'demo'));
  assert.throws(() => verifyWebhook(raw, h, keys, 'other'));
});
test('accepts overlapping keys and rejects a retired key', () => {
  const active = new Map(keys);
  for (const id of keys.keys()) verifyWebhook(raw, headers(id), active, 'demo');
  active.delete('previous');
  assert.throws(() => verifyWebhook(raw, headers('previous'), active, 'demo'));
});
test('acknowledges repeated deliveries with one business effect', async () => {
  const seen = new Set();
  let effects = 0;
  const apply = ({tenantId,eventId}) => {
    const id = JSON.stringify([tenantId,eventId]);
    if (!seen.has(id)) { seen.add(id); effects++; }
  };
  for (const id of keys.keys()) assert.equal(await receiveWebhook(raw, headers(id), keys, 'demo', apply), 204);
  assert.equal(effects, 1);
});

test('accepts signed balance transitions without rounding microALGO', () => {
  for (const type of ['balance.low', 'balance.recovered']) {
    const bytes = Buffer.from(JSON.stringify({ type, eventId:'example', tenantId:'demo', asset:'ALGO', available:'9007199254740993' }));
    const event = verifyWebhook(bytes, headers('current', 0, bytes), keys, 'demo');
    assert.equal(BigInt(event.available), 9007199254740993n);
    assert.equal(event.type, type);
  }
});

test('accepts signed ASA balance transitions in base units and rejects invalid asset metadata', () => {
  for (const type of ['balance.low', 'balance.recovered']) {
    const bytes = Buffer.from(JSON.stringify({
      type,
      eventId: 'example',
      tenantId: 'demo',
      asset: '31566704',
      decimals: 6,
      threshold: '1000000',
      available: '18446744073709551615',
      round: '42',
    }));
    const event = verifyWebhook(bytes, headers('current', 0, bytes), keys, 'demo');
    assert.equal(event.asset, '31566704');
    assert.equal(event.decimals, 6);
    assert.equal(BigInt(event.available), 18446744073709551615n);
  }
  for (const bad of [{ asset: '0' }, { asset: 'USDC' }, { asset: '31566704', decimals: 20 }, { asset: '31566704', decimals: 1.5 }]) {
    const bytes = Buffer.from(JSON.stringify({ type: 'balance.low', eventId: 'example', tenantId: 'demo', ...bad }));
    assert.throws(() => verifyWebhook(bytes, headers('current', 0, bytes), keys, 'demo'));
  }
});
