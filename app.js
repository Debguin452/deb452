import { pip } from './js/mascot.js';
import { pushSupport, pushState, enablePush, disablePush, savePrefs, sendTest, listenToServiceWorker } from './js/push.js';

const $ = (sel, root = document) => root.querySelector(sel);
const CHUNK_SIZE = 1_500_000;

const icon = (name, cls = '') => `<svg class="ico ${cls}"><use href="#i-${name}"/></svg>`;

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
const mobileLogout = $('#mobileLogout');
const mobileHome = $('#mobileHome');
const friendsBtn = $('#friendsBtn');
const mobileFriends = $('#mobileFriends');
const friendsSection = $('#friendsSection');
const friendsList = $('#friendsList');
const profileDialog = $('#profileDialog');
const albumsDialog = $('#albumsDialog');
const albumDialog = $('#albumDialog');
const albumPickerDialog = $('#albumPickerDialog');
const albumsGrid = $('#albumsGrid');
const albumGrid = $('#albumGrid');
const profileGrid = $('#profileGrid');

let filter = { month: null };
let cursor = null;
let me = null;
let generation = 0;
let loading = false;

const SHARE_ORIGIN = location.hostname.endsWith('.pages.dev') ? 'https://ourphoto.pages.dev' : location.origin;

function mountPenguins(root = document) {
  root.querySelectorAll('[data-pip]').forEach((el) => {
    if (el.dataset.pipDone !== el.dataset.pip) {
      el.innerHTML = pip(el.dataset.pip);
      el.dataset.pipDone = el.dataset.pip;
    }
  });
}

function setPip(el, expression) {
  el.dataset.pip = expression;
  mountPenguins(el.parentElement || document);
}

function setLabel(btn, text) {
  const span = btn.querySelector('span');
  if (span) span.textContent = text;
}

function setIcon(btn, name) {
  btn.querySelector('use')?.setAttribute('href', `#i-${name}`);
}

function toast(msg, ms = 2600, expression = null) {
  status.textContent = msg;
  toastEl.replaceChildren();
  if (expression) {
    const face = document.createElement('span');
    face.className = 'toastPip';
    face.innerHTML = pip(expression);
    toastEl.append(face);
  }
  toastEl.append(document.createTextNode(msg));
  toastEl.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => toastEl.classList.remove('show'), ms);
}

async function boot() {
  mountPenguins();
  mobileBar.hidden = false;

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
  } catch {}
  showSignedOut();
  if (invite) registerDialog.showModal();
}

function showSignedOut() {
  // Deferred until we know sign-in failed, so an already-authenticated
  // reopen (the common case for an installed PWA) never fetches these.
  loadPulse();
  loadGuestbook();
  landing.hidden = false;
  app.hidden = true;
  logoutBtn.hidden = true;
  inviteBtn.hidden = true;
  mobileInvite.hidden = true;
  friendsBtn.hidden = true;
  mobileFriends.hidden = true;
  signInNav.hidden = false;
  setLabel(mobileLogout, 'sign in');
  setIcon(mobileLogout, 'login');
  setLabel(mobileHome, 'home');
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
  friendsBtn.hidden = false;
  mobileFriends.hidden = false;
  setLabel(mobileLogout, 'log out');
  setIcon(mobileLogout, 'logout');
  setLabel(mobileHome, 'feed');
  toast(`hey ${me}, welcome back`);
  loadMore(true);
  loadMemories();
  initNotifications();
  loadStorageWidget();
  handleDeepLink();
}

let hasMemories = false;

async function loadMemories() {
  try {
    const r = await fetch('/api/memories');
    const d = r.ok ? await r.json() : { items: [] };
    hasMemories = !!d.items.length;
    if (!hasMemories) { memoriesSection.hidden = true; return; }
    memoriesSection.hidden = !!filter.month;
    memoriesReel.innerHTML = d.items.map((item) => `
      <button class="memoryItem" type="button" data-id="${item.id}" data-kind="${item.kind}">
        ${item.kind === 'video' ? `<video muted preload="metadata" src="/api/media/${item.id}"></video>` : `<img loading="lazy" src="/api/media/${item.id}" alt="">`}
        <span>${item.yearsAgo}y ago</span>
      </button>`).join('');
    memoriesReel.querySelectorAll('.memoryItem').forEach((btn, i) => {
      btn.addEventListener('click', () => openViewer(d.items[i], `/api/media/${d.items[i].id}`));
      btn.querySelector('img, video')?.addEventListener('error', () => btn.remove());
    });
  } catch {}
}

signInNav.addEventListener('click', () => loginDialog.showModal());
$('#heroSignIn').addEventListener('click', () => loginDialog.showModal());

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
function showAppView(view) {
  const onFeed = view === 'feed';
  memoriesSection.hidden = !onFeed || !!filter.month || !hasMemories;
  $('#feedToolbar').hidden = !onFeed;
  feed.hidden = !onFeed;
  $('#feedLoadingMore').hidden = true;
  $('#feedSentinel').hidden = !onFeed;
  friendsSection.hidden = onFeed;
  fab.hidden = !onFeed;
  mobileHome.setAttribute('aria-current', onFeed ? 'page' : 'false');
  mobileFriends.setAttribute('aria-current', onFeed ? 'false' : 'page');
  if (!onFeed) loadFriends();
  else window.scrollTo({ top: 0, behavior: 'smooth' });
}

mobileHome.addEventListener('click', () => showAppView('feed'));
mobileFriends.addEventListener('click', () => showAppView('friends'));
friendsBtn.addEventListener('click', () => showAppView('friends'));

let friendsLoaded = false;
let friendsCache = [];
const friendsPip = $('#friendsPip');

function showFriendSkeletons(count = 6) {
  friendsList.setAttribute('aria-busy', 'true');
  friendsList.innerHTML = Array.from({ length: count }, (_, i) => `
    <li class="friendSkeleton" style="--i:${i}" aria-hidden="true">
      <span class="skAvatar shim"></span>
      <span class="skLines"><i class="shim"></i><i class="shim"></i></span>
    </li>`).join('');
  setPip(friendsPip, 'thinking');
}

function showFriendsState(options) {
  friendsList.setAttribute('aria-busy', 'false');
  friendsList.innerHTML = '';
  const li = document.createElement('li');
  li.appendChild(buildState(options));
  friendsList.appendChild(li);
}

async function loadFriends() {
  if (friendsLoaded) return;
  showFriendSkeletons();
  try {
    const r = await fetch('/api/users');
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error('failed');
    friendsLoaded = true;
    friendsCache = d.users;
    friendsList.setAttribute('aria-busy', 'false');
    friendsList.innerHTML = '';
    const others = d.users.filter((u) => !u.isMe);
    setPip(friendsPip, others.length ? 'happy' : 'welcoming');
    d.users.forEach((u, i) => {
      const li = document.createElement('li');
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'friendRow';
      row.style.animationDelay = `${Math.min(i, 8) * 45}ms`;
      row.innerHTML = `
        <span class="avatar">${escapeHtml(u.user.charAt(0))}</span>
        <span class="meta"><b>${escapeHtml(u.user)}</b><span>${u.postCount} post${u.postCount === 1 ? '' : 's'}</span></span>
        ${u.isMe ? '<span class="you">you</span>' : ''}
      `;
      row.addEventListener('click', () => openProfile(u.user));
      li.appendChild(row);
      friendsList.appendChild(li);
    });
    if (!others.length) {
      const li = document.createElement('li');
      li.appendChild(buildState({
        expression: 'welcoming',
        title: 'it\u2019s just you so far',
        text: 'Pip is ready to meet your friends. Send someone an invite.',
        actions: [{ label: 'invite a friend', icon: 'user-plus', primary: true, onClick: () => inviteBtn.click() }],
      }));
      friendsList.appendChild(li);
    }
  } catch {
    const offline = !navigator.onLine;
    setPip(friendsPip, 'sad');
    showFriendsState({
      expression: offline ? 'sad' : 'confused',
      title: offline ? 'you\u2019re offline' : 'couldn\u2019t load friends',
      text: offline ? 'Pip will fetch everyone as soon as you\u2019re back online.' : 'Something went wrong on the way. Give it another try.',
      actions: [{ label: 'try again', icon: 'retry', primary: true, onClick: () => loadFriends() }],
    });
  }
}

// --- friend profile: full media grid for one user, independent of the
// main feed's ranking/cursor state, reusing the same /api/photos?user=
// endpoint the old feed-filter used to call directly.
let profileState = null;
const profileSentinelObserver = new IntersectionObserver((entries) => {
  if (entries[0].isIntersecting && profileState && profileState.cursor && !profileState.loading) loadProfilePage();
}, { rootMargin: '600px 0px' });
profileSentinelObserver.observe($('#profileSentinel'));

function showProfileSkeletons(count = 9) {
  profileGrid.innerHTML = Array.from({ length: count }, (_, i) => `<span class="skTile shim" style="--i:${i}" aria-hidden="true"></span>`).join('');
}

function openProfile(user) {
  profileDialog.showModal();
  const initial = $('#profileInitial');
  initial.textContent = user.charAt(0);
  $('#profileName').textContent = user;
  const cached = friendsCache.find((u) => u.user === user);
  const count = $('#profilePostCount');
  if (cached) count.textContent = `${cached.postCount} post${cached.postCount === 1 ? '' : 's'}`;
  else count.innerHTML = '<span class="skCount shim" aria-hidden="true"></span>';
  setPip($('#profilePip'), 'thinking');
  profileGrid.setAttribute('aria-busy', 'true');
  showProfileSkeletons();
  profileState = { user, cursor: null, loading: false, gen: (profileState?.gen || 0) + 1 };
  loadProfilePage(true);
}

async function loadProfilePage(first = false) {
  const state = profileState;
  if (!state || state.loading) return;
  state.loading = true;
  const gen = state.gen;
  if (!first) $('#profileLoadingMore').hidden = false;

  const url = new URL('/api/photos', location.origin);
  url.searchParams.set('user', state.user);
  if (state.cursor) url.searchParams.set('cursor', state.cursor);

  let data = null;
  try {
    const r = await fetch(url);
    if (r.ok) data = await r.json();
  } catch {}

  if (!profileState || profileState.gen !== gen) return;
  state.loading = false;
  $('#profileLoadingMore').hidden = true;
  profileGrid.setAttribute('aria-busy', 'false');

  if (!data) {
    if (first) {
      const offline = !navigator.onLine;
      setPip($('#profilePip'), offline ? 'sad' : 'confused');
      profileGrid.replaceChildren(buildState({
        expression: offline ? 'sad' : 'confused',
        title: offline ? 'you\u2019re offline' : 'couldn\u2019t load this profile',
        text: offline ? 'Reconnect and Pip will bring the photos back.' : 'The photos are safe. Try loading them again.',
        actions: [{
          label: 'try again',
          icon: 'retry',
          primary: true,
          onClick: () => {
            showProfileSkeletons();
            setPip($('#profilePip'), 'thinking');
            profileState.loading = false;
            loadProfilePage(true);
          },
        }],
      }));
    }
    return;
  }

  if (first) profileGrid.innerHTML = '';
  for (const item of data.items) {
    const thumb = document.createElement('button');
    thumb.type = 'button';
    thumb.className = 'profileThumb';
    const src = `/api/media/${item.id}`;
    const stats = `
      <span class="thumbStats">
        <span><svg class="ico"><use href="#i-heart"/></svg>${item.loveCount}</span>
        <span><svg class="ico"><use href="#i-comment"/></svg>${item.commentCount}</span>
      </span>`;
    if (item.kind === 'video') {
      thumb.innerHTML = `<video src="${src}#t=0.1" muted playsinline preload="metadata"></video><span class="videoMark" role="img" aria-label="video"><svg class="ico"><use href="#i-video"/></svg></span>${stats}`;
    } else {
      thumb.innerHTML = `<img src="${src}" alt="${escapeHtml(item.caption || '')}" loading="lazy">${stats}`;
    }
    const el = thumb.querySelector('img, video');
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    el.addEventListener('dragstart', (e) => e.preventDefault());
    thumb.addEventListener('click', () => openViewer(item, src));
    profileGrid.appendChild(thumb);
  }
  state.cursor = data.nextCursor;
  if (first) {
    if (!data.nextCursor) $('#profilePostCount').textContent = `${data.items.length} post${data.items.length === 1 ? '' : 's'}`;
    setPip($('#profilePip'), data.items.length ? 'happy' : 'sleeping');
  }
  if (first && !data.items.length) {
    profileGrid.replaceChildren(buildState({
      expression: 'sleeping',
      title: 'nothing posted yet',
      text: state.user === me ? 'Your first photo or video will show up here.' : `${state.user} hasn\u2019t shared anything yet. Pip is keeping watch.`,
    }));
  }
}

$('#profileClose').addEventListener('click', () => profileDialog.close());
profileDialog.addEventListener('close', () => { profileGrid.innerHTML = ''; profileState = null; $('#profilePostCount').textContent = ''; });

// --- custom text-input dialog (prompt() replacement, used for naming and
// renaming albums) — same resolve-on-any-dismissal shape as askConfirm.
const textDialogEl = $('#textDialog');
function askText({ title, placeholder = '', value = '', confirmLabel = 'save' }) {
  return new Promise((resolve) => {
    $('#textDialogTitle').textContent = title;
    const input = $('#textDialogInput');
    input.placeholder = placeholder;
    input.value = value;
    $('#textDialogOk').textContent = confirmLabel;

    let decided = false;
    const finish = (result) => {
      if (decided) return;
      decided = true;
      form.removeEventListener('submit', onSubmit);
      cancelBtn.removeEventListener('click', onCancel);
      textDialogEl.removeEventListener('close', onClose);
      resolve(result);
    };
    const form = $('#textDialogForm');
    const cancelBtn = $('#textDialogCancel');
    const onSubmit = (e) => { e.preventDefault(); const v = input.value.trim(); finish(v || null); textDialogEl.close(); };
    const onCancel = () => { finish(null); textDialogEl.close(); };
    const onClose = () => finish(null);

    form.addEventListener('submit', onSubmit);
    cancelBtn.addEventListener('click', onCancel);
    textDialogEl.addEventListener('close', onClose);
    textDialogEl.showModal();
    input.focus();
    input.select();
  });
}

// --- storage usage widget: real measured bytes only — see /api/storage.js.
// Shows a percentage/bar only when the admin has configured a known cap;
// otherwise it's usage-only, with no invented total.
async function loadStorageWidget() {
  const widget = $('#storageWidget');
  try {
    const r = await fetch('/api/storage');
    if (!r.ok) return;
    const data = await r.json();
    const used = formatBytes(data.usedBytes) || '0 B';
    if (data.capIsEstimate && data.totalCapBytes) {
      const total = formatBytes(data.totalCapBytes);
      $('#storageText').textContent = `${used} / ~${total}`;
      $('#storageBarFill').style.width = `${Math.min(100, data.percentUsed)}%`;
      widget.title = `${data.percentUsed}% used (estimate — ${total} assumes Cloudflare's current Free-tier D1 limit per shard)`;
    } else {
      $('#storageText').textContent = `${used} used`;
      $('#storageBarFill').style.width = '0%';
      widget.title = 'Total account storage allowance isn\u2019t verifiable from here — showing actual stored bytes only.';
    }
    widget.hidden = false;
  } catch { /* storage widget is a nice-to-have — never block the app over it */ }
}

// --- albums ---
let albumsCache = [];

async function openAlbums() {
  albumsDialog.showModal();
  albumsGrid.setAttribute('aria-busy', 'true');
  albumsGrid.innerHTML = Array.from({ length: 4 }, (_, i) => `<span class="skTile shim" style="--i:${i}" aria-hidden="true"></span>`).join('');
  try {
    const r = await fetch('/api/albums');
    const data = r.ok ? await r.json() : { albums: [] };
    albumsCache = data.albums;
  } catch { albumsCache = []; }
  albumsGrid.setAttribute('aria-busy', 'false');
  renderAlbumsGrid();
}

function renderAlbumsGrid() {
  albumsGrid.innerHTML = '';
  if (!albumsCache.length) {
    albumsGrid.replaceChildren(buildState({
      expression: 'sleeping',
      title: 'no albums yet',
      text: 'Create one to start organizing memories into collections.',
    }));
    return;
  }
  for (const album of albumsCache) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'albumCard';
    const cover = album.coverMediaId
      ? `<img src="/api/media/${album.coverMediaId}/thumb" alt="" loading="lazy">`
      : '<svg class="ico big"><use href="#i-albums"/></svg>';
    card.innerHTML = `
      <span class="albumCover">${cover}</span>
      <span class="albumCardName"></span>
      <span class="albumCardCount">${album.postCount} post${album.postCount === 1 ? '' : 's'}</span>`;
    card.querySelector('.albumCardName').textContent = album.name;
    card.addEventListener('click', () => openAlbum(album.id, album.name));
    albumsGrid.appendChild(card);
  }
}

$('#albumsToolbarBtn').addEventListener('click', openAlbums);
$('#albumsClose').addEventListener('click', () => albumsDialog.close());
$('#newAlbumBtn').addEventListener('click', async () => {
  const name = await askText({ title: 'new album', placeholder: 'e.g. Travel, Family, 2026', confirmLabel: 'create' });
  if (!name) return;
  try {
    const r = await fetch('/api/albums', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }),
    });
    if (!r.ok) throw new Error();
    toast(`"${name}" created`, 2400, 'happy');
    openAlbums();
  } catch { toast('couldn\u2019t create that album \u2014 try again'); }
});

// --- one album's contents ---
let albumState = null;
const albumSentinelObserver = new IntersectionObserver((entries) => {
  if (entries[0].isIntersecting && albumState && albumState.cursor && !albumState.loading) loadAlbumPage();
}, { rootMargin: '600px 0px' });
albumSentinelObserver.observe($('#albumSentinel'));

function openAlbum(id, name) {
  albumDialog.showModal();
  $('#albumDetailName').textContent = name;
  albumGrid.setAttribute('aria-busy', 'true');
  albumGrid.innerHTML = Array.from({ length: 6 }, (_, i) => `<span class="skTile shim" style="--i:${i}" aria-hidden="true"></span>`).join('');
  albumState = { id, name, cursor: null, loading: false, gen: (albumState?.gen || 0) + 1 };
  loadAlbumPage(true);
}

async function loadAlbumPage(first = false) {
  const state = albumState;
  if (!state || state.loading) return;
  state.loading = true;
  const gen = state.gen;
  if (!first) $('#albumLoadingMore').hidden = false;

  const url = new URL(`/api/albums/${state.id}`, location.origin);
  if (state.cursor) url.searchParams.set('before', state.cursor);

  let data = null;
  try { const r = await fetch(url); if (r.ok) data = await r.json(); } catch {}

  if (!albumState || albumState.gen !== gen) return;
  state.loading = false;
  $('#albumLoadingMore').hidden = true;
  albumGrid.setAttribute('aria-busy', 'false');

  if (!data) {
    if (first) {
      albumGrid.replaceChildren(buildState({
        expression: 'confused', title: 'couldn\u2019t load this album', text: 'The posts are safe. Try again.',
        actions: [{ label: 'try again', icon: 'retry', primary: true, onClick: () => { state.loading = false; loadAlbumPage(true); } }],
      }));
    }
    return;
  }

  $('#albumDetailName').textContent = data.album.name;
  state.name = data.album.name;
  if (first) albumGrid.innerHTML = '';
  for (const item of data.items) {
    const thumb = document.createElement('div');
    thumb.className = 'albumThumb';
    const src = `/api/media/${item.id}`;
    thumb.innerHTML = item.kind === 'video'
      ? `<video src="${src}#t=0.1" muted playsinline preload="metadata"></video>`
      : `<img src="/api/media/${item.id}/thumb" alt="" loading="lazy">`;
    const open = document.createElement('button');
    open.type = 'button'; open.style.cssText = 'all:unset;position:absolute;inset:0;cursor:zoom-in;';
    open.setAttribute('aria-label', 'open');
    open.addEventListener('click', () => openViewer(item, src));
    thumb.appendChild(open);
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'albumThumbRemove';
    remove.setAttribute('aria-label', 'remove from album');
    remove.innerHTML = '<svg class="ico"><use href="#i-close"/></svg>';
    remove.addEventListener('click', async (e) => {
      e.stopPropagation();
      const sure = await askConfirm({ title: 'remove from album?', message: 'the post itself won\u2019t be deleted.', confirmLabel: 'remove' });
      if (!sure) return;
      try {
        await fetch(`/api/albums/${state.id}/posts`, {
          method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mediaIds: [item.id] }),
        });
        thumb.remove();
      } catch { toast('couldn\u2019t remove that \u2014 try again'); }
    });
    thumb.appendChild(remove);
    albumGrid.appendChild(thumb);
  }
  state.cursor = data.nextBefore;
  if (first && !data.items.length) {
    albumGrid.replaceChildren(buildState({ expression: 'sleeping', title: 'nothing in here yet', text: 'Add posts to this album from a post\u2019s menu.' }));
  }
}

$('#albumClose').addEventListener('click', () => albumDialog.close());
albumDialog.addEventListener('close', () => { albumGrid.innerHTML = ''; albumState = null; });

$('#albumRenameBtn').addEventListener('click', async () => {
  if (!albumState) return;
  const name = await askText({ title: 'rename album', value: albumState.name, confirmLabel: 'rename' });
  if (!name) return;
  try {
    await fetch(`/api/albums/${albumState.id}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }),
    });
    $('#albumDetailName').textContent = name;
    albumState.name = name;
  } catch { toast('couldn\u2019t rename that \u2014 try again'); }
});

$('#albumDeleteBtn').addEventListener('click', async () => {
  if (!albumState) return;
  const sure = await askConfirm({
    title: 'delete this album?', message: 'posts stay exactly where they are \u2014 only the album itself goes away.',
    confirmLabel: 'delete', danger: true,
  });
  if (!sure) return;
  try {
    await fetch(`/api/albums/${albumState.id}`, { method: 'DELETE' });
    albumDialog.close();
    toast('album deleted');
  } catch { toast('couldn\u2019t delete that \u2014 try again'); }
});

// --- "add to album" picker, opened from a post's menu ---
let albumPickerMediaId = null;
async function openAlbumPicker(mediaId) {
  albumPickerMediaId = mediaId;
  albumPickerDialog.showModal();
  const list = $('#albumPickerList');
  list.innerHTML = '<li class="skCount shim" aria-hidden="true"></li>';
  try {
    const r = await fetch('/api/albums');
    const data = r.ok ? await r.json() : { albums: [] };
    albumsCache = data.albums;
  } catch { albumsCache = []; }
  list.innerHTML = '';
  if (!albumsCache.length) {
    const li = document.createElement('li');
    li.textContent = 'no albums yet \u2014 create one below.';
    li.style.cssText = 'opacity:.6;font-size:.85rem;padding:.4rem .7rem;';
    list.appendChild(li);
  }
  for (const album of albumsCache) {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.innerHTML = `<span></span><svg class="ico check"><use href="#i-check"/></svg>`;
    btn.querySelector('span').textContent = album.name;
    btn.addEventListener('click', async () => {
      try {
        await fetch(`/api/albums/${album.id}/posts`, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mediaIds: [albumPickerMediaId] }),
        });
        btn.setAttribute('aria-pressed', 'true');
        toast(`added to "${album.name}"`, 2200, 'happy');
      } catch { toast('couldn\u2019t add that \u2014 try again'); }
    });
    li.appendChild(btn);
    list.appendChild(li);
  }
}
$('#albumPickerClose').addEventListener('click', () => albumPickerDialog.close());
$('#albumPickerNew').addEventListener('click', async () => {
  const name = await askText({ title: 'new album', placeholder: 'e.g. Travel, Family, 2026', confirmLabel: 'create & add' });
  if (!name || !albumPickerMediaId) return;
  try {
    await fetch('/api/albums', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, mediaIds: [albumPickerMediaId] }),
    });
    toast(`"${name}" created and post added`, 2600, 'happy');
    albumPickerDialog.close();
  } catch { toast('couldn\u2019t create that album \u2014 try again'); }
});

// --- archive (from a post's menu) ---
async function archivePostFromMenu(id, article) {
  article.classList.add('removing');
  try {
    const r = await fetch(`/api/media/${id}/archive`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ archived: true }),
    });
    if (!r.ok) throw new Error();
    article.remove();
    toast('archived \u2014 find it later in your archive', 3000, 'happy');
  } catch {
    article.classList.remove('removing');
    toast('couldn\u2019t archive that \u2014 try again');
  }
}

async function doLogout() {
  await fetch('/api/auth/logout', { method: 'POST' });
  location.reload();
}

const inviteDialog = $('#inviteDialog');
const inviteLinkField = $('#inviteLinkField');
const inviteShareBtn = $('#inviteShare');
let inviteLink = null;

const inviteSpinner = $('#inviteSpinner');
const inviteCopy = $('#inviteCopy');

async function openInviteDialog() {
  inviteShareBtn.hidden = !navigator.share;
  inviteDialog.showModal();
  if (inviteLink) {
    inviteLinkField.value = inviteLink;
    inviteLinkField.hidden = false;
    inviteCopy.hidden = false;
    inviteSpinner.hidden = true;
    return;
  }
  inviteLinkField.hidden = true;
  inviteCopy.hidden = true;
  inviteSpinner.hidden = false;
  try {
    const r = await fetch('/api/invite-link');
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { toast(d.error || 'could not get invite link'); inviteDialog.close(); return; }
    inviteLink = d.link;
  } catch {
    toast('network error — try again');
    inviteDialog.close();
    return;
  }
  inviteLinkField.value = inviteLink;
  inviteLinkField.hidden = false;
  inviteCopy.hidden = false;
  inviteSpinner.hidden = true;
}

inviteCopy.addEventListener('click', async () => {
  if (!inviteLink) return;
  try {
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(inviteLink);
    else inviteLinkField.select();
    toast('invite link copied — send it to a friend');
  } catch {
    inviteLinkField.select();
  }
});

inviteShareBtn.addEventListener('click', async () => {
  if (!inviteLink) return;
  try { await navigator.share({ title: `join ${document.title}`, url: inviteLink }); } catch {}
});

$('#inviteClose').addEventListener('click', () => inviteDialog.close());
inviteDialog.addEventListener('click', (e) => { if (e.target === inviteDialog) inviteDialog.close(); });

$('#inviteBtn').addEventListener('click', openInviteDialog);
$('#mobileInvite').addEventListener('click', openInviteDialog);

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
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function showSkeletons(n = 2) {
  for (let i = 0; i < n; i++) {
    const s = document.createElement('div');
    s.className = 'post skeleton';
    s.dataset.skeleton = '1';
    feed.appendChild(s);
  }
}

function clearTransient() {
  feed.querySelectorAll('[data-skeleton], .feedState').forEach((n) => n.remove());
}

function buildState({ expression = 'happy', title, text, detail, actions = [] }) {
  const box = document.createElement('div');
  box.className = 'feedState';
  box.innerHTML = `
    <div class="mascot" data-pip="${expression}"></div>
    <h3>${escapeHtml(title)}</h3>
    <p>${escapeHtml(text)}</p>
    ${detail ? `<code>${escapeHtml(detail)}</code>` : ''}`;
  for (const a of actions) {
    const el = document.createElement(a.href ? 'a' : 'button');
    el.className = a.primary ? 'btn primary' : 'btn';
    if (a.href) { el.href = a.href; el.target = '_blank'; el.rel = 'noopener'; }
    else el.type = 'button';
    el.innerHTML = `${icon(a.icon)}<span>${escapeHtml(a.label)}</span>`;
    if (a.onClick) el.addEventListener('click', a.onClick);
    box.appendChild(el);
  }
  mountPenguins(box);
  return box;
}

function feedState(options) {
  feed.appendChild(buildState(options));
}

function reloadFeed() {
  generation++;
  cursor = null;
  loading = false;
  feed.innerHTML = '';
  loadMore(true);
}

function setFilter(next) {
  filter = { ...filter, ...next };
  memoriesSection.hidden = !!filter.month || !hasMemories;
  reloadFeed();
}
monthPicker.addEventListener('change', () => setFilter({ month: monthPicker.value || null }));

async function loadMore(first = false) {
  if (loading || (!first && !cursor)) return;
  loading = true;
  const gen = generation;
  feed.ariaBusy = 'true';
  if (first) showSkeletons();
  else $('#feedLoadingMore').hidden = false;

  const url = new URL('/api/photos', location.origin);
  if (cursor) url.searchParams.set('cursor', cursor);
  if (filter.month) url.searchParams.set('month', filter.month);

  let data = null;
  let failure = null;
  try {
    const r = await fetch(url);
    const body = await r.json().catch(() => ({}));
    if (r.ok) data = body;
    else failure = { status: r.status, detail: body.detail || body.error || `HTTP ${r.status}` };
  } catch {
    failure = { status: 0, detail: 'could not reach the server' };
  }

  if (gen !== generation) return;
  loading = false;
  clearTransient();
  feed.ariaBusy = 'false';
  $('#feedLoadingMore').hidden = true;

  if (failure) {
    if (failure.status === 401) { me = null; showSignedOut(); return; }
    const offline = !navigator.onLine;
    feedState({
      expression: offline ? 'sad' : 'confused',
      title: offline ? 'you\u2019re offline' : 'the feed hit a snag',
      text: offline ? 'Pip can\u2019t reach the internet. Reconnect and the feed will come right back.' : 'the photos are safe — the server just couldn\u2019t list them.',
      detail: offline ? '' : failure.detail,
      actions: [
        { label: 'try again', icon: 'retry', primary: true, onClick: () => reloadFeed() },
        { label: 'run a check', icon: 'alert', href: '/api/health' },
      ],
    });
    return;
  }

  const startIndex = feed.querySelectorAll('.post').length;
  data.items.forEach((item, i) => renderPost(item, { index: first ? i : 0, eager: startIndex + i < 3 }));
  cursor = data.nextCursor;

  if (!feed.querySelector('.post')) {
    const filtered = !!filter.month;
    feedState({
      expression: filtered ? 'curious' : 'sleeping',
      title: filtered ? 'nothing in this view' : 'nothing here yet',
      text: filtered ? 'try another month.' : 'Pip is napping until someone adds the first photo.',
      actions: filtered
        ? [{ label: 'show everyone', icon: 'home', primary: true, onClick: () => { monthPicker.value = ''; setFilter({ month: null }); } }]
        : [{ label: 'add a photo', icon: 'plus', primary: true, onClick: () => composeDialog.showModal() }],
    });
  }
}
// Infinite scroll: a sentinel below the feed, observed well before it
// actually enters view (rootMargin) so the next page is ready by the time
// the person scrolls to it, with no visible "load more" step.
const feedSentinelObserver = new IntersectionObserver((entries) => {
  if (entries[0].isIntersecting && cursor && !loading) loadMore();
}, { rootMargin: '800px 0px' });
feedSentinelObserver.observe($('#feedSentinel'));

const sound = { on: false };

function applySound() {
  for (const badge of document.querySelectorAll('.soundBadge')) {
    badge.classList.toggle('on', sound.on);
    badge.setAttribute('aria-pressed', String(sound.on));
    badge.setAttribute('aria-label', sound.on ? 'turn sound off for all videos' : 'turn sound on for all videos');
  }
  for (const v of document.querySelectorAll('.postMedia video, #viewerBody video')) v.muted = !sound.on;
}

function playWithFallback(v) {
  v.play().catch(() => {
    if (!v.muted) {
      v.muted = true;
      v.play().catch(() => {});
    }
  });
}

const playObserver = new IntersectionObserver((entries) => {
  for (const e of entries) {
    const v = e.target;
    if (e.isIntersecting && e.intersectionRatio > 0.6) playWithFallback(v);
    else v.pause();
  }
}, { threshold: [0, 0.6, 1] });

function wireSoundBadge(badge, video) {
  badge.hidden = false;
  badge.addEventListener('click', (e) => {
    e.stopPropagation();
    sound.on = !sound.on;
    applySound();
    if (sound.on) playWithFallback(video);
    toast(sound.on ? 'sound on for all videos' : 'sound off', 2000, sound.on ? 'excited' : 'sleeping');
  });
  badge.classList.toggle('on', sound.on);
  badge.setAttribute('aria-pressed', String(sound.on));
  badge.setAttribute('aria-label', sound.on ? 'turn sound off for all videos' : 'turn sound on for all videos');
}

// Bounded, cancellable loading of full-resolution images. A post far from
// the viewport shows only its (already fast) thumbnail; the full image is
// only fetched once the post enters a generous prefetch window ahead of
// the viewport, through a small worker pool (never more than
// FULL_IMAGE_CONCURRENCY requests in flight at once), and a post that
// scrolls back out before its turn comes up is dropped from the queue
// instead of being fetched anyway.
const FULL_IMAGE_CONCURRENCY = 3;
const fullImageQueue = [];
let fullImageInFlight = 0;

function pumpFullImageQueue() {
  while (fullImageInFlight < FULL_IMAGE_CONCURRENCY && fullImageQueue.length) {
    const task = fullImageQueue.shift();
    fullImageInFlight++;
    runFullImageTask(task).finally(() => {
      fullImageInFlight--;
      pumpFullImageQueue();
    });
  }
}

async function runFullImageTask(task) {
  const { media, el, src } = task;
  const controller = new AbortController();
  task.controller = controller;
  try {
    const res = await fetch(src, { signal: controller.signal });
    if (!res.ok) throw new Error(`fetch ${res.status}`);
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    if (media._blobUrl) URL.revokeObjectURL(media._blobUrl); // a retry may have queued a second task — don't leak the first
    media._blobUrl = url;
    el.src = url;
    media.classList.remove('thumbPhase');
  } catch (err) {
    if (err?.name !== 'AbortError') {
      el.src = src; // fall back to a direct, uncancellable load so el's own 'error'/'load' handling still applies
      media.classList.remove('thumbPhase');
    }
  }
}

// rootMargin extends the "viewport" used for intersection by ~1.5 screens
// in each direction — the prefetch window. threshold: 0 fires as soon as
// any part of the element enters that expanded area.
const fullImageObserver = new IntersectionObserver((entries) => {
  for (const entry of entries) {
    const media = entry.target;
    const task = media._fullImageTask;
    if (!task) continue;
    if (entry.isIntersecting) {
      if (!task.queued) { task.queued = true; fullImageQueue.push(task); pumpFullImageQueue(); }
    } else if (task.queued && !task.controller) {
      // Still waiting for a free slot and now far enough away to not be
      // worth it — remove it before it ever starts a request.
      const idx = fullImageQueue.indexOf(task);
      if (idx !== -1) fullImageQueue.splice(idx, 1);
      task.queued = false;
    }
    // Once a fetch has actually started (task.controller set), let it
    // finish — aborting a request that's likely already mostly complete,
    // only to re-fetch it moments later on scroll-back, tends to cost more
    // than it saves.
    if (task.controller) fullImageObserver.unobserve(media);
  }
}, { rootMargin: '900px 0px', threshold: 0 });

function scheduleFullImageLoad(media, el, src) {
  media._fullImageTask = { media, el, src, queued: false, controller: null };
  fullImageObserver.observe(media);
}

function wireMedia(media, el, src, kind, eager, thumbSrc) {
  const done = () => { media.classList.remove('loading', 'broken'); media.classList.add('loaded'); };
  const fail = () => { media.classList.remove('loading', 'loaded'); media.classList.add('broken'); };
  el.addEventListener(kind === 'video' ? 'loadeddata' : 'load', done);
  el.addEventListener('error', fail);
  el.addEventListener('contextmenu', (e) => e.preventDefault());
  el.addEventListener('dragstart', (e) => e.preventDefault());
  if (kind !== 'video' && !eager) el.loading = 'lazy';

  if (kind === 'video') {
    // Instant, standard, zero extra work: the poster shows while the
    // actual (often much larger) video streams in.
    if (thumbSrc) el.poster = thumbSrc;
    el.src = src;
    el.muted = !sound.on; playObserver.observe(el);
  } else if (thumbSrc) {
    // Blur-up: a tiny, already-fetched-fast WebP thumbnail shows first and
    // sharpens into the full image once it's actually ready — smooth on a
    // slow connection instead of a blank tile followed by a hard pop-in.
    media.classList.add('thumbPhase');
    const thumbImg = new Image();
    thumbImg.onload = () => { el.src = thumbSrc; };
    thumbImg.onerror = () => {}; // no thumbnail available — full image still loads normally below
    thumbImg.src = thumbSrc;

    if (eager) {
      // Above-the-fold content: load the full image immediately, no queue.
      const full = new Image();
      full.onload = () => { el.src = src; media.classList.remove('thumbPhase'); };
      full.onerror = () => { el.src = src; media.classList.remove('thumbPhase'); };
      full.src = src;
    } else {
      // Everything else waits until it's actually about to be seen.
      scheduleFullImageLoad(media, el, src);
    }
  } else {
    el.src = src;
  }

  media._retry = () => {
    media.classList.remove('broken');
    media.classList.add('loading');
    if (media._blobUrl) { URL.revokeObjectURL(media._blobUrl); media._blobUrl = null; }
    if (thumbSrc && !eager) {
      media.classList.add('thumbPhase');
      scheduleFullImageLoad(media, el, `${src}?r=${Date.now()}`);
    } else {
      el.src = `${src}?r=${Date.now()}`;
    }
    if (kind === 'video') el.load();
  };
}

function renderPost(item, { prepend = false, index = 0, eager = false } = {}) {
  const node = postTpl.content.cloneNode(true);
  const article = node.querySelector('.post');
  article.dataset.id = item.id;
  article.dataset.i = '';
  article.style.setProperty('--i', Math.min(index, 6));

  const media = node.querySelector('.postMedia');
  const img = node.querySelector('img');
  const video = node.querySelector('video');
  const src = `/api/media/${item.id}`;
  const thumbSrc = `/api/media/${item.id}/thumb`;
  // Keep the post's own proportions instead of cropping every photo/video
  // to a forced square (see .postMedia's --media-ratio in style.css).
  if (item.width && item.height) media.style.setProperty('--media-ratio', `${item.width} / ${item.height}`);
  if (item.kind === 'video') {
    video.hidden = false;
    img.remove();
    wireMedia(media, video, src, 'video', eager, thumbSrc);
    wireSoundBadge(node.querySelector('.soundBadge'), video);
  } else {
    video.remove();
    node.querySelector('.soundBadge').remove();
    img.alt = item.caption || `photo from ${item.user}`;
    wireMedia(media, img, src, 'image', eager, thumbSrc);
  }

  const who = node.querySelector('.who');
  who.textContent = item.user;
  who.dataset.initial = item.user.charAt(0);
  who.addEventListener('click', () => openProfile(item.user));
  const time = node.querySelector('.when');
  time.textContent = relTime(item.createdAt);
  time.dateTime = new Date(item.createdAt).toISOString();

  const caption = node.querySelector('.caption');
  article.dataset.user = item.user;
  renderCaption(caption, item.user, item.caption || '');

  const details = node.querySelector('.mediaDetails');
  const detailText = formatMediaDetails(item);
  if (detailText) { details.textContent = detailText; details.hidden = false; }

  const albumsRow = node.querySelector('.postAlbums');
  if (item.albums?.length) {
    albumsRow.hidden = false;
    for (const album of item.albums) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.textContent = album.name;
      chip.addEventListener('click', () => openAlbum(album.id, album.name));
      albumsRow.appendChild(chip);
    }
  }

  const postMenu = node.querySelector('.postMenu');
  if (item.user === me) {
    postMenu.hidden = false;
    wirePostMenu(postMenu, item.id, article, caption);
  }

  const loveBtn = node.querySelector('.loveBtn');
  loveBtn.setAttribute('aria-pressed', String(!!item.loved));
  node.querySelector('.loveCount').textContent = item.loveCount;
  loveBtn.addEventListener('click', () => toggleLove(item.id, loveBtn));
  node.querySelector('.shareBtn').addEventListener('click', () => sharePost(item));

  node.querySelector('.commentCount').textContent = item.commentCount;
  const commentSection = node.querySelector('.commentSection');
  node.querySelector('.commentToggle').addEventListener('click', () => toggleComments(item.id, commentSection));
  node.querySelector('.commentForm').addEventListener('submit', (e) => submitComment(e, item.id, commentSection));

  let tapTimer = null;
  media.addEventListener('click', () => {
    if (media.classList.contains('broken')) { media._retry(); return; }
    if (media.classList.contains('loading')) return;
    if (tapTimer) {
      clearTimeout(tapTimer);
      tapTimer = null;
      loveOnDoubleTap(item.id, loveBtn, media);
      return;
    }
    // A click is a real user gesture, unlike the IntersectionObserver-driven
    // autoplay above — browsers that silently keep an "autoplayed" video
    // muted (even after sound.on flips it unmuted) will actually let sound
    // through here, so a tap always gets both picture and audio going.
    if (item.kind === 'video' && sound.on) playWithFallback(video);
    tapTimer = setTimeout(() => { tapTimer = null; openViewer(item, src); }, 280);
  });

  if (prepend) feed.prepend(node); else feed.appendChild(node);
}

function celebrate(btn) {
  btn.classList.remove('pop');
  void btn.offsetWidth;
  btn.classList.add('pop');
  setTimeout(() => btn.classList.remove('pop'), 700);
}

function setLove(btn, loved, count) {
  btn.setAttribute('aria-pressed', String(loved));
  const out = btn.querySelector('.loveCount');
  out.textContent = count;
  out.classList.remove('bump');
  void out.offsetWidth;
  out.classList.add('bump');
}

async function toggleLove(id, btn) {
  const was = btn.getAttribute('aria-pressed') === 'true';
  const count = Number(btn.querySelector('.loveCount').textContent) || 0;
  setLove(btn, !was, Math.max(0, count + (was ? -1 : 1)));
  if (!was) celebrate(btn);
  btn.disabled = true;
  try {
    const r = await fetch(`/api/media/${id}/love`, { method: 'POST' });
    if (!r.ok) throw new Error('love failed');
    const d = await r.json();
    btn.setAttribute('aria-pressed', String(d.loved));
    btn.querySelector('.loveCount').textContent = d.count;
  } catch {
    setLove(btn, was, count);
    toast('couldn\u2019t save that heart — try again');
  } finally {
    btn.disabled = false;
  }
}

function loveOnDoubleTap(id, btn, media) {
  burstHeart(media);
  if (btn.getAttribute('aria-pressed') !== 'true') toggleLove(id, btn);
}

function burstHeart(media) {
  const heart = document.createElement('div');
  heart.className = 'heartBurst';
  heart.innerHTML = '<svg class="ico" viewBox="0 0 24 24"><use href="#i-heart"/></svg>';
  media.appendChild(heart);
  heart.addEventListener('animationend', () => heart.remove());
}

function commentLi(id, c) {
  const mine = c.user === me;
  return `<li data-id="${c.id}"><b>${escapeHtml(c.user)}</b><span>${escapeHtml(c.text)}</span>${
    mine
      ? `<button class="deleteBtn" type="button" aria-label="delete comment"><svg class="ico"><use href="#i-trash"/></svg></button>`
      : ''
  }</li>`;
}

function wireCommentDelete(li, mediaId) {
  const btn = li.querySelector('.deleteBtn');
  if (btn) btn.addEventListener('click', () => deleteComment(mediaId, li));
}

async function toggleComments(id, section) {
  section.hidden = !section.hidden;
  if (section.hidden || section.dataset.loaded) return;
  const list = section.querySelector('.commentList');
  list.innerHTML = '<li>loading\u2026</li>';
  const r = await fetch(`/api/media/${id}/comments`).catch(() => null);
  const d = r && r.ok ? await r.json() : { comments: [] };
  list.innerHTML = d.comments.length
    ? d.comments.map((c) => commentLi(id, c)).join('')
    : '<li>no comments yet. say something.</li>';
  list.querySelectorAll('li[data-id]').forEach((li) => wireCommentDelete(li, id));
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
  if (list.children.length === 1 && /no comments|loading/.test(list.textContent)) list.innerHTML = '';
  list.insertAdjacentHTML('beforeend', commentLi(id, c));
  wireCommentDelete(list.lastElementChild, id);
  const countOut = document.querySelector(`.post[data-id="${id}"] .commentCount`);
  if (countOut) countOut.textContent = Number(countOut.textContent) + 1;
  input.value = '';
}

async function deleteComment(mediaId, li) {
  const id = li.dataset.id;
  li.classList.add('removing');
  try {
    const r = await fetch(`/api/media/${mediaId}/comments/${id}`, { method: 'DELETE' });
    if (!r.ok) throw new Error('delete failed');
    li.remove();
    const countOut = document.querySelector(`.post[data-id="${mediaId}"] .commentCount`);
    if (countOut) countOut.textContent = Math.max(0, Number(countOut.textContent) - 1);
  } catch {
    li.classList.remove('removing');
    toast('couldn\u2019t delete that comment \u2014 try again');
  }
}

function renderCaption(captionEl, user, text) {
  captionEl.dataset.raw = text;
  captionEl.innerHTML = text
    ? `<span class="who">${escapeHtml(user)}</span>${escapeHtml(text)}`
    : me === user ? `<span class="who">${escapeHtml(user)}</span><i class="muted">add a caption…</i>` : '';
}

let openMenu = null;
function closeOpenMenu() {
  if (!openMenu) return;
  openMenu.panel.hidden = true;
  openMenu.toggle.setAttribute('aria-expanded', 'false');
  openMenu = null;
}
document.addEventListener('click', (e) => {
  if (openMenu && !openMenu.root.contains(e.target)) closeOpenMenu();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeOpenMenu(); });

function wirePostMenu(root, id, article, captionEl) {
  const toggle = root.querySelector('.menuToggle');
  const panel = root.querySelector('.menuPanel');
  toggle.addEventListener('click', (e) => {
    e.stopPropagation();
    const isOpen = !panel.hidden;
    closeOpenMenu();
    if (isOpen) return;
    panel.hidden = false;
    toggle.setAttribute('aria-expanded', 'true');
    openMenu = { root, panel, toggle };
  });
  root.querySelector('.menuEdit').addEventListener('click', (e) => {
    e.stopPropagation();
    closeOpenMenu();
    startEditCaption(id, captionEl);
  });
  root.querySelector('.menuAlbum').addEventListener('click', (e) => {
    e.stopPropagation();
    closeOpenMenu();
    openAlbumPicker(id);
  });
  root.querySelector('.menuArchive').addEventListener('click', (e) => {
    e.stopPropagation();
    closeOpenMenu();
    archivePostFromMenu(id, article);
  });
  root.querySelector('.menuDelete').addEventListener('click', (e) => {
    e.stopPropagation();
    closeOpenMenu();
    deletePost(id, article);
  });
}

function startEditCaption(id, captionEl) {
  const user = captionEl.closest('.post').dataset.user;
  const current = captionEl.dataset.raw || '';
  captionEl.innerHTML = '';
  const form = document.createElement('form');
  form.className = 'captionEditForm';
  const input = document.createElement('input');
  input.type = 'text';
  input.maxLength = 280;
  input.value = current;
  input.placeholder = 'add a caption…';
  const save = document.createElement('button');
  save.type = 'submit';
  save.className = 'primary';
  save.textContent = 'save';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'ghost';
  cancel.textContent = 'cancel';
  form.append(input, save, cancel);
  captionEl.appendChild(form);
  input.focus();
  input.setSelectionRange(current.length, current.length);

  cancel.addEventListener('click', () => renderCaption(captionEl, user, current));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const next = input.value.trim();
    save.disabled = true;
    try {
      const r = await fetch(`/api/media/${id}`, {
        method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ caption: next }),
      });
      if (!r.ok) throw new Error('save failed');
      const d = await r.json();
      renderCaption(captionEl, user, d.caption);
    } catch {
      toast('couldn\u2019t save caption \u2014 try again');
      save.disabled = false;
    }
  });
}

// Custom confirm dialog — OurPhoto never uses the browser's blocking
// confirm()/alert()/prompt(), which look and feel out of place next to a
// native-feeling app and can't be styled, animated, or made to respect
// reduced-motion. Resolves true on confirm, false on cancel or dismiss
// (Esc, backdrop click, closing some other way) — every path through
// <dialog>'s 'close' event is covered, so this never hangs the caller.
const confirmDialogEl = $('#confirmDialog');
function askConfirm({ title, message, confirmLabel = 'confirm', cancelLabel = 'cancel', danger = false }) {
  return new Promise((resolve) => {
    $('#confirmTitle').textContent = title;
    $('#confirmMessage').textContent = message;
    const okBtn = $('#confirmOk');
    const cancelBtn = $('#confirmCancel');
    okBtn.textContent = confirmLabel;
    cancelBtn.textContent = cancelLabel;
    okBtn.classList.toggle('danger', danger);

    let decided = false;
    const finish = (result) => {
      if (decided) return;
      decided = true;
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      confirmDialogEl.removeEventListener('close', onClose);
      resolve(result);
    };
    const onOk = () => { finish(true); confirmDialogEl.close(); };
    const onCancel = () => { finish(false); confirmDialogEl.close(); };
    const onClose = () => finish(false); // Esc / backdrop click / any other dismissal

    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    confirmDialogEl.addEventListener('close', onClose);
    confirmDialogEl.showModal();
  });
}

async function deletePost(id, article) {
  const sure = await askConfirm({
    title: 'delete this post?',
    message: 'this can\u2019t be undone. the photo or video will be gone for everyone.',
    confirmLabel: 'delete',
    danger: true,
  });
  if (!sure) return;
  article.classList.add('removing');
  try {
    const r = await fetch(`/api/media/${id}`, { method: 'DELETE' });
    if (!r.ok) throw new Error('delete failed');
    article.remove();
  } catch {
    article.classList.remove('removing');
    toast('couldn\u2019t delete that post \u2014 try again');
  }
}

function formatBytes(n) {
  if (!Number.isFinite(n) || n <= 0) return null;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

// Per-post detail line: dimensions, how much smaller the stored copy is
// than the original, and stored size — only the parts we actually have.
function formatMediaDetails(item) {
  const parts = [];
  if (item.width && item.height) parts.push(`${item.width}\u00d7${item.height}`);
  const stored = formatBytes(item.displaySize);
  const original = formatBytes(item.trueOriginalSize);
  if (stored && original && item.trueOriginalSize > item.displaySize) {
    const pct = Math.round((1 - item.displaySize / item.trueOriginalSize) * 100);
    parts.push(`${stored} (${pct}% smaller than the ${original} original)`);
  } else if (stored) {
    parts.push(stored);
  }
  return parts.join(' \u00b7 ');
}

function relTime(ts) {
  const s = Math.max(1, Math.floor((Date.now() - ts) / 1000));
  const units = [[31536000, 'y'], [2592000, 'mo'], [86400, 'd'], [3600, 'h'], [60, 'm']];
  for (const [secs, label] of units) if (s >= secs) return `${Math.floor(s / secs)}${label} ago`;
  return 'just now';
}

function openViewer(item, src) {
  const isVideo = item.kind === 'video';
  viewerBody.innerHTML = isVideo
    ? `<video src="${src}" controls autoplay playsinline></video>`
    : `<img src="${src}" alt="">`;
  const el = viewerBody.querySelector('img, video');
  el.addEventListener('error', () => { viewer.close(); toast('couldn\u2019t load that one'); });
  el.addEventListener('contextmenu', (e) => e.preventDefault());
  el.addEventListener('dragstart', (e) => e.preventDefault());
  if (isVideo) {
    el.muted = !sound.on;
    el.addEventListener('volumechange', () => {
      if (sound.on === el.muted) {
        sound.on = !el.muted;
        applySound();
      }
    });
  }
  enableZoom(el);
  if (document.startViewTransition) document.startViewTransition(() => viewer.showModal());
  else viewer.showModal();
}

// Anchors every zoom change (wheel, pinch, double-tap) at the actual
// pointer/tap position rather than the element's center, and clamps panning
// so the media can never be dragged fully out of view.
function enableZoom(el) {
  const container = viewerBody;
  const pointers = new Map();
  let scale = 1, tx = 0, ty = 0;
  let startScale = 1, startDist = 0;
  let dragStart = null;
  const MIN = 1, MAX = 5;

  function apply(withTransition = false) {
    el.style.transition = withTransition ? 'transform .32s cubic-bezier(.22,1,.36,1)' : '';
    el.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
    el.classList.toggle('zoomed', scale > 1.01);
  }

  function clampPan() {
    const maxX = Math.max(0, (el.offsetWidth * scale - el.offsetWidth) / 2);
    const maxY = Math.max(0, (el.offsetHeight * scale - el.offsetHeight) / 2);
    tx = Math.min(maxX, Math.max(-maxX, tx));
    ty = Math.min(maxY, Math.max(-maxY, ty));
  }

  function zoomTo(newScale, clientX, clientY, withTransition = false) {
    newScale = Math.min(MAX, Math.max(MIN, newScale));
    const rect = container.getBoundingClientRect();
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    const localX = (clientX - (centerX + tx)) / scale;
    const localY = (clientY - (centerY + ty)) / scale;
    tx = clientX - localX * newScale - centerX;
    ty = clientY - localY * newScale - centerY;
    scale = newScale;
    clampPan();
    apply(withTransition);
  }

  function dist() {
    const [a, b] = [...pointers.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  }
  function midpoint() {
    const [a, b] = [...pointers.values()];
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  }

  el.addEventListener('pointerdown', (e) => {
    el.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {
      startDist = dist();
      startScale = scale;
      dragStart = null;
    } else if (scale > 1.001) {
      dragStart = { x: e.clientX - tx, y: e.clientY - ty };
      el.classList.add('panning');
    }
  });

  el.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {
      e.preventDefault();
      const mid = midpoint();
      zoomTo(startScale * (dist() / startDist), mid.x, mid.y);
    } else if (dragStart) {
      e.preventDefault();
      tx = e.clientX - dragStart.x;
      ty = e.clientY - dragStart.y;
      clampPan();
      apply();
    }
  });

  function release(e) {
    pointers.delete(e.pointerId);
    if (pointers.size === 0) {
      dragStart = null;
      el.classList.remove('panning');
      if (scale <= 1.001) { scale = 1; tx = 0; ty = 0; apply(true); }
    }
  }
  el.addEventListener('pointerup', release);
  el.addEventListener('pointercancel', release);

  function toggleZoomAt(clientX, clientY) {
    if (scale > 1.001) { scale = 1; tx = 0; ty = 0; apply(true); }
    else zoomTo(2.5, clientX, clientY, true);
  }
  el.addEventListener('dblclick', (e) => { e.preventDefault(); toggleZoomAt(e.clientX, e.clientY); });

  let lastTap = 0, lastTapPos = null;
  el.addEventListener('pointerup', (e) => {
    if (e.pointerType === 'mouse') return;
    const now = Date.now();
    if (now - lastTap < 300 && lastTapPos && Math.hypot(e.clientX - lastTapPos.x, e.clientY - lastTapPos.y) < 30) {
      toggleZoomAt(e.clientX, e.clientY);
    }
    lastTap = now;
    lastTapPos = { x: e.clientX, y: e.clientY };
  });

  el.addEventListener('wheel', (e) => {
    e.preventDefault();
    zoomTo(scale * Math.exp(-e.deltaY * 0.0015), e.clientX, e.clientY);
  }, { passive: false });
}

$('#viewerClose').addEventListener('click', () => viewer.close());
// Closing on a click anywhere outside the media itself — not just a literal
// click on the <dialog> element's own padding — since viewerBody (the
// centering layer) now fills the whole dialog and letterboxes around
// non-square media instead of stretching to cover it.
viewer.addEventListener('click', (e) => { if (e.target === viewer || e.target === viewerBody) viewer.close(); });
viewer.addEventListener('close', () => { viewerBody.innerHTML = ''; });
viewer.addEventListener('close', () => { viewerBody.innerHTML = ''; });

$('#uploadForm').addEventListener('submit', (e) => e.preventDefault());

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

// Splits a byte stream into CHUNK_SIZE pieces, losslessly. Used both
// directly (raw bytes) and through a CompressionStream('gzip') pipe — the
// splitting logic itself doesn't care which.
async function streamToChunks(stream) {
  const reader = stream.getReader();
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

function blobToStream(blob) {
  return blob.stream ? blob.stream() : new Response(blob).body;
}

async function gzipBytes(bytes) {
  const chunks = await streamToChunks(new Response(bytes).body.pipeThrough(new CompressionStream('gzip')));
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) { out.set(c, offset); offset += c.length; }
  return out;
}

// Image compression (Canvas API, client-side — no server/paid dependency):
// WebP at the given quality, preserving aspect ratio and transparency,
// without resizing unless maxDim is given (thumbnails only).
async function encodeWebp(file, quality, maxDim = null) {
  const bitmap = await createImageBitmap(file);
  let { width, height } = bitmap;
  if (maxDim && Math.max(width, height) > maxDim) {
    const scale = maxDim / Math.max(width, height);
    width = Math.round(width * scale);
    height = Math.round(height * scale);
  }
  const canvas = ('OffscreenCanvas' in window) ? new OffscreenCanvas(width, height) : document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  const blob = canvas.convertToBlob
    ? await canvas.convertToBlob({ type: 'image/webp', quality })
    : await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', quality));
  return { blob, width, height };
}

// Video poster: grab one frame, encode it the same way as a photo thumbnail.
async function captureVideoPoster(file, quality, maxDim) {
  const url = URL.createObjectURL(file);
  try {
    const video = document.createElement('video');
    video.muted = true; video.playsInline = true; video.preload = 'metadata'; video.src = url;
    await new Promise((resolve, reject) => {
      video.addEventListener('loadeddata', resolve, { once: true });
      video.addEventListener('error', () => reject(new Error('could not read video for poster')), { once: true });
    });
    // Register the listener BEFORE setting currentTime — on a fast/cached
    // seek the 'seeked' event can fire before a listener added afterward
    // would ever see it, leaving this promise hung forever.
    const seeked = new Promise((resolve) => video.addEventListener('seeked', resolve, { once: true }));
    video.currentTime = Math.min(0.1, (video.duration || 1) / 2);
    await seeked;
    const vw = video.videoWidth, vh = video.videoHeight;
    let width = vw, height = vh;
    if (Math.max(width, height) > maxDim) {
      const scale = maxDim / Math.max(width, height);
      width = Math.round(width * scale);
      height = Math.round(height * scale);
    }
    const canvas = document.createElement('canvas');
    canvas.width = width; canvas.height = height;
    canvas.getContext('2d').drawImage(video, 0, 0, width, height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', quality));
    return { blob, width: vw, height: vh };
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Chooses gzip only when it measurably helps — WebP (and most video
// codecs) are already compressed, so gzip's own overhead can make the
// gzip'd version larger. Never assumed; always measured.
async function chooseCompression(bytes) {
  const gz = await gzipBytes(bytes);
  return gz.byteLength < bytes.byteLength ? { compression: 'gzip', bytes: gz } : { compression: 'none', bytes };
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

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function uploadOneChunk(mediaId, index, bytes, hash, retries = 3) {
  let r = null;
  let networkError = null;
  try {
    r = await fetch('/api/upload/chunk', {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream', 'x-media-id': String(mediaId), 'x-chunk-index': String(index), 'x-chunk-hash': hash },
      body: bytes,
    });
  } catch (ex) {
    networkError = ex;
  }

  if (r && r.ok) return;

  if (retries > 0) {
    await wait(400 * (4 - retries));
    return uploadOneChunk(mediaId, index, bytes, hash, retries - 1);
  }

  if (networkError) throw new Error(`chunk ${index}: network error — ${networkError.message || 'could not reach the server'}`);
  const body = await r.json().catch(() => ({}));
  // `detail` (set by the server's catch-all handler) carries the real reason;
  // `error` alone is often just the generic string "server error" and hides it.
  throw new Error(`chunk ${index}: ${body.detail || body.error || `server returned HTTP ${r.status}`}`);
}

const MAIN_WEBP_QUALITY = 0.75;
const THUMB_WEBP_QUALITY = 0.5;
const THUMB_MAX_DIM = 640;

async function uploadThumb(mediaId, blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  await fetch('/api/upload/thumb', {
    method: 'POST',
    headers: { 'content-type': blob.type || 'image/webp', 'x-media-id': String(mediaId) },
    body: bytes,
  }).catch(() => {}); // best-effort: a missing thumbnail falls back to the full image client-side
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
    setPip($('#uploadPip'), 'thinking');

    // One real storage mechanism: images are always re-encoded to WebP
    // client-side (quality 75%, original dimensions preserved) before
    // anything else happens; video keeps its original bytes (no reliable
    // free client-side transcode) but still gets a WebP poster/thumbnail.
    stage.textContent = kind === 'video' ? 'reading the video\u2026' : 'converting to WebP\u2026';
    let mainBlob, width, height, thumbBlob;
    if (kind === 'image') {
      const main = await encodeWebp(file, MAIN_WEBP_QUALITY);
      mainBlob = main.blob; width = main.width; height = main.height;
      const thumb = await encodeWebp(file, THUMB_WEBP_QUALITY, THUMB_MAX_DIM);
      thumbBlob = thumb.blob;
    } else {
      mainBlob = file;
      const poster = await captureVideoPoster(file, THUMB_WEBP_QUALITY, THUMB_MAX_DIM).catch(() => null);
      width = poster?.width ?? null; height = poster?.height ?? null;
      thumbBlob = poster?.blob ?? null;
    }
    const mainBytes = new Uint8Array(await mainBlob.arrayBuffer());
    const contentSha256 = await sha256Hex(mainBytes);

    stage.textContent = 'asking Pip to make room\u2026';
    const initRes = await fetch('/api/upload/init', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        kind, mime: mainBlob.type || file.type || (kind === 'video' ? 'video/mp4' : 'image/webp'),
        originalSize: mainBytes.byteLength, caption, contentSha256, width, height, trueOriginalSize: file.size,
      }),
    });
    if (!initRes.ok) {
      const b = await initRes.json().catch(() => ({}));
      throw new Error(b.detail || b.error || 'could not start upload');
    }
    const init = await initRes.json();
    const { mediaId } = init;

    if (!init.deduped) {
      // Never assume gzip helps an already-compressed format — measure it.
      stage.textContent = 'packing it lossless\u2026';
      const { compression, bytes } = await chooseCompression(mainBytes);
      const chunks = await streamToChunks(new Response(bytes).body);

      setPip($('#uploadPip'), 'excited');
      stage.textContent = `sending 0/${chunks.length} pieces\u2026`;
      const hashes = await uploadChunksParallel(mediaId, chunks, (done, total) => {
        bar.value = Math.round((done / total) * 100);
        stage.textContent = `sending ${done}/${total} pieces\u2026`;
      });

      if (thumbBlob) { stage.textContent = 'saving a preview\u2026'; await uploadThumb(mediaId, thumbBlob); }

      stage.textContent = 'checking every byte\u2026';
      const manifestSha256 = await sha256Hex(new TextEncoder().encode(hashes.join(',')));
      const completeRes = await fetch('/api/upload/complete', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mediaId, manifestSha256, compression, width, height, trueOriginalSize: file.size }),
      });
      if (!completeRes.ok) {
        const b = await completeRes.json().catch(() => ({}));
        throw new Error(b.detail || b.error || 'could not finish upload');
      }
    } else {
      // Identical content already exists on the server — nothing to
      // upload, and no thumbnail to send either (it's served from the
      // original post automatically).
      bar.value = 100;
    }

    clearTransient();
    renderPost({
      id: mediaId, user: me, kind, caption, createdAt: Date.now(), loveCount: 0, loved: false, commentCount: 0,
      width, height, displaySize: mainBytes.byteLength, trueOriginalSize: file.size,
    }, { prepend: true, eager: true });
    $('#caption').value = '';
    composeDialog.close();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    toast('posted! Pip approves.', 3200, 'celebrating');
    setPip($('#uploadPip'), 'celebrating');
  } catch (ex) {
    err.textContent = ex.message || 'upload failed.';
    setPip($('#uploadPip'), 'sad');
  } finally {
    bar.hidden = true;
    stage.hidden = true;
  }
}

async function sharePost(item) {
  const url = `${SHARE_ORIGIN}/#/p/${item.id}`;
  const title = `${item.user} on OurPhoto`;
  if (navigator.share) {
    try { await navigator.share({ title, text: item.caption || '', url }); } catch {}
    return;
  }
  try {
    await navigator.clipboard.writeText(url);
    toast('link copied. friends need to be signed in to open it.', 3200, 'happy');
  } catch {
    showLinkDialog(url);
  }
}

const linkDialogEl = $('#linkDialog');
function showLinkDialog(url) {
  const field = $('#linkField');
  field.value = url;
  linkDialogEl.showModal();
  field.focus();
  field.select();
}
$('#linkClose').addEventListener('click', () => linkDialogEl.close());
$('#linkCopy').addEventListener('click', async () => {
  const field = $('#linkField');
  field.select();
  try {
    await navigator.clipboard.writeText(field.value);
    toast('link copied.', 2000, 'happy');
  } catch {
    document.execCommand('copy'); // last-resort fallback for the rare browser without clipboard-write permission
  }
  linkDialogEl.close();
});

async function handleDeepLink() {
  if (!me) return;
  const hash = location.hash;
  if (hash === '#/friends') { showAppView('friends'); return; }
  const m = /^#\/p\/(\d+)$/.exec(hash);
  if (!m) return;
  const id = m[1];
  try {
    const r = await fetch(`/api/photos?id=${id}`);
    if (!r.ok) throw new Error('missing');
    const { item } = await r.json();
    openViewer(item, `/api/media/${id}`);
  } catch {
    toast('couldn\u2019t find that post', 3200, 'confused');
    history.replaceState(null, '', location.pathname + location.search);
  }
}
window.addEventListener('hashchange', handleDeepLink);
viewer.addEventListener('close', () => {
  if (/^#\/p\/\d+$/.test(location.hash)) history.replaceState(null, '', location.pathname + location.search);
});

const notifyBtn = $('#notifyBtn');
const notifyDialog = $('#notifyDialog');
const notifyStatus = $('#notifyStatus');
const notifyToggle = $('#notifyToggle');
const notifyPrefs = $('#notifyPrefs');
const notifyTest = $('#notifyTest');
const notifyError = $('#notifyError');
const prefInputs = { posts: $('#prefPosts'), likes: $('#prefLikes'), comments: $('#prefComments') };

async function renderNotifyDialog(celebrate = false) {
  notifyError.textContent = '';
  notifyToggle.hidden = true;
  notifyPrefs.hidden = true;
  notifyTest.hidden = true;
  let state;
  try {
    state = await pushState();
  } catch (ex) {
    setPip($('#notifyPip'), 'confused');
    notifyStatus.textContent = 'Could not check this device. Try again in a moment.';
    return;
  }
  if (!state.supported) {
    setPip($('#notifyPip'), state.ios ? 'curious' : 'confused');
    notifyStatus.textContent = state.reason;
    return;
  }
  if (state.permission === 'denied') {
    setPip($('#notifyPip'), 'sad');
    notifyStatus.textContent = 'Notifications are blocked for OurPhoto. Allow them in your browser or phone settings, then come back here.';
    return;
  }
  notifyToggle.hidden = false;
  if (state.subscribed) {
    setPip($('#notifyPip'), celebrate ? 'celebrating' : 'happy');
    notifyStatus.textContent = 'Notifications are on for this device.';
    notifyToggle.textContent = 'turn off on this device';
    notifyToggle.classList.remove('primary');
    notifyToggle.dataset.mode = 'off';
    notifyPrefs.hidden = false;
    notifyTest.hidden = false;
    for (const [key, input] of Object.entries(prefInputs)) input.checked = state.prefs[key] !== false;
  } else {
    setPip($('#notifyPip'), 'welcoming');
    notifyStatus.textContent = 'Get a nudge when friends post, love or comment. Pip will only knock when it matters.';
    notifyToggle.textContent = 'turn on notifications';
    notifyToggle.classList.add('primary');
    notifyToggle.dataset.mode = 'on';
  }
}

notifyBtn.addEventListener('click', () => { notifyDialog.showModal(); renderNotifyDialog(); });
$('#notifyClose').addEventListener('click', () => notifyDialog.close());

notifyToggle.addEventListener('click', async () => {
  notifyToggle.disabled = true;
  notifyError.textContent = '';
  const turningOn = notifyToggle.dataset.mode === 'on';
  try {
    if (turningOn) await enablePush(); else await disablePush();
    await renderNotifyDialog(turningOn);
  } catch (ex) {
    notifyError.textContent = ex.message || 'something went wrong';
    setPip($('#notifyPip'), 'sad');
  } finally {
    notifyToggle.disabled = false;
  }
});

for (const [key, input] of Object.entries(prefInputs)) {
  input.addEventListener('change', async () => {
    try { await savePrefs({ [key]: input.checked }); } catch { input.checked = !input.checked; notifyError.textContent = 'could not save that choice'; }
  });
}

notifyTest.addEventListener('click', async () => {
  notifyTest.disabled = true;
  notifyError.textContent = '';
  try {
    const r = await sendTest();
    if (!r.sent) notifyError.textContent = 'The test did not reach this device. Turn notifications off and on again.';
  } catch (ex) {
    notifyError.textContent = ex.message || 'could not send a test';
  } finally {
    notifyTest.disabled = false;
  }
});

const PUSH_FACES = { post: 'excited', love: 'happy', comment: 'curious', test: 'celebrating' };

function initNotifications() {
  notifyBtn.hidden = false;
  listenToServiceWorker({
    onPush: (payload) => toast(payload.body ? `${payload.title}: ${payload.body}` : payload.title || 'something new', 4800, PUSH_FACES[payload.type] || 'happy'),
    onNavigate: (url) => {
      const next = new URL(url, location.origin);
      if (next.hash && next.hash !== location.hash) location.hash = next.hash;
      else handleDeepLink();
    },
  });
}

const offlineBar = $('#offlineBar');
function syncOffline() {
  offlineBar.hidden = navigator.onLine;
  if (navigator.onLine) mountPenguins(offlineBar);
}
window.addEventListener('offline', () => { syncOffline(); mountPenguins(offlineBar); });
window.addEventListener('online', () => {
  syncOffline();
  toast('back online', 2400, 'happy');
  if (me && feed.querySelector('.feedState') && !feed.querySelector('.post')) reloadFeed();
});
syncOffline();
mountPenguins(offlineBar);


if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

boot();
