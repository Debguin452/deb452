# deb452

A private, friends-only photo & video wall, plus a small public landing page
anyone can visit without an account. Plain HTML + a sliver of CSS, no
framework, no color besides `#deb452`. Everything it uses is on a free tier:
**Cloudflare Pages** (hosting + edge functions), **D1** (SQLite, stores every
file as gzip'd chunks), **KV** (rate-limit counters), and **ntfy.sh** (public,
free, fire-and-forget push — no account needed).

## One-time setup

```bash
npm install -g wrangler
wrangler login

# storage
wrangler d1 create deb452                 # copy the database_id into wrangler.toml
wrangler kv namespace create RATE_LIMIT    # copy the id into wrangler.toml
wrangler d1 execute deb452 --remote --file=./schema.sql

# secrets (Pages → your project → Settings → Environment variables, or:)
wrangler pages secret put SESSION_SECRET   # any long random string
wrangler pages secret put INVITE_CODE      # the code your friends register with
wrangler pages secret put NTFY_TOPIC       # a random string, e.g. deb452-xk2p9q
```

Then update the `ntfy-topic` `<meta>` tag in `index.html` to match `NTFY_TOPIC`.

Upgrading an existing deployment that used the old single-blob schema? See the
comment at the top of `schema.sql` — the `media` table's shape changed (the
file bytes moved out to `media_chunks`), so the old table needs dropping first.

## Connecting GitHub

1. Push this folder to a GitHub repo.
2. In the repo settings, add secrets `CLOUDFLARE_API_TOKEN` and
   `CLOUDFLARE_ACCOUNT_ID` (Cloudflare dashboard → *My Profile → API Tokens*;
   use the **"Edit Cloudflare Workers"** template, it covers Pages too).
3. Push to `main` — `.github/workflows/deploy.yml` builds, precompresses,
   auto-tags a version (`vYYYY.MM.DD-<run>`), and deploys to Pages. No manual
   `wrangler pages deploy` needed after that. (`package-lock.json` is
   committed so `npm ci` in CI has a lock file to work from.)

## How files are stored: lossless, chunked, hash-verified

D1 is the only storage here — no R2, no external blob store — which means
working within D1's own shape: a single row's BLOB caps out around 2MB, a
single query's result set caps out around 50MB, and Cloudflare Workers (free
plan) cap each invocation at 50 subrequests. A 300MB video can't be one row,
so it isn't:

- **Compression is lossless and reversible.** The *original* file bytes —
  not a re-encoded, downscaled copy — are piped through
  `CompressionStream('gzip')` in the browser. Nothing is redrawn on a canvas,
  no pixels or audio samples are touched; `DecompressionStream` undoes it
  exactly on the way back out.
- **Upload is chunked, parallel, and hash-verified.** The gzip'd stream is
  sliced into ~1.5MB pieces (`CHUNK_BYTES` in `functions/api/_lib/storage.js`
  and `app.js` — comfortably under the 2MB/row cap). Each chunk is SHA-256'd
  client-side and uploaded through a small concurrency pool (5 at a time —
  this is what gets a few-hundred-MB file up in reasonable time instead of
  one chunk at a time). The server re-hashes every chunk on arrival
  (`functions/api/upload/[id]/chunk.js`) and rejects any mismatch outright.
  A manifest hash — sha256 over the ordered chain of chunk hashes — ties the
  whole upload together at a `/api/upload/:id/complete` step
  (`functions/api/upload/[id]/complete.js`), which independently recomputes
  that hash from what's actually stored in D1. A dropped, duplicated, or
  corrupted chunk can never quietly pass as a complete file; if verification
  fails, the half-finished row and its chunks are deleted on the spot rather
  than left to rot. A file only shows up in the gallery once its `media` row
  flips from `pending` to `complete`.
- **Reconstruction streams out, batch by batch.** `functions/api/media/[id].js`
  reads chunks back in batches (20 at a time, `DOWNLOAD_BATCH` —
  ~30MB/query, and a 300MB file only needs about a dozen queries, nowhere
  near the 50-subrequest ceiling) and pipes them through one continuous
  `DecompressionStream`, so the HTTP response streams to the browser instead
  of ever buffering the whole file in the Worker's memory.
- **A 300MB-per-item cap** (`MAX_CHUNKS` × `CHUNK_BYTES`, enforced both
  client- and server-side) keeps one upload from eating a large slice of the
  5GB D1 free-tier quota. Any pending upload a user abandons (closed tab,
  failed verification) gets swept on their next `/api/upload/init` call if
  it's more than an hour old.

## The public layer: no login, zero access to media

The photo/video wall itself stays behind an invite-gated login, same as
before — but the landing page now shows something to everyone, no account
needed:

- **A live "pulse" readout** (`functions/api/public/pulse.js`) — counts of
  friends, posts, and guestbook notes, plus a total-bytes figure. It only
  ever runs `COUNT`/`SUM` queries against `users`, `media`, and `guestbook`;
  it has no path to any row in `media_chunks` and never returns a username,
  filename, or byte of actual media.
- **A public guestbook** (`functions/api/public/guestbook.js`) — anyone can
  read it or leave a short note. Reading is generously rate-limited (60/min);
  posting — the one write endpoint open to people with no account — gets its
  own strict, separate budget (5/hour per IP), on top of the shared global
  per-IP ceiling every endpoint already has.
- Both sit on their own rate-limit names, entirely apart from the
  authenticated-area limits, so a burst of landing-page traffic can't starve
  out login or upload for people who do have accounts.

## Stickers

The landing page has three small original SVG badges in a 90s-web spirit —
a circular "friends only" seal, a ribbon-style "est. 2026" badge, and a
starburst. These are drawn from scratch in `index.html` (plain `<svg>`
markup, no images), not pulled from the actual old web: real GeoCities-era
button GIFs and webring badges are mostly someone else's copyrighted or
trademarked artwork, so rather than reproduce or download any of that, these
are new designs that just nod at the aesthetic — monochrome, foil-ish on
hover, no clip-art rainbow.

## Rate limiting

`functions/api/_lib/ratelimit.js` enforces a *global* per-IP ceiling across
the whole API plus a tighter *per-endpoint* ceiling (login is the strictest,
since it's the brute-force target; the public guestbook write is similarly
strict, since it's open to anyone). Backed by KV, which is free at this scale
(1,000 writes/day per namespace is the only real ceiling to watch if usage
grows a lot).

## Notifications

Fire-and-forget push via `ntfy.sh`, no server to run: on a *verified* upload
(not just a started one), `/api/upload/[id]/complete.js` does a
fire-and-forget `fetch()` via `ctx.waitUntil`, so it doesn't delay the
response, and the open gallery listens on an `EventSource` to the same topic
for instant refresh. Anyone who installs the free ntfy app and subscribes to
the same topic gets a native push notification too, even with the site
closed.

## Accessibility & performance notes

- Real `<label>`s, `<dialog>` (native focus trap + `Esc` to close),
  `aria-live` status regions, visible focus rings, `prefers-reduced-motion`
  respected everywhere (including the sticker hover animation).
- Images are `loading="lazy"`; the gallery and the guestbook both page in
  batches instead of loading everything at once.
- `view-transition` / `@starting-style` give free, GPU-cheap entrance and
  viewer-open animations with zero animation libraries.
- The build step (`build.mjs`) minifies JS/CSS with esbuild and writes
  pre-brotli'd (`.br`) and pre-gzipped (`.gz`) copies of every static asset,
  so CI output is already the smallest it can be before it ever reaches the
  edge.

## Ideas to grow into (not built yet, but the shape supports them)

- **Scheduled cleanup** — a Cron Trigger to sweep *everyone's* stale pending
  uploads, not just a user's own on their next `init` call.
- **Reactions** — a tiny `media_reactions` table + a row of emoji buttons on
  the viewer; near-zero storage cost.
- **"On this day"** — a `/api/onthisday` endpoint that queries
  `WHERE strftime('%m-%d', created_at/1000, 'unixepoch') = strftime('%m-%d','now')`
  and resurfaces old posts on login.
- **Streaks / weekly digest** — a scheduled Cron Trigger (Cloudflare Workers
  Cron, also free) that posts a weekly "N photos this week" summary to the
  same ntfy topic.
- **Serverless WebRTC call** — `getUserMedia` + Google's free public STUN
  server, with the existing ntfy `EventSource` channel used to pass the SDP
  offer/answer between two friends instead of standing up a signaling
  server. (No TURN relay on the free tier, so it'll work on most home
  networks but can fail behind very strict corporate NATs — worth knowing
  going in.)
- **Albums / events** — one more column on `media` (`album_id`) and a picker
  in the upload form.
- **R2 instead of D1 for the bytes** — R2's free tier (10GB storage, 1M+10M
  free ops, free egress) would simplify a lot of this chunking, if the
  per-file size or D1 storage math ever stops being comfortable. Worth
  revisiting if the friend group — or the videos — grow a lot.
