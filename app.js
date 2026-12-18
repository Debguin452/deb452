// deb452 — plain client, no framework, no build step needed to run it.
const $ = (sel) => document.querySelector(sel);

const status = $('#status');
const loginDialog = $('#loginDialog');
const registerDialog = $('#registerDialog');
const app = $('#app');
const logoutBtn = $('#logoutBtn');
const gallery = $('#gallery');
const viewer = $('#viewer');
const viewerBody = $('#viewerBody');
const cardTpl = $('#cardTemplate');

let cursor = null;
let me = null;

// ---------------- session ----------------
async function boot() {
  try {
    const r = await fetch('/api/auth/me');
    if (r.ok) {
      me = (await r.json()).user;
      enterApp();
      return;
    }
  } catch { /* offline — fall through to login */ }
  loginDialog.showModal();
}

function enterApp() {
  loginDialog.close();
  registerDialog.close();
  app.hidden = false;
  logoutBtn.hidden = false;
  status.textContent = `signed in as ${me}`;
  loadMore(true);
  subscribeToUpdates();
}

$('#loginForm').addEventListener('submit', async (e) => {
  const fd = new FormData(e.target);
  const r = await fetch('/api/auth/login', { method: 'POST', body: JSON.stringify(Object.fromEntries(fd)), headers: { 'content-type': 'application/json' } });
  if (!r.ok) {
    e.preventDefault();
    $('#loginError').textContent = r.status === 429 ? 'too many attempts — wait a bit.' : 'wrong username or password.';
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

logoutBtn.addEventListener('click', async () => {
  await fetch('/api/auth/logout', { method: 'POST' });
  location.reload();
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

// ---------------- upload + client-side compression ----------------
$('#file').addEventListener('change', async (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  for (const file of files) await handleFile(file);
});

const drop = $('#dropLabel');
['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('dragging'); }));
['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('dragging'); }));
drop.addEventListener('drop', async (e) => {
  for (const file of [...e.dataTransfer.files]) await handleFile(file);
});

async function handleFile(file) {
  const bar = $('#uploadProgress');
  const err = $('#uploadError');
  err.textContent = '';
  bar.hidden = false;
  bar.value = 0;
  try {
    const { blob, kind } = file.type.startsWith('video/')
      ? await compressVideo(file)
      : await compressImage(file);
    if (blob.size > 6 * 1024 * 1024) throw new Error('still too large after compression (6MB cap).');
    await uploadBlob(blob, kind, (pct) => bar.value = pct);
  } catch (ex) {
    err.textContent = ex.message || 'upload failed.';
  } finally {
    bar.hidden = true;
  }
}

// Downscale + re-encode to WebP on a canvas. Keeps things tiny for D1 storage.
async function compressImage(file, maxDim = 1600, quality = 0.72) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
  const canvas = new OffscreenCanvas(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const blob = await canvas.convertToBlob({ type: 'image/webp', quality });
  return { blob, kind: 'image' };
}

// Re-encode video at a small size / low bitrate / short duration via MediaRecorder,
// so it fits comfortably inside a D1 row. Audio is dropped to save space.
async function compressVideo(file, maxDim = 640, maxSeconds = 20, bitrate = 700_000) {
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.src = url;
  video.muted = true;
  video.playsInline = true;
  await new Promise((res) => (video.onloadedmetadata = res));

  const scale = Math.min(1, maxDim / Math.max(video.videoWidth, video.videoHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(video.videoWidth * scale) || maxDim;
  canvas.height = Math.round(video.videoHeight * scale) || maxDim;
  const ctx = canvas.getContext('2d');

  const stream = canvas.captureStream(24);
  const chunks = [];
  const mime = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']
    .find((m) => MediaRecorder.isTypeSupported(m)) || 'video/webm';
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: bitrate });
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);

  const done = new Promise((res) => (rec.onstop = res));
  video.currentTime = 0;
  await video.play();
  rec.start();

  const start = performance.now();
  await new Promise((res) => {
    const tick = () => {
      if (video.ended || (performance.now() - start) / 1000 >= maxSeconds) return res();
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      requestAnimationFrame(tick);
    };
    tick();
  });
  rec.stop();
  video.pause();
  URL.revokeObjectURL(url);
  await done;
  return { blob: new Blob(chunks, { type: mime }), kind: 'video' };
}

function uploadBlob(blob, kind, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/upload');
    xhr.setRequestHeader('content-type', blob.type);
    xhr.setRequestHeader('x-kind', kind);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.round((e.loaded / e.total) * 100));
    xhr.onload = () => {
      if (xhr.status === 429) return reject(new Error('slow down — upload limit reached, try again shortly.'));
      if (xhr.status >= 300) return reject(new Error('upload rejected by server.'));
      const item = JSON.parse(xhr.responseText);
      renderCard(item);
      resolve();
    };
    xhr.onerror = () => reject(new Error('network error.'));
    xhr.send(blob);
  });
}

// ---------------- live "someone posted" notifications ----------------
// Free, serverless, fire-and-forget pub/sub via ntfy.sh — no account, no server push infra.
// Server publishes to this topic on every successful upload (see functions/api/upload.js).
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

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

boot();
