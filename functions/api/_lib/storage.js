// Shared tuning for chunked storage, and the sha256 helpers both the upload
// and verification steps need.
//
// Why these numbers: D1's free tier caps a single BLOB column around 2MB and
// a single query's total result set around 50MB, and Cloudflare Workers on
// the free plan cap each invocation at 50 subrequests (D1 calls count toward
// that). Everything below is sized to stay comfortably inside all three at
// once, in both directions — writing a file in and streaming it back out.

export const CHUNK_BYTES = 1_500_000; // ~1.5MB/chunk — safely under the 2MB/row cap, leaves room for other columns
export const MAX_CHUNKS = 220;        // ~330MB gzip'd per file — keeps one upload from eating the whole 5GB D1 quota
export const DOWNLOAD_BATCH = 20;     // chunks read per D1 query on the way out (~30MB/query, well under the 50MB cap,
                                       // and a 300MB file only needs ~11 queries — nowhere near the 50-subrequest ceiling)

export async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// The manifest hash that ties a whole upload together: sha256 over the
// concatenation of every chunk's own sha256 hex digest, in index order.
// Recomputed here from what's actually stored in media_chunks, so a dropped,
// duplicated, or corrupted chunk can never silently pass as a complete file —
// see functions/api/upload/[id]/complete.js.
export async function manifestHashOf(orderedHexHashes) {
  return sha256Hex(new TextEncoder().encode(orderedHexHashes.join('')));
}
