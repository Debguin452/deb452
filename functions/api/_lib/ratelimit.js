// Shared rate limiter for every endpoint — a global cap (per IP, across the
// whole API) plus a per-endpoint cap, backed by a free Cloudflare KV
// namespace (binding: RATE_LIMIT). Fixed-window counters: one KV read + one
// write per request — cheap, no Durable Objects needed.

function clientKey(request) {
  return request.headers.get('cf-connecting-ip') || 'unknown';
}

async function hit(env, key, limit, windowSeconds) {
  const bucket = Math.floor(Date.now() / 1000 / windowSeconds);
  const kvKey = `${key}:${bucket}`;
  try {
    const current = parseInt((await env.RATE_LIMIT.get(kvKey)) || '0', 10);
    if (current >= limit) return { allowed: false };
    await env.RATE_LIMIT.put(kvKey, String(current + 1), { expirationTtl: windowSeconds + 5 });
    return { allowed: true };
  } catch {
    // KV read/write failing — most likely the free tier's daily write quota
    // (1,000/day) got used up. Fail OPEN: skip this one rate-limit check
    // rather than 500ing the request until the quota resets.
    return { allowed: true };
  }
}

/**
 * Enforces two limits at once:
 *  - a global ceiling shared by ALL endpoints, per IP (protects the whole site)
 *  - a per-endpoint ceiling, per IP (tuned per route below)
 * Returns a Response(429) to short-circuit, or null to continue.
 *
 * The global cap is generous on purpose: a single 300MB video upload is ~200
 * parallel chunk requests in a short burst, which is legitimate traffic, not
 * abuse — it's the per-endpoint caps that do the real work of stopping abuse
 * on sensitive routes like login/register/guestbook.
 */
export async function enforceRateLimit(request, env, { name, limit, windowSeconds }) {
  const ip = clientKey(request);

  const global = await hit(env, `g:${ip}`, 900, 60); // 900 req/min/IP across the whole API
  if (!global.allowed) return tooMany();

  const scoped = await hit(env, `${name}:${ip}`, limit, windowSeconds);
  if (!scoped.allowed) return tooMany();

  return null;
}

function tooMany() {
  return new Response(JSON.stringify({ error: 'rate limited, try again shortly' }), {
    status: 429,
    headers: { 'content-type': 'application/json', 'retry-after': '20' },
  });
}
