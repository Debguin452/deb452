import { enforceRateLimit } from './_lib/ratelimit.js';
import { getUser, json } from './_lib/auth.js';
import { safe } from './_lib/safe.js';
import { ensurePushTables, endpointAllowed, loadVapid, b64urlToBytes, getPrefs, setPrefs } from './_lib/push.js';

const MAX_SUBSCRIPTIONS = 8;

async function member(request, env, name, limit, windowSeconds) {
  const user = await getUser(request, env);
  if (!user) return { response: json({ error: 'sign in required' }, { status: 401 }) };
  const limited = await enforceRateLimit(request, env, { name, limit, windowSeconds });
  if (limited) return { response: limited };
  await ensurePushTables(env.DB);
  return { user };
}

export const onRequestGet = safe(async ({ request, env }) => {
  const { user, response } = await member(request, env, 'push-state', 120, 60);
  if (response) return response;
  const vapid = await loadVapid(env);
  const endpoint = new URL(request.url).searchParams.get('endpoint');
  const [count, mine, prefs] = await Promise.all([
    env.DB.prepare('SELECT COUNT(*) AS n FROM push_subscriptions WHERE username = ?').bind(user).first(),
    endpoint ? env.DB.prepare('SELECT 1 FROM push_subscriptions WHERE username = ? AND endpoint = ?').bind(user, endpoint).first() : null,
    getPrefs(env.DB, user),
  ]);
  return json({ publicKey: vapid.publicKey, devices: count.n, thisDevice: !!mine, prefs });
});

export const onRequestPost = safe(async ({ request, env }) => {
  const { user, response } = await member(request, env, 'push-subscribe', 20, 3600);
  if (response) return response;
  const body = await request.json().catch(() => null);
  const sub = body?.subscription;
  const endpoint = sub?.endpoint;
  const p256dh = sub?.keys?.p256dh;
  const auth = sub?.keys?.auth;
  if (typeof endpoint !== 'string' || !endpointAllowed(endpoint)) return json({ error: 'unsupported push endpoint' }, { status: 400 });
  if (typeof p256dh !== 'string' || typeof auth !== 'string') return json({ error: 'missing keys' }, { status: 400 });
  let key;
  let secret;
  try { key = b64urlToBytes(p256dh); secret = b64urlToBytes(auth); } catch { return json({ error: 'bad keys' }, { status: 400 }); }
  if (key.length !== 65 || key[0] !== 4 || secret.length !== 16) return json({ error: 'bad keys' }, { status: 400 });

  const known = await env.DB.prepare('SELECT 1 FROM push_subscriptions WHERE endpoint = ?').bind(endpoint).first();
  if (!known) {
    const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM push_subscriptions WHERE username = ?').bind(user).first();
    if (count.n >= MAX_SUBSCRIPTIONS) {
      await env.DB.prepare('DELETE FROM push_subscriptions WHERE id IN (SELECT id FROM push_subscriptions WHERE username = ? ORDER BY COALESCE(last_ok_at, created_at) ASC LIMIT 1)').bind(user).run();
    }
  }
  await env.DB.prepare(
    `INSERT INTO push_subscriptions (username, endpoint, p256dh, auth, ua, created_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (endpoint) DO UPDATE SET username = excluded.username, p256dh = excluded.p256dh, auth = excluded.auth, ua = excluded.ua`
  ).bind(user, endpoint, p256dh, auth, String(body.ua || '').slice(0, 160), Date.now()).run();
  return json({ ok: true });
});

export const onRequestPut = safe(async ({ request, env }) => {
  const { user, response } = await member(request, env, 'push-prefs', 60, 3600);
  if (response) return response;
  const body = await request.json().catch(() => null);
  return json({ prefs: await setPrefs(env.DB, user, body?.prefs) });
});

export const onRequestDelete = safe(async ({ request, env }) => {
  const { user, response } = await member(request, env, 'push-unsubscribe', 60, 3600);
  if (response) return response;
  const body = await request.json().catch(() => null);
  if (typeof body?.endpoint !== 'string') return json({ error: 'endpoint required' }, { status: 400 });
  await env.DB.prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND username = ?').bind(body.endpoint, user).run();
  return json({ ok: true });
});
