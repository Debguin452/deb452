# deb452

A private, friends-only photo & video wall. Plain HTML + a sliver of CSS, no
framework, no color besides `#deb452`. Everything it uses is on a free tier:
**Cloudflare Pages** (hosting + edge functions), **D1** (SQLite, stores the
media itself as compressed blobs), **KV** (rate-limit counters), and
**ntfy.sh** (public, free, fire-and-forget push — no account needed).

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

## Connecting GitHub

1. Push this folder to a GitHub repo.
2. In the repo settings, add secrets `CLOUDFLARE_API_TOKEN` and
   `CLOUDFLARE_ACCOUNT_ID` (Cloudflare dashboard → *My Profile → API Tokens*;
   use the **"Edit Cloudflare Workers"** template, it covers Pages too).
3. Push to `main` — `.github/workflows/deploy.yml` builds, precompresses,
   auto-tags a version (`vYYYY.MM.DD-<run>`), and deploys to Pages. No manual
   `wrangler pages deploy` needed after that.

## How the limits stay inside the free tiers

- **Compression happens before anything leaves the browser.** Images are
  redrawn on a canvas, downsized, and re-encoded as WebP (~quality 0.72).
  Videos are re-captured frame-by-frame through a canvas and recorded with
  `MediaRecorder` at a low bitrate, short max duration, and no audio track.
  A hard 6 MB/item cap is enforced both client- and server-side, which keeps
  individual D1 rows small (D1 free tier: 5 GB storage, 5M row reads /
  100k row writes per day — a friend group won't come close).
- **Rate limiting** (`functions/api/_lib/ratelimit.js`) enforces a *global*
  per-IP ceiling across the whole API plus a tighter *per-endpoint* ceiling
  (login is the strictest, since it's the brute-force target). Backed by KV,
  which is also free at this scale (1,000 writes/day per namespace is the
  only real ceiling to watch if usage grows a lot).
- **Notifications** go through `ntfy.sh` with no server to run: the upload
  function does a fire-and-forget `fetch()` (via `ctx.waitUntil`, so it
  doesn't delay the response), and the open gallery listens on an
  `EventSource` to the same topic for instant refresh. Anyone who installs
  the free ntfy app and subscribes to the same topic gets a native push
  notification too, even with the site closed.

## Accessibility & performance notes

- Real `<label>`s, `<dialog>` (native focus trap + `Esc` to close),
  `aria-live` status region, visible focus rings, `prefers-reduced-motion`
  respected everywhere.
- Images are `loading="lazy"`; the gallery streams in pages of 24 instead of
  loading everything at once.
- `view-transition` / `@starting-style` give free, GPU-cheap entrance and
  viewer-open animations with zero animation libraries.
- The build step (`build.mjs`) minifies JS/CSS with esbuild and writes
  pre-brotli'd (`.br`) and pre-gzipped (`.gz`) copies of every static asset,
  so CI output is already the smallest it can be before it ever reaches the
  edge.

## Ideas to grow into (not built yet, but the shape supports them)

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
