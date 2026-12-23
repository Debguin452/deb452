const STRICT = new Set(['login', 'register', 'guestbook-write', 'invite-link']);
const memory = new Map();

function clientKey(request) {
  return request.headers.get('cf-connecting-ip') || 'unknown';
}

function sweep(now) {
  if (memory.size < 4000) return;
  for (const [k, v] of memory) if (v.expires < now) memory.delete(k);
  if (memory.size > 8000) memory.clear();
}

function hitMemory(key, limit, windowSeconds) {
  const now = Date.now();
  sweep(now);
  const entry = memory.get(key);
  if (!entry || entry.expires < now) {
    memory.set(key, { count: 1, expires: now + windowSeconds * 1000 });
    return true;
  }
  entry.count += 1;
  return entry.count <= limit;
}

async function hitKv(env, key, limit, windowSeconds) {
  const bucket = Math.floor(Date.now() / 1000 / windowSeconds);
  const kvKey = `${key}:${bucket}`;
  try {
    const current = parseInt((await env.RATE_LIMIT.get(kvKey)) || '0', 10);
    if (current >= limit) return false;
    await env.RATE_LIMIT.put(kvKey, String(current + 1), { expirationTtl: Math.max(60, windowSeconds + 5) });
    return true;
  } catch {
    return hitMemory(key, limit, windowSeconds);
  }
}

export async function enforceRateLimit(request, env, { name, limit, windowSeconds }) {
  const key = `${name}:${clientKey(request)}`;
  const useKv = STRICT.has(name) && !!env.RATE_LIMIT;
  const allowed = useKv ? await hitKv(env, key, limit, windowSeconds) : hitMemory(key, limit, windowSeconds);
  if (allowed) return null;
  return new Response(JSON.stringify({ error: 'rate limited, try again shortly' }), {
    status: 429,
    headers: { 'content-type': 'application/json', 'retry-after': '20' },
  });
}

export function resetRateLimits() {
  memory.clear();
}
