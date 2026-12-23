import { ensureSchema } from './schema.js';

export function safe(handler) {
  return async (ctx) => {
    try {
      assertBindings(ctx.env);
      await ensureSchema(ctx.env.DB, ctx.env.RATE_LIMIT);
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
