import { clearSessionCookie, json } from '../_lib/auth.js';
import { safe } from '../_lib/safe.js';

export const onRequestPost = safe(async () => {
  return json({ ok: true }, { headers: { 'set-cookie': clearSessionCookie() } });
});
