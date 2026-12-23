import { PUBLIC_ORIGIN } from './origin.js';

const ALLOWED_HOSTS = [
  /(^|\.)fcm\.googleapis\.com$/,
  /(^|\.)push\.services\.mozilla\.com$/,
  /(^|\.)push\.apple\.com$/,
  /(^|\.)notify\.windows\.com$/,
  /(^|\.)push\.microsoft\.com$/,
];

const enc = new TextEncoder();
const ready = new WeakSet();

export function b64urlToBytes(s) {
  const pad = '='.repeat((4 - (s.length % 4)) % 4);
  const bin = atob((s + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function bytesToB64url(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = '';
  for (let i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function endpointAllowed(endpoint) {
  try {
    const u = new URL(endpoint);
    return u.protocol === 'https:' && !u.username && !u.password && endpoint.length <= 700 && ALLOWED_HOSTS.some((re) => re.test(u.hostname));
  } catch {
    return false;
  }
}

export async function ensurePushTables(db) {
  if (ready.has(db)) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS push_subscriptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL REFERENCES users(username),
      endpoint TEXT NOT NULL UNIQUE,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      ua TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      last_ok_at INTEGER
    )`),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_push_user ON push_subscriptions (username)'),
    db.prepare('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)'),
  ]);
  ready.add(db);
}

function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

async function hkdf(salt, ikm, info, length) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
}

export async function encryptPayload(payload, uaPublic, authSecret, overrides = {}) {
  const salt = overrides.salt || crypto.getRandomValues(new Uint8Array(16));
  const asPair = overrides.asKeyPair || (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']));
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', asPair.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, asPair.privateKey, 256));
  const ikm = await hkdf(authSecret, shared, concat(enc.encode('WebPush: info\0'), uaPublic, asPublic), 32);
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const aes = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const plain = concat(typeof payload === 'string' ? enc.encode(payload) : payload, new Uint8Array([2]));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aes, plain));
  const header = new Uint8Array(21 + asPublic.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096, false);
  header[20] = asPublic.length;
  header.set(asPublic, 21);
  return concat(header, cipher);
}

export async function loadVapid(env) {
  if (env.VAPID_PRIVATE_JWK && env.VAPID_PUBLIC_KEY) return { jwk: JSON.parse(env.VAPID_PRIVATE_JWK), publicKey: env.VAPID_PUBLIC_KEY };
  await ensurePushTables(env.DB);
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'vapid'").first();
  if (row) return JSON.parse(row.value);
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  const publicKey = bytesToB64url(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)));
  const value = { jwk: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d }, publicKey };
  await env.DB.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('vapid', ?)").bind(JSON.stringify(value)).run();
  const stored = await env.DB.prepare("SELECT value FROM settings WHERE key = 'vapid'").first();
  return JSON.parse(stored.value);
}

export async function vapidAuthorization(vapid, endpoint) {
  const header = bytesToB64url(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const body = bytesToB64url(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: PUBLIC_ORIGIN })));
  const key = await crypto.subtle.importKey('jwk', vapid.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(`${header}.${body}`)));
  return `vapid t=${header}.${body}.${bytesToB64url(sig)}, k=${vapid.publicKey}`;
}

export async function sendPush(vapid, sub, message, { topic, ttl = 86400, urgency = 'normal' } = {}) {
  const body = await encryptPayload(JSON.stringify(message), b64urlToBytes(sub.p256dh), b64urlToBytes(sub.auth));
  const headers = {
    'content-type': 'application/octet-stream',
    'content-encoding': 'aes128gcm',
    ttl: String(ttl),
    urgency,
    authorization: await vapidAuthorization(vapid, sub.endpoint),
  };
  if (topic) headers.topic = topic.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32);
  const res = await fetch(sub.endpoint, { method: 'POST', headers, body });
  return res.status;
}

export const DEFAULT_PREFS = { posts: true, likes: true, comments: true };

export async function getPrefs(db, username) {
  await ensurePushTables(db);
  const row = await db.prepare('SELECT value FROM settings WHERE key = ?').bind(`prefs:${username}`).first();
  try { return { ...DEFAULT_PREFS, ...JSON.parse(row?.value || '{}') }; } catch { return { ...DEFAULT_PREFS }; }
}

export async function setPrefs(db, username, patch) {
  const next = { ...(await getPrefs(db, username)) };
  for (const key of Object.keys(DEFAULT_PREFS)) if (typeof patch?.[key] === 'boolean') next[key] = patch[key];
  await db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').bind(`prefs:${username}`, JSON.stringify(next)).run();
  return next;
}

export async function notifyUsers(env, usernames, message, { pref, topic, ttl } = {}) {
  if (!usernames.length) return { sent: 0, removed: 0 };
  await ensurePushTables(env.DB);
  const marks = usernames.map(() => '?').join(',');
  const subs = (await env.DB.prepare(`SELECT id, username, endpoint, p256dh, auth FROM push_subscriptions WHERE username IN (${marks})`).bind(...usernames).all()).results;
  if (!subs.length) return { sent: 0, removed: 0 };
  const wanted = [];
  const prefCache = new Map();
  for (const s of subs) {
    if (pref) {
      if (!prefCache.has(s.username)) prefCache.set(s.username, await getPrefs(env.DB, s.username));
      if (prefCache.get(s.username)[pref] === false) continue;
    }
    wanted.push(s);
  }
  if (!wanted.length) return { sent: 0, removed: 0 };
  const vapid = await loadVapid(env);
  const ok = [];
  const dead = [];
  await Promise.all(wanted.map(async (s) => {
    try {
      const status = await sendPush(vapid, s, message, { topic, ttl });
      if (status >= 200 && status < 300) ok.push(s.id);
      else if (status === 404 || status === 410) dead.push(s.id);
    } catch {
      return;
    }
  }));
  if (dead.length) await env.DB.prepare(`DELETE FROM push_subscriptions WHERE id IN (${dead.map(() => '?').join(',')})`).bind(...dead).run();
  if (ok.length) await env.DB.prepare(`UPDATE push_subscriptions SET last_ok_at = ? WHERE id IN (${ok.map(() => '?').join(',')})`).bind(Date.now(), ...ok).run();
  return { sent: ok.length, removed: dead.length };
}

export async function otherMembersWithSubscriptions(db, except) {
  await ensurePushTables(db);
  const { results } = await db.prepare('SELECT DISTINCT username FROM push_subscriptions WHERE username != ?').bind(except).all();
  return results.map((r) => r.username);
}

export function runInBackground(waitUntil, promise) {
  const guarded = promise.catch((err) => console.error('ourphoto push error:', err && err.message));
  if (typeof waitUntil === 'function') waitUntil(guarded);
  return guarded;
}
