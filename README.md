# deb452 — the wall of friends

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
wrangler pages secret put INVITE_CODE      # the "master" code — the first account needs this to register
wrangler pages secret put NTFY_TOPIC       # a random string, e.g. deb452-xk2p9q
```

Then update the `ntfy-topic` `<meta>` tag in `index.html` to match `NTFY_TOPIC`.

Upgrading an existing deployment that used the old single-blob schema? See the
comment at the top of `schema.sql` — the `media` table's shape changed (the
file bytes moved out to `media_chunks`), so the old table needs dropping first.

**After adding, changing, or re-typing any secret or binding, you must trigger
a NEW deployment** (push a commit, or *Deployments → ⋯ → Retry deployment* in
the Cloudflare dashboard) — a deployment that's already live does not pick up
environment changes on its own. This is the single most common cause of a
"not configured" error on first setup; see **Troubleshooting** below.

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

## Invite links: friends invite friends

The standing `INVITE_CODE` secret still works as a "master" code — handy for
the very first account — but anyone already on the wall can also mint their
own one-time invite link from inside the app (the **invite a friend** panel):

- `POST /api/invites` (`functions/api/invites.js`) generates a random code,
  attributed to whoever created it, and stores it in the new `invites` table.
  The client turns it into a link — `https://your-site.pages.dev/?invite=CODE`
  — with a copy button.
- Opening that link pre-fills the invite-code field on the register dialog
  and opens it automatically (`app.js`'s `boot()`), so the friend on the other
  end doesn't need to type or even see the code.
- `POST /api/auth/register` accepts either the master `INVITE_CODE` or an
  unused row in `invites`; either way, using a friend-generated code marks it
  used (`used_by`, `used_at`) so it can't be reused or passed further along —
  the wall grows one friend at a time, attributably, rather than however far
  a link gets forwarded.
- Minting links is rate-limited (10/day per IP, same KV-backed limiter as
  everything else) — it's a feature for friends, not a public signup form.

## Keeping scanners and bots off the whole site

`functions/_middleware.js` runs before *every* request Cloudflare Pages
serves — static files included, since that's how Pages middleware works —
and does two things:

- **Instant ban on an unambiguous signal.** A request for a path with zero
  legitimate reason to exist here — `.env`, `.git/config`, `wp-login.php`,
  `id_rsa`, `.aws/`, and a couple dozen more common secret/credential-probe
  paths — gets that IP banned on the spot. No User-Agent sniffing (that risks
  banning a legitimate crawler or tool on a false positive); a request for one
  of these specific paths has no innocent explanation.
- **Throttle ban on repeated 404s.** An IP racking up 15 "not found" responses
  within 5 minutes gets banned too, catching anything not on the explicit
  list above (a scanner trying hundreds of random paths, for instance).

A banned IP gets a bare `404` for every subsequent request, site-wide, for 30
days — the same response a path that was never there would give, so a
scanner gets no signal it's been singled out. Bans live in the same free
`RATE_LIMIT` KV namespace the rate limiter already uses (`ban:<ip>`), so there's
no new binding to set up. The 30-day TTL means a false positive (a real
friend somehow tripping the 404 threshold) heals itself rather than being
permanent; adjust `BAN_TTL_SECONDS`, `NOTFOUND_WINDOW_SECONDS`, and
`NOTFOUND_BAN_THRESHOLD` at the top of the file if you want it stricter or
looser.

## Troubleshooting: "not configured" errors

If sign-in or registration returns an error that starts with `not configured:`,
the message itself names exactly which secret or binding is missing — that's
the point of `configError()` in `functions/api/_lib/auth.js`, which checks
before doing anything else, rather than letting a missing `SESSION_SECRET`
throw deep inside `crypto.subtle` and turn into an opaque, non-JSON 500 that's
hard to act on.

The most common cause, even after adding the secret: **it was added to a
deployment that was already live.** Cloudflare Pages does not retroactively
apply environment-variable changes to a running deployment — go to
*Deployments* and retry/redeploy (or push any commit) after adding or
changing a secret or a binding. Also worth checking:

- The secret is set for the right **environment** — Pages has separate
  Production and Preview variable sets; `deb452.pages.dev` is Production.
- The exact names match: `SESSION_SECRET`, `INVITE_CODE`, `NTFY_TOPIC` — and
  the `DB` / `RATE_LIMIT` **bindings** (not secrets) are wired under
  *Settings → Functions → Bindings*, not just present in `wrangler.toml` (that
  file only drives bindings automatically if you deploy via `wrangler pages
  deploy`; a dashboard/GitHub-integration deploy needs them added in the UI
  too, at least the first time).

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
  respected everywhere.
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
