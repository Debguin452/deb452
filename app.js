// deb452 — plain client, no framework, no build step needed to run it.
const $ = (sel) => document.querySelector(sel);

const status = $('#status');
const landing = $('#landing');
const loginDialog = $('#loginDialog');
const registerDialog = $('#registerDialog');
const app = $('#app');
const logoutBtn = $('#logoutBtn');
const gallery = $('#gallery');
const viewer = $('#viewer');
const viewerBody = $('#viewerBody');
const cardTpl = $('#cardTemplate');

let cursor = null;
let gbCursor = null;
let me = null;

// ---------------- session ----------------
async function boot() {
  // A friend's invite link looks like /?invite=CODE. Read it before the URL
  // gets tidied up, so a reload or a copy-pasted link doesn't resend it.
  const inviteFromLink = new URLSearchParams(location.search).get('invite');
  if (inviteFromLink) history.replaceState(null, '', location.pathname);

  try {
    const r = await fetch('/api/auth/me');
    if (r.ok) {
      me = (await r.json()).user;
      enterApp();
      return;
    }
  } catch { /* offline — fall through to the public landing page */ }
  showLanding();

  if (inviteFromLink) {
    $('#ri').value = inviteFromLink;
    registerDialog.showModal();
  }
}

function showLanding() {
  landing.hidden = false;
  loadPulse();
  loadGuestbook(true);
}

function enterApp() {
  landing.hidden = true;
  loginDialog.close();
  registerDialog.close();
  app.hidden = false;
  logoutBtn.hidden = false;
  status.textContent = `signed in as ${me}`;
  loadMore(true);
  loadInvites();
  subscribeToUpdates();
}

$('#openLogin').addEventListener('click', () => loginDialog.showModal());
$('#openRegister').addEventListener('click', () => registerDialog.showModal());

// Reads a known {error} string when the server sent one, otherwise builds an
// honest message from the HTTP status instead of a blanket "something went
// wrong" — a non-JSON body here almost always means an uncaught exception on
// the server (e.g. a missing SESSION_SECRET/INVITE_CODE secret), which is
// exactly the case worth surfacing, not hiding.
async function describeError(r, fallback) {
  let data = null;
  try { data = await r.json(); } catch { /* not JSON — treat as a raw server failure below */ }
  if (data?.error) return data.error;
  if (r.status === 429) return 'too many attempts — wait a bit.';
  if (r.status >= 500) return `server error (HTTP ${r.status}) — check the Cloudflare Pages function logs and that SESSION_SECRET/INVITE_CODE are set.`;
  return `${fallback} (HTTP ${r.status})`;
}

async function handleAuthSubmit(e, { url, errorEl, submitBtn, fallback }) {
  // Must preventDefault() synchronously, before any await: both forms use
  // method="dialog", and its default "close on submit" action fires as soon
  // as the synchronous part of this handler returns — which, in an async
  // function, is at the very first await, long before the response (or any
  // error message) exists. Calling it late let the dialog vanish mid-request
  // and swallow whatever #loginError/#registerError was about to say.
  e.preventDefault();
  errorEl.textContent = '';
  submitBtn.disabled = true;
  try {
    const fd = new FormData(e.target);
    const r = await fetch(url, {
      method: 'POST',
      body: JSON.stringify(Object.fromEntries(fd)),
      headers: { 'content-type': 'application/json' },
    });
    if (!r.ok) {
      errorEl.textContent = await describeError(r, fallback);
      return;
    }
    me = (await r.json()).user;
    e.target.closest('dialog').close();
    enterApp();
  } catch {
    errorEl.textContent = 'network error — check your connection and try again.';
  } finally {
    submitBtn.disabled = false;
  }
}

$('#loginForm').addEventListener('submit', (e) => handleAuthSubmit(e, {
  url: '/api/auth/login',
  errorEl: $('#loginError'),
  submitBtn: $('#loginSubmit'),
  fallback: 'wrong username or password.',
}));

$('#showRegister').addEventListener('click', () => { loginDialog.close(); registerDialog.showModal(); });
$('#backToLogin').addEventListener('click', () => { registerDialog.close(); loginDialog.showModal(); });

$('#registerForm').addEventListener('submit', (e) => handleAuthSubmit(e, {
  url: '/api/auth/register',
  errorEl: $('#registerError'),
  submitBtn: $('#registerForm').querySelector('button[type="submit"]'),
  fallback: 'could not create account.',
}));

logoutBtn.addEventListener('click', async () => {
  await fetch('/api/auth/logout', { method: 'POST' });
  location.reload();
});

// ---------------- public landing: pulse + guestbook ----------------
async function loadPulse() {
  try {
    const r = await fetch('/api/public/pulse');
    if (!r.ok) return;
    const d = await r.json();
    $('#pulseUsers').textContent = d.users;
    $('#pulseMedia').textContent = d.media;
    $('#pulseNotes').textContent = d.notes;
  } catch { /* landing still works without the live numbers */ }
}

async function loadGuestbook(first = false) {
  try {
    const url = new URL('/api/public/guestbook', location.origin);
    if (gbCursor) url.searchParams.set('cursor', gbCursor);
    const r = await fetch(url);
    if (!r.ok) return;
    const { items, nextCursor } = await r.json();
    const list = $('#guestbookList');
    if (first) list.innerHTML = '';
    for (const it of items) list.append(guestbookEntry(it));
    gbCursor = nextCursor;
    $('#guestbookMore').hidden = !nextCursor;
  } catch { /* leave whatever's already shown */ }
}
$('#guestbookMore').addEventListener('click', () => loadGuestbook());

function guestbookEntry(it) {
  const li = document.createElement('li');
  const strong = document.createElement('strong');
  strong.textContent = it.name;
  const span = document.createElement('span');
  span.textContent = it.message;
  li.append(strong, document.createTextNode(': '), span);
  return li;
}

$('#guestbookForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('#guestbookError');
  err.textContent = '';
  const name = $('#gbName').value.trim();
  const message = $('#gbMessage').value.trim();
  try {
    const r = await fetch('/api/public/guestbook', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, message }),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(r.status === 429 ? 'slow down — try again later.' : (data.error || 'could not post.'));
    $('#guestbookList').prepend(guestbookEntry(data));
    e.target.reset();
  } catch (ex) {
    err.textContent = ex.message;
  }
});

// ---------------- gallery ----------------
async function loadMore(first = false) {
  gallery.ariaBusy = 'true';
  const url = new URL('/api/photos', location.origin);
  if (cursor) url.searchParams.set('cursor', cursor);
  const r = await fetch(url);
  if (!r.ok) return;
  const { items, nextCursor } = await r.json();
  for (const item of items) renderCard(item);
  cursor = nextCursor;
  $('#loadMoreWrap').hidden = !nextCursor;
  gallery.ariaBusy = 'false';
  if (first) gallery.hidden = false;
}
$('#loadMore').addEventListener('click', () => loadMore());

function renderCard(item) {
  const node = cardTpl.content.cloneNode(true);
  const img = node.querySelector('img');
  const video = node.querySelector('video');
  const src = `/api/media/${item.id}`;
  if (item.kind === 'video') {
    video.hidden = false;
    video.src = src;
    img.remove();
  } else {
    img.src = src;
    img.alt = `photo from ${item.user}`;
    video.remove();
  }
  node.querySelector('.who').textContent = item.user;
  node.querySelector('.who').setAttribute('value', item.user);
  const time = node.querySelector('.when');
  time.textContent = relTime(item.createdAt);
  time.dateTime = new Date(item.createdAt).toISOString();
  node.querySelector('.cardOpen').addEventListener('click', () => openViewer(item, src));
  gallery.prepend(node);
}

function relTime(ts) {
  const s = Math.max(1, Math.floor((Date.now() - ts) / 1000));
  const units = [[31536000, 'y'], [2592000, 'mo'], [86400, 'd'], [3600, 'h'], [60, 'm']];
  for (const [secs, label] of units) if (s >= secs) return `${Math.floor(s / secs)}${label} ago`;
  return 'just now';
}

function openViewer(item, src) {
  viewerBody.innerHTML = item.kind === 'video'
    ? `<video src="${src}" controls autoplay playsinline></video>`
    : `<img src="${src}" alt="">`;
  if (document.startViewTransition) document.startViewTransition(() => viewer.showModal());
  else viewer.showModal();
}
$('#viewerClose').addEventListener('click', () => viewer.close());
viewer.addEventListener('click', (e) => { if (e.target === viewer) viewer.close(); });

// ---------------- upload: lossless, chunked, hash-verified ----------------
// No re-encoding — the original bytes go through CompressionStream('gzip')
// untouched (reversible with DecompressionStream on the way out), sliced into
// pieces small enough for one D1 row, uploaded with a small concurrency pool,
// and tied together by a manifest hash the server recomputes independently.
const CHUNK_BYTES = 1_500_000;
const UPLOAD_CONCURRENCY = 5;
const MAX_FILE_BYTES = 300 * 1024 * 1024; // keeps one upload well inside the 5GB D1 free-tier quota
const MAX_CHUNKS = 220;

async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function manifestHashOf(hexHashes) {
  return sha256Hex(new TextEncoder().encode(hexHashes.join('')));
}

// Runs async thunks with at most `limit` in flight at once.
async function runPool(thunks, limit) {
  const executing = new Set();
  const results = [];
  for (const thunk of thunks) {
    const p = thunk().then((r) => { executing.delete(p); return r; }, (e) => { executing.delete(p); throw e; });
    executing.add(p);
    results.push(p);
    if (executing.size >= limit) await Promise.race(executing);
  }
  return Promise.all(results);
}

async function postWithRetry(url, { headers, body }, attempts = 3) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      const r = await fetch(url, { method: 'POST', headers, body });
      if (r.ok) return r;
      if (r.status === 409 && i < attempts - 1) continue; // hash mismatch in transit — retry the same chunk
      throw new Error((await r.json().catch(() => ({}))).error || `upload failed (${r.status})`);
    } catch (ex) {
      lastErr = ex;
      if (i < attempts - 1) await new Promise((res) => setTimeout(res, 300 * (i + 1)));
    }
  }
  throw lastErr;
}

$('#file').addEventListener('change', async (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  for (const file of files) await handleFile(file);
});

const drop = $('#dropLabel');
['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('dragging'); }));
['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('dragging'); }));
drop.addEventListener('drop', async (e) => {
  for (const file of [...e.dataTransfer.files]) await handleFile(file);
});

async function handleFile(file) {
  const bar = $('#uploadProgress');
  const err = $('#uploadError');
  err.textContent = '';
  bar.hidden = false;
  bar.value = 0;

  if (file.size > MAX_FILE_BYTES) {
    err.textContent = 'that file is bigger than the 300MB per-item cap.';
    bar.hidden = true;
    return;
  }

  const kind = file.type.startsWith('video/') ? 'video' : 'image';
  let mediaId = null;

  try {
    const initR = await fetch('/api/upload/init', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind, mime: file.type || (kind === 'video' ? 'video/mp4' : 'image/jpeg') }),
    });
    if (!initR.ok) throw new Error((await initR.json().catch(() => ({}))).error || 'could not start upload.');
    ({ mediaId } = await initR.json());

    // Count bytes read from the ORIGINAL file as they pass through, for an
    // honest progress bar — the compressed size isn't known until the end.
    let bytesRead = 0;
    const counter = new TransformStream({
      transform(chunk, controller) {
        bytesRead += chunk.byteLength;
        bar.value = Math.min(99, Math.round((bytesRead / file.size) * 100));
        controller.enqueue(chunk);
      },
    });

    const compressed = file.stream().pipeThrough(counter).pipeThrough(new CompressionStream('gzip'));
    const reader = compressed.getReader();

    let idx = 0;
    let carry = new Uint8Array(0);
    const hashes = [];
    const uploads = [];

    const flush = (buf) => {
      const i = idx++;
      if (i >= MAX_CHUNKS) throw new Error('file too large once compressed — try a shorter clip.');
      uploads.push(() => sha256Hex(buf).then((hash) => {
        hashes[i] = hash;
        return postWithRetry(`/api/upload/${mediaId}/chunk`, {
          headers: { 'content-type': 'application/octet-stream', 'x-chunk-index': String(i), 'x-chunk-hash': hash },
          body: buf,
        });
      }));
    };

    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      let data = value;
      if (carry.length) {
        const merged = new Uint8Array(carry.length + data.length);
        merged.set(carry);
        merged.set(data, carry.length);
        data = merged;
        carry = new Uint8Array(0);
      }
      let offset = 0;
      while (data.length - offset >= CHUNK_BYTES) {
        flush(data.slice(offset, offset + CHUNK_BYTES));
        offset += CHUNK_BYTES;
      }
      carry = data.slice(offset);
    }
    if (carry.length) flush(carry);

    await runPool(uploads, UPLOAD_CONCURRENCY);
    bar.value = 100;

    const manifestHash = await manifestHashOf(hashes);
    const completeR = await fetch(`/api/upload/${mediaId}/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chunkCount: idx, manifestHash }),
    });
    if (!completeR.ok) throw new Error((await completeR.json().catch(() => ({}))).error || 'upload could not be verified.');
    renderCard(await completeR.json());
  } catch (ex) {
    err.textContent = ex.message || 'upload failed.';
  } finally {
    bar.hidden = true;
  }
}

// ---------------- live "someone posted" notifications ----------------
// Free, serverless, fire-and-forget pub/sub via ntfy.sh — no account, no server push infra.
// Server publishes to this topic on every verified upload (see functions/api/upload/[id]/complete.js).
function subscribeToUpdates() {
  if (!('EventSource' in window)) return;
  const topic = document.querySelector('meta[name="ntfy-topic"]')?.content;
  if (!topic) return;
  const es = new EventSource(`https://ntfy.sh/${topic}/sse`);
  es.onmessage = (e) => {
    try {
      const msg = JSON.parse(e.data);
      if (msg.event === 'message') {
        status.textContent = msg.message || 'new post';
        cursor = null;
        gallery.innerHTML = '';
        loadMore(true);
      }
    } catch { /* ignore malformed pings */ }
  };
}

// ---------------- invite a friend ----------------
// Anyone already on the wall can mint a one-time link for someone specific —
// see functions/api/invites.js. Single-use and attributed to whoever made it,
// so the wall grows one friend at a time rather than however a link spreads.
function inviteLink(code) {
  return `${location.origin}/?invite=${code}`;
}

async function loadInvites() {
  try {
    const r = await fetch('/api/invites');
    if (!r.ok) return;
    const { items } = await r.json();
    const list = $('#inviteList');
    list.innerHTML = '';
    for (const it of items) list.append(inviteEntry(it));
  } catch { /* the panel just stays empty until the next successful load */ }
}

function inviteEntry(it) {
  const li = document.createElement('li');
  if (it.usedBy) {
    const span = document.createElement('span');
    span.className = 'inviteUsed';
    span.textContent = `used by ${it.usedBy}`;
    li.append(span);
    return li;
  }
  const link = document.createElement('span');
  link.className = 'inviteLink';
  link.textContent = inviteLink(it.code);
  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.textContent = 'copy';
  copyBtn.addEventListener('click', () => copyInviteLink(it.code, copyBtn));
  li.append(link, copyBtn);
  return li;
}

async function copyInviteLink(code, btn) {
  const link = inviteLink(code);
  const original = btn.textContent;
  try {
    await navigator.clipboard.writeText(link);
    btn.textContent = 'copied!';
  } catch {
    window.prompt('copy this link:', link);
    btn.textContent = original;
    return;
  }
  setTimeout(() => { btn.textContent = original; }, 1500);
}

$('#createInvite').addEventListener('click', async () => {
  const err = $('#inviteError');
  err.textContent = '';
  try {
    const r = await fetch('/api/invites', { method: 'POST' });
    if (!r.ok) throw new Error(await describeError(r, 'could not create invite link.'));
    const { code } = await r.json();
    $('#inviteList').prepend(inviteEntry({ code, usedBy: null }));
  } catch (ex) {
    err.textContent = ex.message;
  }
});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

boot();
