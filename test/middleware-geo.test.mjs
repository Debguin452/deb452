import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequest } from '../functions/_middleware.js';

function fakeKv() {
  const store = new Map();
  return {
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, value); },
  };
}

function req(country) {
  const request = new Request('https://example.com/', { headers: { 'cf-connecting-ip': '1.2.3.4' } });
  // Real Cloudflare requests carry a read-only `cf` object; Object.defineProperty
  // mirrors that shape closely enough for this test.
  Object.defineProperty(request, 'cf', { value: country ? { country } : {} });
  return request;
}

const next = async () => new Response('ok', { status: 200 });

test('allows a request from the default-allowed country (India)', async () => {
  const res = await onRequest({ request: req('IN'), env: { RATE_LIMIT: fakeKv() }, next });
  assert.equal(res.status, 200);
});

test('blocks a request from outside the allowlist with a 403, not a bare 404', async () => {
  const res = await onRequest({ request: req('US'), env: { RATE_LIMIT: fakeKv() }, next });
  assert.equal(res.status, 403);
});

test('blocks a request with no country info at all (unknown/Tor-style)', async () => {
  const res = await onRequest({ request: req(undefined), env: { RATE_LIMIT: fakeKv() }, next });
  assert.equal(res.status, 403);
});

test('ALLOWED_COUNTRIES env var extends the allowlist without a code change', async () => {
  const env = { RATE_LIMIT: fakeKv(), ALLOWED_COUNTRIES: 'IN, AE , us' };
  assert.equal((await onRequest({ request: req('AE'), env, next })).status, 200);
  assert.equal((await onRequest({ request: req('US'), env, next })).status, 200);
  assert.equal((await onRequest({ request: req('GB'), env, next })).status, 403);
});
