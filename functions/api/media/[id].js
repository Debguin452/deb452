import { enforceRateLimit } from '../_lib/ratelimit.js';
import { getUser, json } from '../_lib/auth.js';
import { safe } from '../_lib/safe.js';

// Read back in batches sized to stay well under D1's 50MB-per-query result
// cap and the Free plan's 50-subrequests-per-invocation ceiling — never one
// query per chunk, and never one query for everything.
const MAX_BATCH_BYTES = 40 * 1024 * 1024;

export const onRequestGet = safe(async ({ request, env, params }) => {
  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  const limited = await enforceRateLimit(request, env, { name: 'media', limit: 600, windowSeconds: 60 });
  if (limited) return limited;

  const id = Number(params.id);
  if (!Number.isInteger(id)) return new Response('not found', { status: 404 });

  const media = await env.DB.prepare(
    "SELECT mime, original_size, chunk_size, chunk_count FROM media WHERE id = ? AND status = 'ready'"
  ).bind(id).first();
  if (!media) return new Response('not found', { status: 404 });

  const batchRows = Math.max(1, Math.floor(MAX_BATCH_BYTES / media.chunk_size));

  const ds = new DecompressionStream('gzip');
  const writer = ds.writable.getWriter();
  const reader = ds.readable.getReader();

  // Pump compressed batches into the decompressor in the background; the
  // response stream below just relays whatever comes out the other side.
  const pump = (async () => {
    try {
      for (let start = 0; start < media.chunk_count; start += batchRows) {
        const end = Math.min(start + batchRows, media.chunk_count);
        const { results } = await env.DB.prepare(
          'SELECT idx, bytes FROM media_chunks WHERE media_id = ? AND idx >= ? AND idx < ? ORDER BY idx'
        ).bind(id, start, end).all();
        for (const row of results) {
          await writer.write(new Uint8Array(row.bytes));
        }
      }
    } catch (err) {
      console.error('deb452 media pump error:', err);
    } finally {
      await writer.close().catch(() => {});
    }
  })();

  const body = new ReadableStream({
    async pull(controller) {
      const { value, done } = await reader.read();
      if (done) { controller.close(); return; }
      controller.enqueue(value);
    },
    async cancel() {
      await pump; // let the background pump settle, avoid orphaned writes
    },
  });

  return new Response(body, {
    headers: {
      'content-type': media.mime,
      'content-length': String(media.original_size),
      'cache-control': 'private, max-age=31536000, immutable',
    },
  });
});
