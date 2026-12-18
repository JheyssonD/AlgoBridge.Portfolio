import { createHmac, timingSafeEqual } from 'node:crypto';

// Supply the original bytes, never a re-serialized JSON object.
// Keys are a Map from the trusted key ID to 32 bytes, scoped to one organization.
export function verifyWebhook(raw, headers, keys, tenantId, now = Date.now()) {
  const id = headers['webhook-id'];
  const timestamp = headers['webhook-timestamp'];
  const keyId = headers['webhook-key-id'];
  const signature = headers['webhook-signature'];
  const key = keys.get(keyId);
  if (!Buffer.isBuffer(raw) || raw.length > 65536 ||
      ![id, timestamp, keyId, signature].every(value => typeof value === 'string') ||
      !Buffer.isBuffer(key) || key.length !== 32 ||
      !/^\d{10}$/.test(timestamp) || Math.abs(now / 1000 - Number(timestamp)) > 300 ||
      !/^v1=[0-9a-f]{64}$/.test(signature)) {
    throw new Error('Invalid webhook');
  }
  const expected = createHmac('sha256', key)
    .update(`v1.${keyId}.${timestamp}.${id}.`)
    .update(raw)
    .digest();
  if (!timingSafeEqual(expected, Buffer.from(signature.slice(3), 'hex'))) {
    throw new Error('Invalid signature');
  }
  const event = JSON.parse(raw.toString('utf8'));
  if (!id || event.eventId !== id || event.tenantId !== tenantId ||
      !['confirmed', 'expired', 'balance.low', 'balance.recovered'].includes(event.type)) {
    throw new Error('Unexpected event');
  }
  if (event.type.startsWith('balance.')) {
    const validAsset =
      event.asset === 'ALGO' ||
      (typeof event.asset === 'string' &&
        /^[1-9][0-9]{0,19}$/.test(event.asset) &&
        BigInt(event.asset) <= 18446744073709551615n);
    const validDecimals =
      event.decimals === undefined ||
      (Number.isInteger(event.decimals) && event.decimals >= 0 && event.decimals <= 19);
    if (!validAsset || !validDecimals) {
      throw new Error('Unexpected event');
    }
  }
  return event;
}

export async function receiveWebhook(raw, headers, keys, tenantId, applyOnce) {
  const event = verifyWebhook(raw, headers, keys, tenantId);
  // The receiver owns this atomic operation. A duplicate is still acknowledged.
  await applyOnce({ tenantId, eventId: event.eventId }, event);
  return 204;
}
