import assert from 'node:assert/strict';

// Exercise the real dispatch handler without reading credentials or reaching Meta.
export async function withAcceptedMetaMessage<T>(run: () => Promise<T>): Promise<T> {
  const phoneId = '123456789';
  const token = 'synthetic-test-meta-token';
  const previousPhone = process.env.META_WHATSAPP_PHONE_NUMBER_ID;
  const previousToken = process.env.META_WHATSAPP_TOKEN;
  const originalFetch = globalThis.fetch;
  let providerCalls = 0;
  process.env.META_WHATSAPP_PHONE_NUMBER_ID = phoneId;
  process.env.META_WHATSAPP_TOKEN = token;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') {
      return originalFetch(input, init);
    }
    assert.equal(url.origin, 'https://graph.facebook.com');
    assert.match(url.pathname, new RegExp(`/v[0-9.]+/${phoneId}/messages$`));
    assert.equal(init?.method, 'POST');
    assert.equal(new Headers(init?.headers).get('Authorization'), `Bearer ${token}`);
    const payload = JSON.parse(String(init?.body));
    assert.equal(payload.messaging_product, 'whatsapp');
    assert.match(payload.to, /^91[6-9]\d{9}$/);
    providerCalls++;
    return Response.json({ messages: [{ id: 'wamid.AUDIT_FIXTURE_ACCEPTED' }] });
  };
  try {
    const result = await run();
    assert.equal(providerCalls, 1, 'The authorized request must reach the Meta adapter once');
    return result;
  } finally {
    globalThis.fetch = originalFetch;
    if (previousPhone === undefined) delete process.env.META_WHATSAPP_PHONE_NUMBER_ID;
    else process.env.META_WHATSAPP_PHONE_NUMBER_ID = previousPhone;
    if (previousToken === undefined) delete process.env.META_WHATSAPP_TOKEN;
    else process.env.META_WHATSAPP_TOKEN = previousToken;
  }
}
