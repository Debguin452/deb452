import { enforceRateLimit } from '../_lib/ratelimit.js';
import { getUser, json } from '../_lib/auth.js';
import { safe } from '../_lib/safe.js';
import { deleteMediaCascade } from '../_lib/dedup.js';
import { dbFor } from '../_lib/shards.js';

const BATCH_ROWS = 6;
const MAX_CAPTION = 280;

export const onRequestPatch = safe(async ({ request, env, params }) => {
  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  const limited = await enforceRateLimit(request, env, { name: 'media-edit', limit: 120, windowSeconds: 3600 });
  if (limited) return limited;

  const id = Number(params.id);
  if (!Number.isInteger(id)) return json({ error: 'bad id' }, { status: 400 });

  const body = await request.json().catch(() => null);
  if (!body || typeof body.caption !== 'string') return json({ error: 'missing caption' }, { status: 400 });
  const caption = body.caption.trim().slice(0, MAX_CAPTION);

  const owner = await env.DB.prepare('SELECT username FROM media WHERE id = ?').bind(id).first();
  if (!owner) return json({ error: 'post not found' }, { status: 404 });
  if (owner.username !== user) return json({ error: 'not your post' }, { status: 403 });

  await env.DB.prepare('UPDATE media SET caption = ? WHERE id = ?').bind(caption, id).run();

  return json({ id, caption });
});

export const onRequestDelete = safe(async ({ request, env, params }) => {
  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  const limited = await enforceRateLimit(request, env, { name: 'media-delete', limit: 60, windowSeconds: 3600 });
  if (limited) return limited;

  const id = Number(params.id);
  if (!Number.isInteger(id)) return json({ error: 'bad id' }, { status: 400 });

  const owner = await env.DB.prepare('SELECT username FROM media WHERE id = ?').bind(id).first();
  if (!owner) return json({ error: 'post not found' }, { status: 404 });
  if (owner.username !== user) return json({ error: 'not your post' }, { status: 403 });

  // Deleting a post never removes bytes another post (possibly another
  // user's, via deduplication) still references — see dedup.js. Chunks may
  // live on a secondary D1 shard (see _lib/shards.js), so dedup.js needs the
  // full env, not just the primary binding, to resolve the right one.
  await deleteMediaCascade(env, id);

  return json({ deleted: id });
});

export const onRequestGet = safe(async ({ request, env, params }) => {
  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  const limited = await enforceRateLimit(request, env, { name: 'media', limit: 600, windowSeconds: 60 });
  if (limited) return limited;

  const id = Number(params.id);
  if (!Number.isInteger(id)) return new Response('not found', { status: 404 });

  let media = await env.DB.prepare(
    "SELECT mime, chunk_count, compression, storage_media_id, shard FROM media WHERE id = ? AND status = 'complete'"
  ).bind(id).first();
  if (!media) return new Response('not found', { status: 404 });

  // Deduplicated posts store no bytes of their own — read from whichever
  // row's media_id actually owns the chunks. Those fields (chunk_count,
  // compression, mime, shard) must come from the OWNER, not this row's own
  // copy: a legacy-image migration can change the owner's compression/chunk
  // layout after a dedup reference was created, and the reference's stale
  // copy would otherwise desync from what's actually stored.
  const sourceId = media.storage_media_id || id;
  if (media.storage_media_id) {
    const owner = await env.DB.prepare('SELECT mime, chunk_count, compression, shard FROM media WHERE id = ?').bind(sourceId).first();
    if (!owner) return new Response('not found', { status: 404 });
    media = owner;
  }
  const shardDb = dbFor(env, media.shard);
  const gzipped = media.compression === 'gzip';

  const ds = gzipped ? new DecompressionStream('gzip') : null;
  const writer = ds ? ds.writable.getWriter() : null;
  const reader = ds ? ds.readable.getReader() : null;

  const readChunks = (async function* () {
    for (let start = 0; start < media.chunk_count; start += BATCH_ROWS) {
      const end = Math.min(start + BATCH_ROWS, media.chunk_count);
      const { results } = await shardDb.prepare(
        'SELECT idx, bytes FROM media_chunks WHERE media_id = ? AND idx >= ? AND idx < ? ORDER BY idx'
      ).bind(sourceId, start, end).all();
      for (const row of results) yield new Uint8Array(row.bytes);
    }
  })();

  if (!gzipped) {
    // No secondary compression was applied (WebP usually doesn't shrink
    // under gzip) — stream the stored bytes straight through.
    const body = new ReadableStream({
      async pull(controller) {
        const { value, done } = await readChunks.next();
        if (done) controller.close();
        else controller.enqueue(value);
      },
      async cancel() { await readChunks.return(); },
    });
    return new Response(body, {
      headers: {
        'content-type': media.mime,
        'cache-control': 'private, max-age=31536000, immutable',
        'x-content-type-options': 'nosniff',
      },
    });
  }

  const pump = (async () => {
    try {
      for await (const bytes of readChunks) await writer.write(bytes);
      await writer.close();
    } catch (err) {
      console.error('ourphoto media pump error:', err && err.stack ? err.stack : err);
      await writer.abort(err).catch(() => {});
    }
  })();

  const body = new ReadableStream({
    async pull(controller) {
      try {
        const { value, done } = await reader.read();
        if (done) controller.close();
        else controller.enqueue(value);
      } catch (err) {
        controller.error(err);
      }
    },
    async cancel() {
      await reader.cancel().catch(() => {});
      await writer.abort().catch(() => {});
      await pump;
    },
  });

  return new Response(body, {
    headers: {
      'content-type': media.mime,
      'cache-control': 'private, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
    },
  });
});
