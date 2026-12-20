// deb452 — plain client, no framework, no build step needed to run it.
const $ = (sel, root = document) => root.querySelector(sel);
const CHUNK_SIZE = 1_500_000; // must match functions/api/upload/init.js

const status = $('#status');
const toastEl = $('#toast');
const landing = $('#landing');
const loginDialog = $('#loginDialog');
const registerDialog = $('#registerDialog');
const app = $('#app');
const logoutBtn = $('#logoutBtn');
const signInNav = $('#signInNav');
const inviteBtn = $('#inviteBtn');
const mobileInvite = $('#mobileInvite');
const feed = $('#feed');
const viewer = $('#viewer');
const viewerBody = $('#viewerBody');
const postTpl = $('#postTemplate');
const mobileBar = $('#mobileBar');
const mobileUpload = $('#mobileUpload');
const composeDialog = $('#composeDialog');
const fab = $('#fab');
const memoriesSection = $('#memories');
const memoriesReel = $('#memoriesReel');
const monthPicker = $('#monthPicker');
const filterBreadcrumb = $('#filterBreadcrumb');
const filterWho = $('#filterWho');

let filter = { user: null, month: null };
const mobileLogout = $('#mobileLogout');
const mobileHome = $('#mobileHome');

let cursor = null;
let me = null;

function toast(msg, ms = 2600) {
  status.textContent = msg;
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => toastEl.classList.remove('show'), ms);
}

// ---------------- session ----------------
async function boot() {
  loadPulse();
  loadGuestbook();
  mobileBar.hidden = false;

  // A friend-shared invite link looks like /?invite=CODE — prefill it into
  // the register form so whoever opens it doesn't have to be told the code
  // separately, then tidy the URL so it doesn't linger in history/shares.
  const params = new URLSearchParams(location.search);
  const invite = params.get('invite');
  if (invite) {
    $('#ri').value = invite;
    history.replaceState(null, '', location.pathname);
  }

  try {
    const r = await fetch('/api/auth/me');
    if (r.ok) {
      me = (await r.json()).user;
      enterApp();
      return;
    }
  } catch { /* offline/unconfigured — stay on the public landing */ }
  showSignedOut();
  if (invite) registerDialog.showModal();
}

function showSignedOut() {
  landing.hidden = false;
  app.hidden = true;
  logoutBtn.hidden = true;
  inviteBtn.hidden = true;
  mobileInvite.hidden = true;
  signInNav.hidden = false;
  mobileLogout.textContent = 'sign in';
  mobileHome.textContent = 'home';
}

function enterApp() {
  loginDialog.close();
  registerDialog.close();
  landing.hidden = true;
  app.hidden = false;
  signInNav.hidden = true;
  logoutBtn.hidden = false;
  inviteBtn.hidden = false;
  mobileInvite.hidden = false;
  mobileLogout.textContent = 'log out';
  mobileHome.textContent = 'feed';
  toast(`signed in as ${me}`);
  loadMore(true);
  loadMemories();
  subscribeToUpdates();
}

async function loadMemories() {
  try {
    const r = await fetch('/api/memories');
    const d = r.ok ? await r.json() : { items: [] };
    if (!d.items.length) { memoriesSection.hidden = true; return; }
    memoriesSection.hidden = !!(filter.user || filter.month);
    memoriesReel.innerHTML = d.items.map((item) => `
      <button class="memoryItem" type="button" data-id="${item.id}" data-kind="${item.kind}">
        ${item.kind === 'video' ? `<video muted src="/api/media/${item.id}"></video>` : `<img loading="lazy" src="/api/media/${item.id}" alt="">`}
        <span>${item.yearsAgo}y ago</span>
      </button>`).join('');
    memoriesReel.querySelectorAll('.memoryItem').forEach((btn, i) => {
      btn.addEventListener('click', () => openViewer(d.items[i], `/api/media/${d.items[i].id}`));
    });
  } catch { /* memories are a bonus, never block the feed over it */ }
}

signInNav.addEventListener('click', () => loginDialog.showModal());

$('#loginForm').addEventListener('submit', async (e) => {
  const fd = new FormData(e.target);
  const r = await fetch('/api/auth/login', { method: 'POST', body: JSON.stringify(Object.fromEntries(fd)), headers: { 'content-type': 'application/json' } });
  if (!r.ok) {
    e.preventDefault();
    const body = await r.json().catch(() => ({}));
    $('#loginError').textContent = r.status === 429 ? 'too many attempts — wait a bit.' : (body.error === 'server error' ? `server not ready: ${body.detail || 'check setup'}` : 'wrong username or password.');
    return;
  }
  me = (await r.json()).user;
  enterApp();
});

$('#showRegister').addEventListener('click', () => { loginDialog.close(); registerDialog.showModal(); });
$('#backToLogin').addEventListener('click', () => { registerDialog.close(); loginDialog.showModal(); });

$('#registerForm').addEventListener('submit', async (e) => {
  const fd = new FormData(e.target);
  const r = await fetch('/api/auth/register', { method: 'POST', body: JSON.stringify(Object.fromEntries(fd)), headers: { 'content-type': 'application/json' } });
  if (!r.ok) {
    e.preventDefault();
    $('#registerError').textContent = (await r.json().catch(() => ({}))).error || 'could not create account.';
    return;
  }
  me = (await r.json()).user;
  enterApp();
});

logoutBtn.addEventListener('click', doLogout);
mobileLogout.addEventListener('click', () => (me ? doLogout() : loginDialog.showModal()));
mobileUpload.addEventListener('click', () => (me ? composeDialog.showModal() : loginDialog.showModal()));
fab.addEventListener('click', () => composeDialog.showModal());
$('#composeClose').addEventListener('click', () => composeDialog.close());
mobileHome.addEventListener('click', () => window.scrollTo({ top: 0, behavior: 'smooth' }));

async function doLogout() {
  await fetch('/api/auth/logout', { method: 'POST' });
  location.reload();
}

// ---------------- invite link: one shared link, not per-friend ----------------
async function shareInviteLink() {
  try {
    const r = await fetch('/api/invite-link');
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { toast(d.error || 'could not get invite link'); return; }
    if (navigator.share) {
      await navigator.share({ title: 'join deb452', url: d.link }).catch(() => {});
      return;
    }
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(d.link);
      toast('invite link copied — send it to a friend');
    } else {
      window.prompt('copy this invite link:', d.link);
    }
  } catch {
    toast('network error — try again');
  }
}

$('#inviteBtn').addEventListener('click', shareInviteLink);
$('#mobileInvite').addEventListener('click', shareInviteLink);

// ---------------- public landing: pulse + guestbook ----------------
async function loadPulse() {
  const pulse = $('#pulse');
  try {
    const r = await fetch('/api/public/stats');
    const d = await r.json();
    pulse.textContent = `${d.memories} memories shared \u00b7 ${d.friends} friends in \u00b7 ${d.latestAt ? 'last one ' + relTime(d.latestAt) : 'none yet'}`;
  } catch {
    pulse.textContent = '';
  }
}

async function loadGuestbook() {
  const list = $('#guestbookList');
  try {
    const r = await fetch('/api/public/guestbook');
    const d = await r.json();
    list.ariaBusy = 'false';
    list.innerHTML = '';
    for (const e of d.entries) list.insertAdjacentHTML('beforeend', guestbookRow(e));
  } catch {
    list.ariaBusy = 'false';
  }
}

function guestbookRow(e) {
  return `<li><b>${escapeHtml(e.name)}</b>${escapeHtml(e.message)}</li>`;
}

$('#guestbookForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const err = $('#guestbookError');
  err.textContent = '';
  const r = await fetch('/api/public/guestbook', { method: 'POST', body: JSON.stringify(Object.fromEntries(fd)), headers: { 'content-type': 'application/json' } });
  if (!r.ok) {
    err.textContent = r.status === 429 ? 'only a few signs a day — come back tomorrow.' : 'could not post that.';
    return;
  }
  const entry = await r.json();
  $('#guestbookList').insertAdjacentHTML('afterbegin', guestbookRow(entry));
  e.target.reset();
});

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------------- feed ----------------
function showSkeletons(n = 2) {
  for (let i = 0; i < n; i++) {
    const s = document.createElement('div');
    s.className = 'post skeleton';
    s.dataset.skeleton = '1';
    feed.appendChild(s);
  }
}
function clearSkeletons() { feed.querySelectorAll('[data-skeleton]').forEach((n) => n.remove()); }

function setFilter(next) {
  filter = { ...filter, ...next };
  cursor = null;
  feed.innerHTML = '';
  filterBreadcrumb.hidden = !filter.user;
  if (filter.user) filterWho.textContent = filter.user;
  memoriesSection.hidden = !!(filter.user || filter.month);
  loadMore(true);
}
$('#clearFilter').addEventListener('click', () => setFilter({ user: null }));
monthPicker.addEventListener('change', () => setFilter({ month: monthPicker.value || null }));

async function loadMore(first = false) {
  feed.ariaBusy = 'true';
  showSkeletons();
  const url = new URL('/api/photos', location.origin);
  if (cursor) url.searchParams.set('cursor', cursor);
  if (filter.user) url.searchParams.set('user', filter.user);
  if (filter.month) url.searchParams.set('month', filter.month);
  let data;
  try {
    const r = await fetch(url);
    data = r.ok ? await r.json() : { items: [], nextCursor: null };
  } catch {
    data = { items: [], nextCursor: null };
  }
  clearSkeletons();
  for (const item of data.items) renderPost(item);
  cursor = data.nextCursor;
  $('#loadMoreWrap').hidden = !cursor;
  feed.ariaBusy = 'false';
}
$('#loadMore').addEventListener('click', () => loadMore());

function renderPost(item, { prepend = false } = {}) {
  const node = postTpl.content.cloneNode(true);
  const article = node.querySelector('.post');
  article.dataset.id = item.id;

  const img = node.querySelector('img');
  const video = node.querySelector('video');
  const src = `/api/media/${item.id}`;
  if (item.kind === 'video') {
    video.hidden = false; video.src = src; img.remove();
  } else {
    img.src = src; img.alt = item.caption || `photo from ${item.user}`; video.remove();
  }

  const who = node.querySelector('.who');
  who.textContent = item.user;
  who.addEventListener('click', () => setFilter({ user: item.user }));
  const time = node.querySelector('.when');
  time.textContent = relTime(item.createdAt);
  time.dateTime = new Date(item.createdAt).toISOString();

  const caption = node.querySelector('.caption');
  caption.innerHTML = item.caption ? `<span class="who">${escapeHtml(item.user)}</span>${escapeHtml(item.caption)}` : '';

  const loveBtn = node.querySelector('.loveBtn');
  loveBtn.setAttribute('aria-pressed', String(!!item.loved));
  node.querySelector('.loveCount').textContent = item.loveCount;
  loveBtn.addEventListener('click', () => toggleLove(item.id, loveBtn));

  node.querySelector('.commentCount').textContent = item.commentCount;
  const commentSection = node.querySelector('.commentSection');
  node.querySelector('.commentToggle').addEventListener('click', () => toggleComments(item.id, commentSection));
  node.querySelector('.commentForm').addEventListener('submit', (e) => submitComment(e, item.id, commentSection));

  node.querySelector('.postMedia').addEventListener('click', () => openViewer(item, src));

  if (prepend) feed.prepend(node); else feed.appendChild(node);
}

async function toggleLove(id, btn) {
  btn.disabled = true;
  try {
    const r = await fetch(`/api/media/${id}/love`, { method: 'POST' });
    if (!r.ok) return;
    const d = await r.json();
    btn.setAttribute('aria-pressed', String(d.loved));
    btn.parentElement.querySelector('.loveCount').textContent = d.count;
  } finally {
    btn.disabled = false;
  }
}

async function toggleComments(id, section) {
  section.hidden = !section.hidden;
  if (section.hidden || section.dataset.loaded) return;
  const list = section.querySelector('.commentList');
  list.innerHTML = '<li>loading\u2026</li>';
  const r = await fetch(`/api/media/${id}/comments`);
  const d = r.ok ? await r.json() : { comments: [] };
  list.innerHTML = d.comments.length
    ? d.comments.map((c) => `<li><b>${escapeHtml(c.user)}</b>${escapeHtml(c.text)}</li>`).join('')
    : '<li>no comments yet.</li>';
  section.dataset.loaded = '1';
}

async function submitComment(e, id, section) {
  e.preventDefault();
  const input = e.target.querySelector('input');
  const text = input.value.trim();
  if (!text) return;
  const r = await fetch(`/api/media/${id}/comments`, { method: 'POST', body: JSON.stringify({ text }), headers: { 'content-type': 'application/json' } });
  if (!r.ok) { toast('comment failed \u2014 try again'); return; }
  const c = await r.json();
  const list = section.querySelector('.commentList');
  if (list.children.length === 1 && list.textContent.includes('no comments')) list.innerHTML = '';
  list.insertAdjacentHTML('beforeend', `<li><b>${escapeHtml(c.user)}</b>${escapeHtml(c.text)}</li>`);
  const countOut = document.querySelector(`.post[data-id="${id}"] .commentCount`);
  if (countOut) countOut.textContent = Number(countOut.textContent) + 1;
  input.value = '';
}

function relTime(ts) {
  const s = Math.max(1, Math.floor((Date.now() - ts) / 1000));
  const units = [[31536000, 'y'], [2592000, 'mo'], [86400, 'd'], [3600, 'h'], [60, 'm']];
  for (const [secs, label] of units) if (s >= secs) return `${Math.floor(s / secs)}${label} ago`;
  return 'just now';
}

// ---------------- full-bleed, zoomable viewer ----------------
function openViewer(item, src) {
  const isVideo = item.kind === 'video';
  viewerBody.innerHTML = isVideo
    ? `<video src="${src}" controls autoplay playsinline></video>`
    : `<img src="${src}" alt="">`;
  if (!isVideo) enableZoom(viewerBody.querySelector('img'));
  if (document.startViewTransition) document.startViewTransition(() => viewer.showModal());
  else viewer.showModal();
}
// Pinch-to-zoom (two pointers), drag-to-pan once zoomed, and a double-tap/
// double-click shortcut to 2.5x — all plain Pointer Events, no library.
function enableZoom(img) {
  const pointers = new Map();
  let scale = 1, startScale = 1, startDist = 0;
  let tx = 0, ty = 0, dragStart = null;

  function apply() {
    img.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
    img.classList.toggle('zoomed', scale > 1.01);
  }
  function dist() {
    const [a, b] = [...pointers.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  img.addEventListener('pointerdown', (e) => {
    img.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) { startDist = dist(); startScale = scale; }
    else if (scale > 1) { dragStart = { x: e.clientX - tx, y: e.clientY - ty }; img.classList.add('panning'); }
  });

  img.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {
      scale = Math.min(5, Math.max(1, startScale * (dist() / startDist)));
      apply();
    } else if (dragStart) {
      tx = e.clientX - dragStart.x; ty = e.clientY - dragStart.y;
      apply();
    }
  });

  function release(e) {
    pointers.delete(e.pointerId);
    dragStart = null;
    img.classList.remove('panning');
    if (scale <= 1.01) { scale = 1; tx = 0; ty = 0; apply(); }
  }
  img.addEventListener('pointerup', release);
  img.addEventListener('pointercancel', release);

  function toggleZoom() {
    scale = scale > 1 ? 1 : 2.5;
    tx = 0; ty = 0;
    apply();
  }
  img.addEventListener('dblclick', toggleZoom);
  let lastTap = 0;
  img.addEventListener('pointerup', () => {
    const now = Date.now();
    if (now - lastTap < 300) toggleZoom();
    lastTap = now;
  });
}

$('#viewerClose').addEventListener('click', () => viewer.close());
viewer.addEventListener('click', (e) => { if (e.target === viewer) viewer.close(); });

// ---------------- upload: lossless, chunked, hash-verified ----------------
$('#uploadForm').addEventListener('submit', (e) => e.preventDefault()); // Enter in the caption field must not submit/reload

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

async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Streams the file through gzip (lossless \u2014 no pixels, frames, or audio
// touched) and slices the *compressed* output into fixed-size chunks without
// O(n^2) re-copying, so this stays fast even at 300MB.
async function losslessChunks(file) {
  const reader = file.stream().pipeThrough(new CompressionStream('gzip')).getReader();
  const pending = [];
  let pendingLen = 0;
  const chunks = [];

  function emit(size) {
    const out = new Uint8Array(size);
    let offset = 0;
    while (offset < size) {
      const head = pending[0];
      const need = size - offset;
      if (head.length <= need) {
        out.set(head, offset);
        offset += head.length;
        pending.shift();
      } else {
        out.set(head.subarray(0, need), offset);
        pending[0] = head.subarray(need);
        offset += need;
      }
    }
    pendingLen -= size;
    return out;
  }

  while (true) {
    const { done, value } = await reader.read();
    if (value && value.length) {
      pending.push(value);
      pendingLen += value.length;
      while (pendingLen >= CHUNK_SIZE) chunks.push(emit(CHUNK_SIZE));
    }
    if (done) {
      if (pendingLen) chunks.push(emit(pendingLen));
      break;
    }
  }
  return chunks;
}

async function uploadChunksParallel(mediaId, chunks, onProgress, concurrency = 5) {
  let next = 0, completed = 0;
  const hashes = new Array(chunks.length);

  async function worker() {
    while (next < chunks.length) {
      const i = next++;
      const hash = await sha256Hex(chunks[i]);
      hashes[i] = hash;
      await uploadOneChunk(mediaId, i, chunks[i], hash);
      completed++;
      onProgress(completed, chunks.length);
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, chunks.length) }, worker));
  return hashes;
}

async function uploadOneChunk(mediaId, index, bytes, hash, retries = 3) {
  const r = await fetch('/api/upload/chunk', {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream', 'x-media-id': String(mediaId), 'x-chunk-index': String(index), 'x-chunk-hash': hash },
    body: bytes,
  }).catch(() => null);
  if (!r || !r.ok) {
    if (retries > 0) return uploadOneChunk(mediaId, index, bytes, hash, retries - 1);
    throw new Error(`chunk ${index} failed after retries`);
  }
}

async function handleFile(file) {
  const bar = $('#uploadProgress');
  const stage = $('#uploadStage');
  const err = $('#uploadError');
  const caption = $('#caption').value.trim();
  err.textContent = '';
  bar.hidden = false; bar.value = 0;
  stage.hidden = false;

  try {
    const kind = file.type.startsWith('video/') ? 'video' : 'image';

    stage.textContent = 'starting\u2026';
    const initRes = await fetch('/api/upload/init', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind, mime: file.type || (kind === 'video' ? 'video/mp4' : 'image/jpeg'), originalSize: file.size, caption }),
    });
    if (!initRes.ok) throw new Error((await initRes.json().catch(() => ({}))).error || 'could not start upload');
    const { mediaId } = await initRes.json();

    stage.textContent = 'compressing (lossless)\u2026';
    const chunks = await losslessChunks(file);

    stage.textContent = `uploading 0/${chunks.length} pieces\u2026`;
    const hashes = await uploadChunksParallel(mediaId, chunks, (done, total) => {
      bar.value = Math.round((done / total) * 100);
      stage.textContent = `uploading ${done}/${total} pieces\u2026`;
    });

    stage.textContent = 'verifying\u2026';
    const manifestSha256 = await sha256Hex(new TextEncoder().encode(hashes.join(',')));
    const completeRes = await fetch('/api/upload/complete', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mediaId, manifestSha256 }),
    });
    if (!completeRes.ok) throw new Error((await completeRes.json().catch(() => ({}))).error || 'could not finish upload');

    renderPost({ id: mediaId, user: me, kind, caption, createdAt: Date.now(), loveCount: 0, loved: false, commentCount: 0 }, { prepend: true });
    $('#caption').value = '';
    composeDialog.close();
    toast('posted!');
  } catch (ex) {
    err.textContent = ex.message || 'upload failed.';
  } finally {
    bar.hidden = true;
    stage.hidden = true;
  }
}

// ---------------- live "someone posted" notifications ----------------
// Free, serverless, fire-and-forget pub/sub via ntfy.sh \u2014 no account, no server push infra.
function subscribeToUpdates() {
  if (!('EventSource' in window)) return;
  const topic = document.querySelector('meta[name="ntfy-topic"]')?.content;
  if (!topic) return;
  const es = new EventSource(`https://ntfy.sh/${topic}/sse`);
  es.onmessage = (e) => {
    try {
      const msg = JSON.parse(e.data);
      if (msg.event === 'message') {
        toast(msg.message || 'new post');
        cursor = null;
        feed.innerHTML = '';
        loadMore(true);
      }
    } catch { /* ignore malformed pings */ }
  };
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

boot();
