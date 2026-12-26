# OurPhoto

A private, friends-only photo & video wall with a penguin named Pip. Plain HTML, a sliver of
CSS and vanilla JavaScript, with the accent colour `#deb452`. Everything runs on free tiers:
**Cloudflare Pages** (hosting + edge functions), **D1** (SQLite, stores the media itself in
chunks) and **KV** (login throttling only). Notifications use standard **Web Push** (VAPID),
with no third-party service and no account anywhere.

Production origin: **https://ourphoto.pages.dev**

## Features

- **Social feed** — single column, captions (editable/deletable by whoever
  posted), a "love" reaction with a double-tap heart animation, comments,
  loading skeletons while things fetch, infinite scroll.
- **Friends** — a dedicated list of everyone on the wall; tapping a name
  anywhere opens that person's profile: a tight photo/video grid of
  everything they've ever posted, independent of the main feed.
- **Month jump + "on this day"** — pick a month to browse, or see a reel of
  posts from the same date in past years.
- **Full-bleed, zoomable viewer** — pinch-to-zoom, drag-to-pan once zoomed,
  double-tap/double-click to jump to 2.5x. Plain Pointer Events, no library.
- **"+" to post** — a floating button (desktop) / bottom-bar button (mobile)
  opens a compose dialog: pick a file, add a caption, post.
- **Public landing layer, no login required** — a live stats readout and a
  guestbook anyone can sign, strictly rate-limited and with zero access to
  any actual media. Storage itself is always login-gated.
- **WebP + thumbnails, client-side (Canvas API, no paid service)** — images
  are re-encoded to WebP at quality 75% before upload, preserving aspect
  ratio and transparency and never resizing the main copy; a second,
  smaller copy is made at quality 50% (capped at 640px) as the feed
  thumbnail. Video keeps its original bytes (no reliable free client-side
  transcode) but still gets a WebP poster frame, captured the same way.
- **Compression is measured, not assumed** — gzip is only kept if it
  actually shrinks the already-WebP-encoded bytes (it usually doesn't); a
  `compression` column records whichever was used, and playback respects it.
- **Deduplication** — a SHA-256 of the processed bytes is checked *before*
  any chunk is uploaded. Identical content (even from a different user)
  reuses the existing storage instead of uploading or storing a second
  copy; deleting one copy safely hands ownership to another reference
  rather than ever breaking it.
- **Sharded binary storage** — media bytes live as BLOB chunks across
  multiple D1 databases (`DB`, `DB2`, …), assigned round-robin at upload
  time, so storage isn't capped by one database's Free-plan limit.
- **300MB uploads, chunked + parallel + hash-verified** — pieces are
  sliced to ~1.5MB (D1's row cap is 2MB) and uploaded with a small
  concurrency pool. Every chunk is SHA-256'd and re-verified server-side on
  arrival; a manifest hash (hash of the ordered chunk hashes) is checked at
  the end so a corrupted or dropped chunk can't slip through — all without
  ever buffering the whole file in a Worker's 128MB memory.
- **Streamed playback** — downloads reconstruct by reading chunks back in
  batches (sized to stay under D1's 50MB-per-query cap and the Free plan's
  50-subrequests-per-invocation cap), decompressing only if that item's
  `compression` says to, so nothing huge is ever held in memory server-side.
- **Legacy-image migration** — a one-time, admin-gated tool
  (`/admin-migrate.html`) re-encodes any pre-WebP image to the pipeline
  above, in small resumable batches, hash-verifying each one before the old
  copy is replaced.

## Moving to ourphoto.pages.dev (dashboard checklist)

The code now points at `ourphoto.pages.dev`, but a Pages project name can't be created from code.
Do this once in the Cloudflare dashboard:

1. **Workers & Pages → Create → Pages → Direct Upload**, name the project exactly `ourphoto`.
   (A Pages project can't be renamed, so this is a new project. `deb452` stays as it is.)
2. In the new project open **Settings → Functions** and add the *same* bindings you have on `deb452`:
   - D1 database binding named `DB`, pointing at your **existing** `deb452` database. Do not create a
     new database; the database *name* stays `deb452` on purpose, because that is where all your
     users, posts and chunks live. Both projects can bind it at the same time.
   - KV namespace binding named `RATE_LIMIT` (the same namespace is fine).
3. **Settings → Environment variables**: add `SESSION_SECRET` and `INVITE_CODE` (secrets). Optional:
   `ALLOWED_COUNTRIES` (default `IN`), `ADMIN_USERS`. Reusing the old `SESSION_SECRET` is fine, but
   cookies are per-domain so everyone signs in once on the new address.
4. In the GitHub repo, the existing `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` secrets keep working.
   Push to `main`: the workflow runs the tests, builds, and deploys with `--project-name=ourphoto`.
5. Open `https://ourphoto.pages.dev`, sign in, then open `/api/health` to confirm the database was
   healed and your 70 old posts are listed.
6. When you are happy, you can leave the old `deb452` project running or delete it. Nothing in the code
   refers to it any more. Invite links and share links always use `https://ourphoto.pages.dev`.

## Setup from scratch

```bash
npm install -g wrangler
wrangler login
wrangler d1 create deb452                 # copy the database_id into wrangler.toml
wrangler kv namespace create RATE_LIMIT   # copy the id into wrangler.toml
wrangler d1 execute deb452 --remote --file=./schema.sql

wrangler pages secret put SESSION_SECRET   # any long random string
wrangler pages secret put INVITE_CODE      # the code your friends register with
```

**Country access gate.** `functions/_middleware.js` only lets through requests Cloudflare tags as
coming from India (`request.cf.country === "IN"`); everything else gets a plain 403 before any database
call runs. It is a blunt scanner filter, not real security. Add countries without a redeploy with
`ALLOWED_COUNTRIES` (e.g. `IN,AE,US`).

**Schema changes** are applied automatically and cover every historical shape of this database.
`functions/api/_lib/schema.js` creates missing tables, adds missing columns, copies legacy
`size`/`manifest_hash` values, migrates the very first single-BLOB upload format into chunks, rebuilds
`media` if an old `status` CHECK blocks `'complete'`, and renames `comments.body` to `text`. Chunk writes
(`functions/api/_lib/chunks.js`) work whether or not the live `media_chunks` table still has its old
`NOT NULL size` column. That mismatch is what produced `NOT NULL constraint failed: media_chunks.size`.
Nothing is dropped from `media`, `media_chunks` or `users`. Open `/api/health` while signed in to see what
ran, the live columns and post counts by status.

## Notifications

Notifications are real Web Push: the server encrypts each message (RFC 8291) and signs it with a VAPID
key, and the service worker shows it. The VAPID key pair is created on first use and kept in the
`settings` table, or you can provide `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_JWK` as environment variables.

- Turn them on from the bell in the header. Members choose which events they want: new posts, loves
  on their posts, comments on their posts.
- If OurPhoto is open on screen, the message appears inside the app instead of as a system notification.
- Notifications carry the OurPhoto icon and a monochrome badge. Tapping one opens the post; the
  **Love it** action adds a love without opening the app and never removes one.
- **Platform reality:** Android Chrome and Firefox work in the browser and as an installed PWA. iPhone and
  iPad only deliver web push to an app that was added to the Home Screen (iOS 16.4+). The settings dialog
  says so instead of pretending. Push only reaches endpoints on Google, Mozilla, Apple and Microsoft push
  services; anything else is refused.

## Connecting GitHub

1. Push this folder to a GitHub repo.
2. In the repo settings, add secrets `CLOUDFLARE_API_TOKEN` and
   `CLOUDFLARE_ACCOUNT_ID` (Cloudflare dashboard → *My Profile → API Tokens*;
   use the **"Edit Cloudflare Workers"** template, it covers Pages too).
3. Push to `main` — `.github/workflows/deploy.yml` builds, precompresses,
   auto-tags a version (`vYYYY.MM.DD-<run>`), and deploys to Pages.

## Troubleshooting a 500 / "Script threw exception"

This is almost always one of two things:

1. **A binding or secret isn't set on the Pages project yet.** Every function
   now calls `assertBindings()` (in `functions/api/_lib/safe.js`) before doing
   anything else, so instead of a bare crash you should get a plain JSON
   error naming exactly what's missing — e.g.
   `{"error":"server error","detail":"not configured yet — missing: D1
   binding \"DB\"..."}`. Check Pages → your project → Settings → Functions →
   check **D1 database bindings** (name must be `DB`), **KV namespace
   bindings** (name must be `RATE_LIMIT`), and **Environment variables →
   secrets** (`SESSION_SECRET`, `INVITE_CODE`).
2. **A real bug.** Every route is wrapped in `safe()`, so an uncaught
   exception now comes back as a 500 with a message instead of Cloudflare's
   generic error page, and is also logged — check **Pages → your project →
   Functions → Logs** (or `wrangler pages deployment tail`) for the
   `console.error('ourphoto error: ...')` line with the actual stack trace.

If you're still seeing the raw, unhelpful Cloudflare error page rather than
JSON, you're likely running an older deployment from before `safe()` was
added — push again so the new functions go live.

## How the limits stay inside the free tiers

- **D1** caps a single BLOB/row at 2,000,000 bytes and a single query result
  at 50MB; the Free plan allows 50 subrequests per Worker invocation. That's
  why media is split into `media_chunks` rows (~1.5MB each) on the way in,
  and read back in batches of up to ~25 rows per query on the way out — a
  300MB video is ~200 chunks, reconstructed in ~8 queries, comfortably under
  both ceilings.
- **Rate limiting** (`functions/api/_lib/ratelimit.js`) enforces a *global*
  per-IP ceiling across the whole API plus a tighter *per-endpoint* ceiling.
  Chunk uploads get a generous allowance (parallel chunk bursts are normal
  traffic, not abuse); login, register, and the public guestbook get strict
  ones, since those are the actual abuse targets.
- **Notifications** go through `ntfy.sh` with no server to run: `complete.js`
  does a fire-and-forget `fetch()` (via `ctx.waitUntil`) once an upload
  verifies, and the open gallery listens on an `EventSource` to the same
  topic for instant refresh.

## Known limitations, on purpose

- **D1's total free database size is 500MB.** A single 300MB video uses more
  than half of that. This setup deliberately stays off R2/object storage
  because that was explicitly out of scope — if your friend group starts
  posting a lot of large video, moving video storage to Cloudflare R2 (also
  free up to 10GB, with a real permanent free tier — not a trial) is the
  natural next step, with D1 kept just for metadata/comments/reactions.
- **No `Range` support on `/api/media/:id`.** Because the stored bytes are
  one continuous gzip stream, seeking requires decompressing from the start;
  video scrubbing may feel a little slower than a native CDN file as a
  result.
- **Orphaned "pending" uploads.** If someone abandons an upload mid-way
  (closes the tab before `complete`), that media row and its partial chunks
  just sit there, invisible in the feed (feed only shows `status='ready'`).
  Harmless, but a scheduled Cron Trigger that deletes `pending` rows older
  than a day would be a tidy future addition.

## Tests

```bash
npm test                       # 50 unit and integration tests (Node 22)
```

These run the real Pages Functions and middleware against SQLite, including your exact production table
shapes, the RFC 8291 push test vector, and the service worker in a sandbox. A browser end-to-end test
(Playwright, real uploads, sound toggle, skeletons, strict CSP) lives in `test/e2e/`.

## Not built yet

Be aware of what this version does **not** do, so nothing surprises you:

- Photos are stored and served as uploaded (gzip, lossless). There are no resized WebP/AVIF copies, no
  `srcset`, and no video re-encoding yet, so storage is not reduced and feeds download full-size images.
- Legacy videos stream without HTTP Range support, so seeking works in Chrome but is limited in Safari.
- There is no IndexedDB metadata cache or LRU media cache; the service worker caches the app shell and icons only.
- The layout is the mobile layout scaled up; there is no desktop sidebar yet.
