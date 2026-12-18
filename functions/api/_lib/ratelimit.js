// Shared rate limiter for every endpoint — global cap + per-endpoint cap,
// backed by a free Cloudflare KV namespace (binding: RATE_LIMIT).
// Fixed-window counters: cheap (one KV read + one write per request), good enough
// to stop abuse without needing Durable Objects.

function clientKey(request) {
  return request.headers.get('cf-connecting-ip') || 'unknown';
}

async function hit(env, key, limit, windowSeconds) {
  const bucket = Math.floor(Date.now() / 1000 / windowSeconds);
  const kvKey = `${key}:${bucket}`;
  const current = parseInt((await env.RATE_LIMIT.get(kvKey)) || '0', 10);
  if (current >= limit) {
    return { allowed: false, remaining: 0 };
  }
  await env.RATE_LIMIT.put(kvKey, String(current + 1), { expirationTtl: windowSeconds + 5 });
  return { allowed: true, remaining: limit - current - 1 };
}

/**
 * Enforces two limits at once:
 *  - a global ceiling shared by ALL endpoints, per IP (protects the whole site)
 *  - a per-endpoint ceiling, per IP (tunes individual routes, e.g. login vs. read-only GETs)
 * Returns a Response(429) to short-circuit, or null to continue.
 */
export async function enforceRateLimit(request, env, { name, limit, windowSeconds }) {
  const ip = clientKey(request);

  const global = await hit(env, `g:${ip}`, 120, 60); // 120 req/min/IP across the whole API
  if (!global.allowed) return tooMany();

  const scoped = await hit(env, `${name}:${ip}`, limit, windowSeconds);
  if (!scoped.allowed) return tooMany();

  return null;
}

function tooMany() {
  return new Response(JSON.stringify({ error: 'rate limited' }), {
    status: 429,
    headers: { 'content-type': 'application/json', 'retry-after': '30' },
  });
}
