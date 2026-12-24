import test from 'node:test';
import assert from 'node:assert/strict';
import { makeD1 } from './d1-mock.mjs';
import { onRequest } from '../functions/_middleware.js';
import { enforceRateLimit, resetRateLimits } from '../functions/api/_lib/ratelimit.js';
import { onRequestPost as loginPost } from '../functions/api/auth/login.js';
import { onRequestPost as registerPost } from '../functions/api/auth/register.js';
import { onRequestGet as inviteGet } from '../functions/api/invite-link.js';
import { createSessionCookie, hashPassword, inviteToken } from '../functions/api/_lib/auth.js';

function countingKv() {
  const store = new Map();
  const log = { gets: 0, puts: 0 };
  return {
    log,
    async get(k) { log.gets += 1; return store.has(k) ? store.get(k) : null; },
    async put(k, v) { log.puts += 1; store.set(k, v); },
  };
}

function inIndia(request) {
  Object.defineProperty(request, 'cf', { value: { country: 'IN' } });
  return request;
}

const next = async () => new Response('ok', { headers: { 'content-type': 'text/html' } });
const jsonNext = async () => new Response('{}', { headers: { 'content-type': 'application/json' } });

test('ordinary API traffic never writes to KV, so the free daily quota is not consumed by scrolling', async () => {
  resetRateLimits();
  const kv = countingKv();
  const env = { RATE_LIMIT: kv };
  const request = new Request('https://x/api/feed', { headers: { 'cf-connecting-ip': '9.9.9.9' } });
  for (let i = 0; i < 200; i++) assert.equal(await enforceRateLimit(request, env, { name: 'media', limit: 600, windowSeconds: 60 }), null);
  assert.equal(kv.log.puts, 0);
  assert.equal(kv.log.gets, 0);
});

test('ordinary routes are still rate limited, in memory', async () => {
  resetRateLimits();
  const request = new Request('https://x/api/feed', { headers: { 'cf-connecting-ip': '8.8.8.8' } });
  let blocked = 0;
  for (let i = 0; i < 15; i++) if (await enforceRateLimit(request, {}, { name: 'love', limit: 10, windowSeconds: 60 })) blocked += 1;
  assert.equal(blocked, 5);
});

test('login stays throttled through KV, and keeps throttling when KV is down', async () => {
  resetRateLimits();
  const db = makeD1();
  const kv = countingKv();
  const env = { DB: db, RATE_LIMIT: kv, SESSION_SECRET: 's' };
  const attempt = () => loginPost({
    request: new Request('https://x/api/auth/login', { method: 'POST', headers: { 'cf-connecting-ip': '7.7.7.7', 'content-type': 'application/json' }, body: JSON.stringify({ username: 'nobody', password: 'wrong-password' }) }),
    env,
  });
  const statuses = [];
  for (let i = 0; i < 10; i++) statuses.push((await attempt()).status);
  assert.equal(statuses.filter((s) => s === 401).length, 8);
  assert.equal(statuses.filter((s) => s === 429).length, 2);
  assert.ok(kv.log.puts > 0, 'login throttling is the one place KV is used');

  resetRateLimits();
  const brokenKv = { async get() { throw new Error('quota'); }, async put() { throw new Error('quota'); } };
  const down = { DB: db, RATE_LIMIT: brokenKv, SESSION_SECRET: 's' };
  const codes = [];
  for (let i = 0; i < 10; i++) {
    codes.push((await loginPost({
      request: new Request('https://x/api/auth/login', { method: 'POST', headers: { 'cf-connecting-ip': '6.6.6.6', 'content-type': 'application/json' }, body: JSON.stringify({ username: 'nobody', password: 'wrong-password' }) }),
      env: down,
    })).status);
  }
  assert.equal(codes.filter((s) => s === 429).length, 2, 'falls back to the in-memory counter instead of failing open');
});

test('cross-site writes to the API are blocked, same-origin and canonical-origin writes pass', async () => {
  const env = {};
  const post = (headers) => inIndia(new Request('https://ourphoto.pages.dev/api/media/1/love', { method: 'POST', headers }));
  assert.equal((await onRequest({ request: post({ origin: 'https://evil.example' }), env, next: jsonNext })).status, 403);
  assert.equal((await onRequest({ request: post({ origin: 'https://ourphoto.pages.dev' }), env, next: jsonNext })).status, 200);
  assert.equal((await onRequest({ request: post({ 'sec-fetch-site': 'same-origin' }), env, next: jsonNext })).status, 200);
  assert.equal((await onRequest({ request: post({ 'sec-fetch-site': 'cross-site' }), env, next: jsonNext })).status, 403);
  assert.equal((await onRequest({ request: post({}), env, next: jsonNext })).status, 403);
  const get = inIndia(new Request('https://ourphoto.pages.dev/api/feed', { headers: { 'sec-fetch-site': 'cross-site' } }));
  assert.equal((await onRequest({ request: get, env, next: jsonNext })).status, 200);
});

test('responses carry security headers and a CSP on HTML', async () => {
  const res = await onRequest({ request: inIndia(new Request('https://ourphoto.pages.dev/')), env: {}, next });
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
  assert.match(res.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.match(res.headers.get('strict-transport-security'), /max-age=/);
  const api = await onRequest({ request: inIndia(new Request('https://ourphoto.pages.dev/api/feed')), env: {}, next: jsonNext });
  assert.equal(api.headers.get('cross-origin-resource-policy'), 'same-origin');
  assert.equal(api.headers.get('content-security-policy'), null);
});

test('404s from the API do not count toward the scanner ban', async () => {
  const kv = countingKv();
  const missing = async () => new Response('nope', { status: 404 });
  for (let i = 0; i < 30; i++) {
    await onRequest({ request: inIndia(new Request('https://ourphoto.pages.dev/api/media/999', { headers: { 'cf-connecting-ip': '5.5.5.5' } })), env: { RATE_LIMIT: kv }, next: missing });
  }
  const after = await onRequest({ request: inIndia(new Request('https://ourphoto.pages.dev/', { headers: { 'cf-connecting-ip': '5.5.5.5' } })), env: { RATE_LIMIT: kv }, next });
  assert.equal(after.status, 200);
});

test('invite links always use the canonical production origin on pages.dev hosts, and carry a derived token rather than the literal invite code', async () => {
  const db = makeD1();
  const env = { DB: db, RATE_LIMIT: countingKv(), SESSION_SECRET: 's', INVITE_CODE: 'hello world' };
  const { hash, salt } = await hashPassword('password123');
  await db.prepare('INSERT INTO users (username, password_hash, password_salt, password_iters, created_at) VALUES (?, ?, ?, 10000, 1)').bind('deb', hash, salt).run();
  const cookie = (await createSessionCookie(env, 'deb')).split(';')[0].split('=')[1];
  const expectedToken = await inviteToken(env);
  assert.match(expectedToken, /^[0-9a-f]{64}$/, 'a long, unguessable hash — not the human-set phrase');
  for (const host of ['deb452.pages.dev', 'preview.ourphoto.pages.dev', 'ourphoto.pages.dev']) {
    const res = await inviteGet({ request: new Request(`https://${host}/api/invite-link`, { headers: { cookie: `session=${cookie}` } }), env });
    const { link } = await res.json();
    assert.equal(link, `https://ourphoto.pages.dev/?invite=${expectedToken}`);
    assert.ok(!link.includes('hello'), 'the literal INVITE_CODE value must never appear in the link');
  }
});

test('registration accepts the derived invite token but rejects the literal INVITE_CODE value', async () => {
  const db = makeD1();
  const env = { DB: db, RATE_LIMIT: countingKv(), SESSION_SECRET: 's', INVITE_CODE: 'hello world' };

  const literal = await registerPost({
    request: new Request('https://ourphoto.pages.dev/api/auth/register', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'nope', password: 'password123', invite: 'hello world' }),
    }),
    env,
  });
  assert.equal(literal.status, 403, 'the raw configured phrase must no longer work as the invite code');

  const token = await inviteToken(env);
  const ok = await registerPost({
    request: new Request('https://ourphoto.pages.dev/api/auth/register', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'newfriend', password: 'password123', invite: token }),
    }),
    env,
  });
  assert.equal(ok.status, 200);
});
