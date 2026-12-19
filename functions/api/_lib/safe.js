// Wrap every route with this. Cloudflare shows a bare, unhelpful "Script threw
// exception" page for any uncaught error — this turns that into a normal JSON
// 500 (logged with console.error, visible in the Pages → Functions → Logs tab)
// so failures are debuggable instead of mysterious.
export function safe(handler) {
  return async (ctx) => {
    try {
      assertBindings(ctx.env);
      return await handler(ctx);
    } catch (err) {
      console.error('deb452 error:', err && err.stack ? err.stack : err);
      return new Response(
        JSON.stringify({ error: 'server error', detail: String((err && err.message) || err) }),
        { status: 500, headers: { 'content-type': 'application/json' } }
      );
    }
  };
}

// The single most common cause of a hard crash here: the Cloudflare Pages
// project is missing its D1 binding, KV binding, or secrets. Catch that early
// with a clear message instead of a confusing "cannot read properties of
// undefined" deep inside a query.
function assertBindings(env) {
  const missing = [];
  if (!env.DB) missing.push('D1 binding "DB"');
  if (!env.RATE_LIMIT) missing.push('KV binding "RATE_LIMIT"');
  if (!env.SESSION_SECRET) missing.push('secret "SESSION_SECRET"');
  if (missing.length) {
    throw new Error(`not configured yet — missing: ${missing.join(', ')}. See README "One-time setup".`);
  }
}
