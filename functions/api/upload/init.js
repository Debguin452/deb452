import { enforceRateLimit } from '../_lib/ratelimit.js';
import { getUser, json } from '../_lib/auth.js';
import { safe } from '../_lib/safe.js';
import { pickShard } from '../_lib/shards.js';

// 1.5MB keeps each chunk safely under D1's 2,000,000-byte row cap with room
// to spare, while keeping the chunk count (and therefore batch-query count
// on download) reasonable even for a 300MB file (~200 chunks).
const CHUNK_SIZE = 1_500_000;
const MAX_ORIGINAL_BYTES = 320 * 1024 * 1024; // 300MB target + headroom
const MAX_CAPTION = 280;

export const onRequestPost = safe(async ({ request, env }) => {
  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  const limited = await enforceRateLimit(request, env, { name: 'upload-init', limit: 40, windowSeconds: 3600 });
  if (limited) return limited;

  const body = await request.json().catch(() => null);
  const kind = body?.kind === 'video' ? 'video' : body?.kind === 'image' ? 'image' : null;
  const mime = typeof body?.mime === 'string' ? body.mime.slice(0, 100) : '';
  const originalSize = Number(body?.originalSize);
  const caption = typeof body?.caption === 'string' ? body.caption.slice(0, MAX_CAPTION) : '';

  if (!kind || !mime) return json({ error: 'missing kind/mime' }, { status: 400 });
  if (!Number.isFinite(originalSize) || originalSize <= 0) return json({ error: 'missing originalSize' }, { status: 400 });
  if (originalSize > MAX_ORIGINAL_BYTES) return json({ error: 'file too large — 300MB max' }, { status: 413 });

  const chunkCount = Math.max(1, Math.ceil(originalSize / CHUNK_SIZE));
  // Safety valve: keep this well under D1's 50-subrequest-per-invocation
  // ceiling on the Free plan, even when batching reads on download.
  if (chunkCount > 2000) return json({ error: 'file too fragmented, try a smaller file' }, { status: 413 });

  // Picks a fresh shard round-robin — this is what actually spreads new
  // chunk storage across every configured D1 database. See _lib/shards.js.
  const shard = await pickShard(env);

  const createdAt = Date.now();
  const result = await env.DB.prepare(
    `INSERT INTO media (username, kind, mime, caption, original_size, chunk_size, chunk_count, status, created_at, shard)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`
  ).bind(user, kind, mime, caption, originalSize, CHUNK_SIZE, chunkCount, createdAt, shard).run();

  return json({ mediaId: result.meta.last_row_id, chunkSize: CHUNK_SIZE, chunkCount });
});
