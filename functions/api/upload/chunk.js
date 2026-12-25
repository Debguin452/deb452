import { enforceRateLimit } from '../_lib/ratelimit.js';
import { getUser, json } from '../_lib/auth.js';
import { safe } from '../_lib/safe.js';
import { insertChunk } from '../_lib/chunks.js';
import { dbFor } from '../_lib/shards.js';

async function sha256Hex(buf) {
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export const onRequestPost = safe(async ({ request, env }) => {
  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  // Generous — a single 300MB upload is ~200 of these, in parallel.
  const limited = await enforceRateLimit(request, env, { name: 'upload-chunk', limit: 1200, windowSeconds: 3600 });
  if (limited) return limited;

  const mediaId = Number(request.headers.get('x-media-id'));
  const idx = Number(request.headers.get('x-chunk-index'));
  const claimedHash = request.headers.get('x-chunk-hash') || '';
  if (!Number.isInteger(mediaId) || !Number.isInteger(idx) || idx < 0) {
    return json({ error: 'bad chunk headers' }, { status: 400 });
  }

  const media = await env.DB.prepare('SELECT username, status, chunk_count, shard FROM media WHERE id = ?').bind(mediaId).first();
  if (!media) return json({ error: 'unknown upload' }, { status: 404 });
  if (media.username !== user) return json({ error: 'not your upload' }, { status: 403 });
  if (media.status !== 'pending') return json({ error: 'upload already finished' }, { status: 409 });
  if (idx >= media.chunk_count) return json({ error: 'chunk index out of range' }, { status: 400 });

  const bytes = await request.arrayBuffer();
  if (!bytes.byteLength) return json({ error: 'empty chunk' }, { status: 400 });
  if (bytes.byteLength > 2_000_000) return json({ error: 'chunk exceeds D1 row limit' }, { status: 413 });

  const actualHash = await sha256Hex(bytes);
  if (claimedHash && claimedHash !== actualHash) {
    return json({ error: 'chunk integrity mismatch — retry' }, { status: 409 });
  }

  // The media ROW lives in the primary DB always; the chunk BYTES go to
  // whichever D1 database this post was assigned at init time (see
  // _lib/shards.js) — a pre-sharding post's `shard` defaults to 'DB', so
  // this is a no-op for every post that existed before sharding.
  await insertChunk(dbFor(env, media.shard), mediaId, idx, actualHash, bytes);

  return json({ ok: true, idx, sha256: actualHash });
});
