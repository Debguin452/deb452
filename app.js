const $ = (s) => document.querySelector(s);
const REACTIONS = ['❤️', '😂', '😮', '😢', '👍'];
const NS = 'http://www.w3.org/2000/svg';

function h(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v != null) e.setAttribute(k, v);
  }
  e.append(...kids.flat().filter((x) => x != null));
  return e;
}

function icon(name, cls = '') {
  const s = document.createElementNS(NS, 'svg');
  s.setAttribute('class', `ic ${cls}`);
  s.innerHTML = `<use href="#i-${name}"/>`;
  return s;
}

function toast(msg, kind = 'ok', ms = 3500) {
  const t = h('div', { class: `toast ${kind}` }, icon(kind === 'err' ? 'x' : kind === 'warn' ? 'link' : 'check'), msg);
  $('#toasts').append(t);
  setTimeout(() => t.remove(), ms);
}

async function busy(btn, fn) {
  const spin = icon('spin', 'spin');
  btn.disabled = true;
  btn.prepend(spin);
  try { return await fn(); } finally { spin.remove(); btn.disabled = false; }
}

async function api(url, method = 'GET', data) {
  let r;
  try {
    r = await fetch(url, {
      method,
      headers: data ? { 'content-type': 'application/json' } : undefined,
      body: data ? JSON.stringify(data) : undefined,
    });
  } catch {
    throw new Error('No connection. Check your internet and try again.');
  }
  const j = await r.json().catch(() => null);
  if (!r.ok) {
    throw new Error(j?.error || (r.status === 429 ? 'Too many tries. Wait a minute and try again.' : `Server problem (${r.status}). Please try again.`));
  }
  return j;
}

const ago = (ts) => {
  const s = Math.max(1, Math.floor((Date.now() - ts) / 1000));
  for (const [n, l] of [[31536000, 'y'], [2592000, 'mo'], [86400, 'd'], [3600, 'h'], [60, 'm']]) if (s >= n) return `${Math.floor(s / n)}${l} ago`;
  return 'just now';
};

let me = null;
let tab = 'wall';
let filterUser = null;
let cursor = null;
const seen = new Map();

document.addEventListener('contextmenu', (e) => { if (e.target.closest('.tile, .stage')) e.preventDefault(); });
document.addEventListener('dragstart', (e) => { if (e.target.closest('.tile, .stage')) e.preventDefault(); });

async function boot() {
  const code = new URLSearchParams(location.search).get('invite');
  if (code) history.replaceState(null, '', location.pathname);
  try {
    const r = await fetch('/api/auth/me');
    if (r.ok) { me = (await r.json()).user; return enterApp(); }
  } catch { /* offline: show the landing page */ }
  $('#landing').hidden = false;
  loadPulse();
  if (code) { $('#ri').value = code; $('#registerDialog').showModal(); }
}

function enterApp() {
  for (const d of document.querySelectorAll('dialog')) d.close();
  $('#landing').hidden = true;
  $('#app').hidden = false;
  show('wall');
  listenForNew();
  notices();
}

const bytes = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : `${Math.round(n / 1e3)} KB`);

async function loadPulse() {
  try {
    const d = await (await fetch('/api/public/pulse')).json();
    $('#pUsers').textContent = d.users;
    $('#pMedia').textContent = d.media;
    $('#pBytes').textContent = bytes(d.bytes);
  } catch { /* the page works without the numbers */ }
}

function left(ts) {
  const m = Math.round((ts - Date.now()) / 60000);
  if (m <= 0) return null;
  return m < 60 ? `${m} min` : m < 1440 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} days`;
}

async function notices() {
  const key = `seen:${me}`;
  let last = 0;
  try { last = Number(localStorage.getItem(key)) || 0; localStorage.setItem(key, String(Date.now())); } catch { /* storage blocked */ }
  try {
    const [{ items: friends }, { items: invites }] = await Promise.all([api('/api/friends'), api('/api/invites')]);
    const mine = new Set(invites.filter((i) => i.usedBy).map((i) => i.usedBy));
    if (last) for (const f of friends) if (f.joinedAt > last && f.name !== me) toast(mine.has(f.name) ? `${f.name} joined with your invite link` : `${f.name} joined the wall`, 'ok', 6000);
    for (const i of invites) {
      if (i.usedBy) continue;
      if (i.expiresAt < Date.now()) { if (i.expiresAt > last) toast('One of your invite links expired. Make a new one if you still need it.', 'warn', 7000); }
      else if (i.expiresAt - Date.now() < 86400000) toast(`An invite link of yours expires in ${left(i.expiresAt)}.`, 'warn', 7000);
    }
  } catch { /* notices are a bonus, never block the app */ }
  try {
    if (canNotify() && Notification.permission === 'default' && !localStorage.getItem('notifyTip')) {
      localStorage.setItem('notifyTip', '1');
      toast('Tip: tap the bell at the top to turn on notifications.', 'warn', 7000);
    }
  } catch { /* storage blocked */ }
}

$('#openLogin').onclick = () => $('#loginDialog').showModal();
$('#openRegister').onclick = () => $('#registerDialog').showModal();
for (const b of document.querySelectorAll('[data-switch]')) b.onclick = () => { b.closest('dialog').close(); $(`#${b.dataset.switch}`).showModal(); };
for (const b of document.querySelectorAll('[data-close]')) b.onclick = () => b.closest('dialog').close();

for (const [formId, url] of [['#loginForm', '/api/auth/login'], ['#registerForm', '/api/auth/register']]) {
  $(formId).addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = e.target.querySelector('.err');
    err.textContent = '';
    try {
      await busy(e.submitter, async () => {
        me = (await api(url, 'POST', Object.fromEntries(new FormData(e.target)))).user;
      });
      toast(`Welcome, ${me}!`);
      enterApp();
    } catch (ex) { err.textContent = ex.message; }
  });
}

$('#logoutBtn').onclick = (e) => busy(e.currentTarget, async () => {
  await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
  location.reload();
});

document.querySelectorAll('.tabs button').forEach((b) => { b.onclick = () => { if (b.dataset.tab === 'wall') filterUser = null; show(b.dataset.tab); }; });

function show(name) {
  tab = name;
  for (const v of document.querySelectorAll('.view')) v.hidden = v.id !== name;
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === name));
  document.body.classList.toggle('novfab', name !== 'wall');
  scrollTo(0, 0);
  if (name === 'wall') loadWall(true);
  if (name === 'friends') loadFriends();
  if (name === 'invite') loadInvites();
}

function state(el, node) { el.replaceChildren(...(node ? [node] : [])); }
const spinner = (text) => h('div', { class: 'state' }, icon('spin', 'spin big'), text);

async function loadWall(reset) {
  const grid = $('#grid');
  const box = $('#wallState');
  const chip = $('#filter');
  chip.hidden = !filterUser;
  if (filterUser) chip.replaceChildren(`Posts by ${filterUser}`, h('button', { type: 'button', 'aria-label': 'Show everyone', onclick: () => show('wall') }, icon('x')));
  if (reset) { cursor = null; seen.clear(); grid.replaceChildren(); }
  $('#more').hidden = true;
  state(box, spinner('Loading…'));
  try {
    const u = new URL('/api/photos', location.origin);
    if (cursor) u.searchParams.set('cursor', cursor);
    if (filterUser) u.searchParams.set('user', filterUser);
    const { items, nextCursor } = await api(u);
    for (const it of items) { seen.set(it.id, it); grid.append(tile(it)); }
    cursor = nextCursor;
    $('#more').hidden = !nextCursor;
    state(box, grid.children.length ? null : h('div', {}, icon('image', 'big'), h('p', {}, 'Nothing here yet. Tap the + button to add the first photo or video.')));
  } catch (ex) {
    state(box, h('div', {}, h('p', {}, ex.message), h('button', { class: 'btn', type: 'button', onclick: () => loadWall(reset) }, icon('retry'), 'Try again')));
  }
}
$('#more').onclick = (e) => busy(e.currentTarget, () => loadWall(false));

function counts(it) {
  return [Object.values(it.reactions || {}).reduce((a, b) => a + b, 0), it.comments || 0];
}

function tile(it) {
  const src = `/api/media/${it.id}`;
  const media = it.kind === 'video'
    ? h('video', { src: `${src}#t=0.1`, muted: '', playsinline: '', preload: 'metadata', disablepictureinpicture: '' })
    : h('img', { src, alt: `Photo by ${it.user}`, loading: 'lazy', decoding: 'async', draggable: 'false' });
  const el = h('button', { class: 'tile load', type: 'button', 'data-id': it.id, 'aria-label': `Open post by ${it.user}` }, media);
  const done = () => el.classList.remove('load');
  media.addEventListener(it.kind === 'video' ? 'loadeddata' : 'load', done);
  media.addEventListener('error', () => { done(); el.append(h('div', { class: 'cover' }, 'Could not load')); });
  if (it.kind === 'video') el.append(h('span', { class: 'badge' }, icon('play')));
  el.append(h('div', { class: 'meta' }, h('b', {}, it.user)));
  paintMeta(el, it);
  el.onclick = () => openViewer(it);
  return el;
}

function paintMeta(el, it) {
  const [r, c] = counts(it);
  const meta = el.querySelector('.meta');
  meta.querySelectorAll('span').forEach((s) => s.remove());
  if (r) meta.append(h('span', {}, icon('heart'), String(r)));
  if (c) meta.append(h('span', {}, icon('msg'), String(c)));
}

const refreshTile = (it) => { const el = $(`.tile[data-id="${it.id}"]`); if (el) paintMeta(el, it); };

async function loadFriends() {
  const box = $('#friendList');
  box.replaceChildren(spinner('Loading friends…'));
  try {
    const { items } = await api('/api/friends');
    box.replaceChildren(...items.map((f) => h('div', { class: 'row' },
      h('span', { class: 'avatar' }, f.name[0]),
      h('div', { class: 'grow' }, f.name + (f.name === me ? ' (you)' : ''), h('small', {}, `${f.posts} ${f.posts === 1 ? 'post' : 'posts'} · joined ${new Date(f.joinedAt).toLocaleDateString(undefined, { month: 'short', year: 'numeric' })}`)),
      f.posts ? h('button', { class: 'btn', type: 'button', onclick: () => { filterUser = f.name; show('wall'); } }, 'View') : null)));
  } catch (ex) { box.replaceChildren(h('p', { class: 'err' }, ex.message)); }
}

const link = (code) => `${location.origin}/?invite=${code}`;

async function loadInvites() {
  const box = $('#inviteList');
  box.replaceChildren(spinner('Loading…'));
  try {
    const { items } = await api('/api/invites');
    box.replaceChildren(...items.map(inviteRow));
  } catch (ex) { box.replaceChildren(h('p', { class: 'err' }, ex.message)); }
}

function inviteRow(it) {
  if (it.usedBy) return h('div', { class: 'row' }, icon('check'), h('div', { class: 'grow' }, `${it.usedBy} joined`, h('small', {}, 'This link is used up')));
  const rest = left(it.expiresAt);
  if (!rest) return h('div', { class: 'row' }, icon('x'), h('div', { class: 'grow' }, h('span', { class: 'late' }, 'Expired'), h('small', {}, 'Nobody used this link in time. Create a new one.')));
  const copy = h('button', { class: 'btn', type: 'button' }, icon('copy'), 'Copy');
  copy.onclick = async () => {
    try { await navigator.clipboard.writeText(link(it.code)); } catch { return toast('Could not copy. Press and hold the link to copy it.', 'err'); }
    copy.replaceChildren(icon('check'), 'Copied');
    toast('Link copied');
    setTimeout(() => copy.replaceChildren(icon('copy'), 'Copy'), 2000);
  };
  return h('div', { class: 'row' }, h('div', { class: 'grow' }, link(it.code), h('small', {}, `Waiting for a friend. Expires in ${rest}.`)), copy,
    navigator.share ? h('button', { class: 'btn', type: 'button', 'aria-label': 'Share', onclick: () => navigator.share({ url: link(it.code), title: 'Join me on deb452' }).catch(() => {}) }, icon('share')) : null);
}

$('#createInvite').onclick = (e) => busy(e.currentTarget, async () => {
  try {
    const { code, expiresAt } = await api('/api/invites', 'POST');
    $('#inviteList').prepend(inviteRow({ code, expiresAt }));
    toast('Invite link ready. It works for 7 days.');
  } catch (ex) { toast(ex.message, 'err'); }
});

// ---------- upload ----------
const CHUNK = 1_500_000;
const MAX_BYTES = 300 * 1024 * 1024;
const MAX_CHUNKS = 220;

async function sha256(bytes) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function pool(thunks, limit) {
  const running = new Set();
  const all = [];
  for (const t of thunks) {
    const p = t().finally(() => running.delete(p));
    running.add(p);
    all.push(p);
    if (running.size >= limit) await Promise.race(running).catch(() => {});
  }
  return Promise.all(all);
}

async function post(url, init) {
  let last;
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(url, { method: 'POST', ...init });
      if (r.ok) return r;
      if (r.status === 409 && i < 2) continue;
      throw new Error((await r.json().catch(() => ({}))).error || `Upload failed (${r.status})`);
    } catch (ex) {
      last = ex;
      await new Promise((res) => setTimeout(res, 400 * (i + 1)));
    }
  }
  throw last;
}

async function sendFile(file, onProgress) {
  const kind = file.type.startsWith('video/') ? 'video' : 'image';
  const init = await api('/api/upload/init', 'POST', { kind, mime: file.type || (kind === 'video' ? 'video/mp4' : 'image/jpeg') });
  const id = init.mediaId;
  let read = 0;
  const count = new TransformStream({ transform(c, ctl) { read += c.byteLength; onProgress(Math.min(99, Math.round((read / file.size) * 100))); ctl.enqueue(c); } });
  const reader = file.stream().pipeThrough(count).pipeThrough(new CompressionStream('gzip')).getReader();
  const hashes = [];
  const jobs = [];
  let idx = 0;
  let carry = new Uint8Array(0);
  const flush = (buf) => {
    const i = idx++;
    if (i >= MAX_CHUNKS) throw new Error('This file is too big. Try a shorter clip.');
    jobs.push(() => sha256(buf).then((hash) => { hashes[i] = hash; return post(`/api/upload/${id}/chunk`, { headers: { 'content-type': 'application/octet-stream', 'x-chunk-index': String(i), 'x-chunk-hash': hash }, body: buf }); }));
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    let data = value;
    if (carry.length) { const m = new Uint8Array(carry.length + data.length); m.set(carry); m.set(data, carry.length); data = m; carry = new Uint8Array(0); }
    let o = 0;
    while (data.length - o >= CHUNK) { flush(data.slice(o, o + CHUNK)); o += CHUNK; }
    carry = data.slice(o);
  }
  if (carry.length) flush(carry);
  await pool(jobs, 5);
  const manifestHash = await sha256(new TextEncoder().encode(hashes.join('')));
  return api(`/api/upload/${id}/complete`, 'POST', { chunkCount: idx, manifestHash });
}

$('#file').addEventListener('change', async (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  for (const f of files) await queueUpload(f);
});

async function queueUpload(file) {
  const grid = $('#grid');
  const preview = file.type.startsWith('image/') ? URL.createObjectURL(file) : null;
  const label = h('span', {}, 'Waiting…');
  const cover = h('div', { class: 'cover' }, icon('spin', 'spin big'), label);
  const el = h('div', { class: 'tile' }, preview ? h('img', { src: preview, alt: '' }) : null, cover);
  grid.prepend(el);
  state($('#wallState'), null);
  el.scrollIntoView({ block: 'nearest' });
  if (file.size > MAX_BYTES) return failTile(el, file, 'Too big (300 MB max)');
  try {
    label.textContent = 'Uploading 0%';
    const res = await sendFile(file, (p) => { label.textContent = `Uploading ${p}%`; });
    label.textContent = 'Finishing…';
    const it = { id: res.id, user: me, kind: res.kind, caption: '', createdAt: res.createdAt, comments: 0, reactions: {}, mine: null };
    seen.set(it.id, it);
    el.replaceWith(tile(it));
    toast('Posted! Your friends can see it now.');
  } catch (ex) {
    failTile(el, file, ex.message || 'Upload failed');
  }
}

function failTile(el, file, msg) {
  el.classList.add('fail');
  el.querySelector('.cover').replaceChildren(msg,
    h('button', { class: 'btn', type: 'button', onclick: () => { el.remove(); queueUpload(file); } }, icon('retry'), 'Try again'),
    h('button', { class: 'btn ghost', type: 'button', onclick: () => el.remove() }, 'Remove'));
}

async function pullNew() {
  if (tab !== 'wall' || filterUser) return;
  const { items } = await api('/api/photos');
  for (const it of items.filter((i) => !seen.has(i.id)).reverse()) { seen.set(it.id, it); $('#grid').prepend(tile(it)); }
}

const defaults = { on: false, posts: true, joins: true, comments: true };
const prefs = () => { try { return { ...defaults, ...JSON.parse(localStorage.getItem('notify') || '{}') }; } catch { return { ...defaults }; } };
const savePrefs = (p) => { try { localStorage.setItem('notify', JSON.stringify(p)); } catch { /* storage blocked */ } };
const canNotify = () => 'Notification' in window && 'serviceWorker' in navigator;
const isOn = () => canNotify() && Notification.permission === 'granted' && prefs().on;

async function systemNotify(text, type, force) {
  if (!isOn() || (!force && !prefs()[type])) return false;
  const reg = await navigator.serviceWorker.ready;
  await reg.showNotification('deb452', { body: text, tag: type });
  return true;
}

async function alertUser(text, type) {
  if (!prefs()[type]) return;
  if (document.hidden) { await systemNotify(text, type).catch(() => {}); return; }
  toast(text, 'ok', 6000);
}

function paintNotify() {
  const p = prefs();
  const perm = canNotify() ? Notification.permission : 'unsupported';
  const on = isOn();
  const btn = $('#nToggle');
  btn.hidden = perm === 'unsupported' || perm === 'denied';
  btn.replaceChildren(icon('bell'), on ? 'Turn off notifications' : 'Turn on notifications');
  $('#nStatus').textContent = perm === 'unsupported'
    ? "This browser can't show notifications. On iPhone or iPad, add this site to your Home Screen first, then open it from there."
    : perm === 'denied'
      ? "Notifications are blocked for this site. Open your browser's site settings, allow notifications, then come back here."
      : on ? 'Notifications are on for this device.' : 'Notifications are off. Turn them on to hear about new posts, friends and comments.';
  document.querySelectorAll('#nTypes input').forEach((i) => { i.checked = p[i.dataset.t]; i.disabled = !on; });
  $('#nTest').disabled = !on;
  $('#bellBtn').classList.toggle('on', on);
}

$('#bellBtn').onclick = () => { paintNotify(); $('#nTopic').textContent = document.querySelector('meta[name="ntfy-topic"]')?.content || ''; $('#notifyDialog').showModal(); };
$('#nToggle').onclick = (e) => busy(e.currentTarget, async () => {
  const p = prefs();
  if (isOn()) { p.on = false; savePrefs(p); toast('Notifications turned off'); }
  else if ((await Notification.requestPermission()) === 'granted') { p.on = true; savePrefs(p); toast('Notifications are on'); }
  else toast('Permission was not given. You can change this in your browser settings.', 'warn', 6000);
  paintNotify();
});
document.querySelectorAll('#nTypes input').forEach((i) => { i.onchange = () => { const p = prefs(); p[i.dataset.t] = i.checked; savePrefs(p); }; });
$('#nTest').onclick = (e) => busy(e.currentTarget, async () => {
  try { await systemNotify('This is a test. Notifications work!', 'posts', true); toast('Test sent. Check your notifications.'); }
  catch { toast('Could not show a notification on this device.', 'err'); }
});
$('#nCopy').onclick = async () => {
  try { await navigator.clipboard.writeText($('#nTopic').textContent); toast('Topic copied'); } catch { toast('Could not copy. Press and hold the topic to copy it.', 'err'); }
};

document.addEventListener('visibilitychange', () => { if (!document.hidden && me) pullNew().catch(() => {}); });

function listenForNew() {
  const topic = document.querySelector('meta[name="ntfy-topic"]')?.content;
  if (!topic || !('EventSource' in window)) return;
  new EventSource(`https://ntfy.sh/${topic}/sse`).onmessage = async (e) => {
    try {
      const msg = JSON.parse(e.data);
      if (msg.event !== 'message') return;
      const text = msg.message || '';
      const cm = text.match(/^(\S+) commented on (\S+)'s post$/);
      if (cm) { if (cm[2] === me && cm[1] !== me) alertUser(`${cm[1]} commented on your post`, 'comments'); return; }
      if (text.endsWith('joined the wall')) {
        if (!text.startsWith(`${me} `)) { alertUser(text, 'joins'); if (tab === 'friends') loadFriends(); }
        return;
      }
      if (text.startsWith(`${me} `)) return;
      await pullNew().catch(() => {});
      alertUser(text || 'New post on the wall', 'posts');
    } catch { /* ignore malformed pings */ }
  };
}

// ---------- viewer ----------
const viewer = $('#viewer');
const stage = $('#stage');
let current = null;
let zoom = { by() {} };

function makeZoom(el) {
  let s = 1, x = 0, y = 0, d0 = 0, s0 = 1;
  const pts = new Map();
  const apply = () => { if (s <= 1) { s = 1; x = y = 0; } el.style.transform = `translate(${x}px,${y}px) scale(${s})`; };
  const dist = () => { const [a, b] = [...pts.values()]; return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY); };
  const by = (f) => { s = Math.min(6, Math.max(1, s * f)); apply(); };
  stage.onwheel = (e) => { e.preventDefault(); by(e.deltaY < 0 ? 1.15 : 0.87); };
  stage.ondblclick = () => { s = s > 1 ? 1 : 2.5; apply(); };
  stage.onpointerdown = (e) => { pts.set(e.pointerId, e); stage.setPointerCapture(e.pointerId); if (pts.size === 2) { d0 = dist(); s0 = s; } };
  stage.onpointermove = (e) => {
    const p = pts.get(e.pointerId);
    if (!p) return;
    if (pts.size === 2) { pts.set(e.pointerId, e); s = Math.min(6, Math.max(1, s0 * dist() / d0)); }
    else if (s > 1) { x += e.clientX - p.clientX; y += e.clientY - p.clientY; }
    pts.set(e.pointerId, e);
    apply();
  };
  stage.onpointerup = stage.onpointercancel = (e) => pts.delete(e.pointerId);
  return { by };
}

function openViewer(it) {
  current = it;
  stage.querySelectorAll('img, video, .shield').forEach((n) => n.remove());
  const load = $('#stageLoad');
  load.hidden = false;
  const src = `/api/media/${it.id}`;
  if (it.kind === 'video') {
    const v = h('video', { src, controls: '', autoplay: '', playsinline: '', controlslist: 'nodownload noremoteplayback', disablepictureinpicture: '' });
    v.onloadeddata = () => { load.hidden = true; };
    v.onerror = () => { load.replaceChildren('Could not load this video.'); };
    stage.prepend(v);
    zoom = { by() {} };
  } else {
    const img = h('img', { alt: `Photo by ${it.user}`, draggable: 'false' });
    img.onload = () => { load.hidden = true; };
    img.onerror = () => { load.replaceChildren('Could not load this photo.'); };
    img.src = src;
    stage.prepend(img, h('div', { class: 'shield' }));
    zoom = makeZoom(img);
  }
  $('.zoomBtns').hidden = it.kind === 'video';
  $('#vUser').textContent = it.user;
  $('#vTime').textContent = ago(it.createdAt);
  const del = $('#vDelete');
  del.hidden = it.user !== me;
  resetDelete();
  const mineCap = it.user === me;
  $('#capForm').hidden = !mineCap;
  $('#capInput').value = it.caption || '';
  $('#capText').textContent = mineCap ? '' : it.caption || '';
  paintReacts();
  loadComments();
  viewer.showModal();
}

function closeViewer() { viewer.close(); stage.querySelectorAll('video').forEach((v) => v.pause()); stage.querySelectorAll('img, video').forEach((n) => n.removeAttribute('src')); }
$('#vClose').onclick = closeViewer;
$('#zIn').onclick = () => zoom.by(1.5);
$('#zOut').onclick = () => zoom.by(1 / 1.5);

let delTimer;
function resetDelete() { clearTimeout(delTimer); $('#vDelete').querySelector('span').textContent = 'Delete'; $('#vDelete').dataset.armed = ''; }
$('#vDelete').onclick = (e) => {
  const b = e.currentTarget;
  if (!b.dataset.armed) {
    b.dataset.armed = '1';
    b.querySelector('span').textContent = 'Tap again to confirm';
    delTimer = setTimeout(resetDelete, 3500);
    return;
  }
  busy(b, async () => {
    try {
      await api(`/api/media/${current.id}`, 'DELETE');
      $(`.tile[data-id="${current.id}"]`)?.remove();
      seen.delete(current.id);
      closeViewer();
      toast('Post deleted');
      if (!$('#grid').children.length) loadWall(true);
    } catch (ex) { toast(ex.message, 'err'); resetDelete(); }
  });
};

$('#capForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const it = current;
  try {
    await busy(e.submitter, async () => { it.caption = (await api(`/api/media/${it.id}`, 'PATCH', { caption: $('#capInput').value })).caption; });
    toast(it.caption ? 'Caption saved' : 'Caption removed');
  } catch (ex) { toast(ex.message, 'err'); }
});

function paintReacts() {
  $('#reacts').replaceChildren(...REACTIONS.map((emo) => {
    const n = current.reactions[emo] || 0;
    const b = h('button', { type: 'button', class: current.mine === emo ? 'on' : '', 'aria-pressed': String(current.mine === emo), 'aria-label': `React ${emo}` }, emo, n ? h('small', {}, String(n)) : null);
    b.onclick = () => react(emo);
    return b;
  }));
}

async function react(emo) {
  const it = current;
  const before = { mine: it.mine, reactions: { ...it.reactions } };
  const dec = (e) => { if (e) it.reactions[e] = Math.max(0, (it.reactions[e] || 1) - 1); };
  const next = it.mine === emo ? null : emo;
  dec(it.mine);
  if (next) it.reactions[next] = (it.reactions[next] || 0) + 1;
  it.mine = next;
  paintReacts(); refreshTile(it);
  try { await api(`/api/media/${it.id}/react`, 'POST', { emoji: next }); }
  catch (ex) { Object.assign(it, before); paintReacts(); refreshTile(it); toast(ex.message, 'err'); }
}

async function loadComments() {
  const box = $('#comments');
  const it = current;
  box.replaceChildren(spinner('Loading comments…'));
  try {
    const { items } = await api(`/api/media/${it.id}/comments`);
    if (current !== it) return;
    it.comments = items.length;
    refreshTile(it);
    box.replaceChildren(...(items.length ? items.map((c) => commentRow(c)) : [h('p', { class: 'hint' }, 'No comments yet. Say something nice.')]));
  } catch (ex) { box.replaceChildren(h('p', { class: 'err' }, ex.message)); }
}

function commentRow(c) {
  const row = h('div', { class: 'cm' }, h('span', { class: 'avatar' }, c.user[0]),
    h('div', { class: 'grow' }, h('b', {}, c.user), h('small', {}, ago(c.createdAt)), h('div', {}, c.body)));
  if (c.user === me || current.user === me) {
    const x = h('button', { type: 'button', 'aria-label': 'Delete comment' }, icon('trash'));
    x.onclick = () => busy(x, async () => {
      try { await api(`/api/media/${current.id}/comments?comment=${c.id}`, 'DELETE'); row.remove(); current.comments = Math.max(0, current.comments - 1); refreshTile(current); }
      catch (ex) { toast(ex.message, 'err'); }
    });
    row.append(x);
  }
  return row;
}

$('#commentForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('#commentInput');
  const body = input.value.trim();
  if (!body) return;
  try {
    await busy(e.submitter, async () => {
      const c = await api(`/api/media/${current.id}/comments`, 'POST', { body });
      const box = $('#comments');
      if (!box.querySelector('.cm')) box.replaceChildren();
      box.append(commentRow(c));
      box.scrollTop = box.scrollHeight;
      current.comments += 1;
      refreshTile(current);
    });
    input.value = '';
  } catch (ex) { toast(ex.message, 'err'); }
});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
boot();
