import { ensureSchema } from './schema.js';
import { availableShards } from './shards.js';

export function safe(handler) {
  return async (ctx) => {
    try {
      assertBindings(ctx.env);
      // Heal the primary DB, plus any additional D1 shard bindings
      // configured for media_chunks sharding (see _lib/shards.js) — each
      // shard needs the same tables (media_chunks above all), and each is
      // healed and cached independently so one shard's healthy status can
      // never mask another's need for healing.
      await Promise.all(
        availableShards(ctx.env).map((name) => ensureSchema(ctx.env[name], ctx.env.RATE_LIMIT, name))
      );
      return await handler(ctx);
    } catch (err) {
      console.error('ourphoto error:', err && err.stack ? err.stack : err);
      return new Response(
        JSON.stringify({ error: 'server error', detail: String((err && err.message) || err) }),
        { status: 500, headers: { 'content-type': 'application/json' } }
      );
    }
  };
}

function assertBindings(env) {
  const missing = [];
  if (!env.DB) missing.push('D1 binding "DB"');
  if (!env.RATE_LIMIT) missing.push('KV binding "RATE_LIMIT"');
  if (!env.SESSION_SECRET) missing.push('secret "SESSION_SECRET"');
  if (missing.length) {
    throw new Error(`not configured yet — missing: ${missing.join(', ')}. See README "One-time setup".`);
  }
}
