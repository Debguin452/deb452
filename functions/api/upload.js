import { enforceRateLimit } from './_lib/ratelimit.js';
import { getUser, json } from './_lib/auth.js';

const MAX_BYTES = 6 * 1024 * 1024; // hard cap per item — keeps D1 rows small & cheap

export async function onRequestPost({ request, env, ctx }) {
  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  // Uploads are the expensive path (storage + bandwidth), so they get their own,
  // stricter-than-default budget on top of the global per-IP ceiling.
  const limited = await enforceRateLimit(request, env, { name: 'upload', limit: 20, windowSeconds: 3600 });
  if (limited) return limited;

  const kind = request.headers.get('x-kind') === 'video' ? 'video' : 'image';
  const mime = request.headers.get('content-type') || (kind === 'video' ? 'video/webm' : 'image/webp');
  const bytes = await request.arrayBuffer();
  if (!bytes.byteLength) return json({ error: 'empty upload' }, { status: 400 });
  if (bytes.byteLength > MAX_BYTES) return json({ error: 'file too large even after compression' }, { status: 413 });

  const createdAt = Date.now();
  const result = await env.DB.prepare(
    'INSERT INTO media (username, kind, mime, bytes, created_at) VALUES (?, ?, ?, ?, ?)'
  ).bind(user, kind, mime, bytes, createdAt).run();

  const id = result.meta.last_row_id;

  // Fire-and-forget notification via ntfy.sh — free, no account, no server to run.
  // ctx.waitUntil lets this finish after the response is already sent.
  if (env.NTFY_TOPIC) {
    ctx.waitUntil(
      fetch(`https://ntfy.sh/${env.NTFY_TOPIC}`, {
        method: 'POST',
        body: `${user} just posted a ${kind}`,
        headers: { Title: 'deb452', Tags: 'camera_flash' },
      }).catch(() => {})
    );
  }

  return json({ id, kind, user, createdAt });
}
