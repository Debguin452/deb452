// One Pip for the whole signed-in app: he walks, visits each Pip spot, climbs the + button and reacts to you.
import { attach, jump, hurt } from './mascot3d.js';
import { pip } from './mascot.js';

const SIZE = 72;
const SPOTS = '.mascot, .uploadPip, .profilePip, .notifyPip, .friendsPip';
let el, x = 8, y = 0, size = SIZE, at = { x: 0, y: 0 }, dir = 1, target = 160, perch = null, field = null, rest = 0, last = 0, hop = null, room = null;
let ground = null, grab = null, fall = null, act = null, welcome = true, signedIn = false, checked = -1e4;

const shown = (n) => n && n.getClientRects().length > 0 && !n.hidden;
const plus = () => (room ? null : ['#mobileUpload', '#fab'].map((s) => document.querySelector(s)).find(shown));
// every place a still Pip used to sit, on the screen or dialog you are looking at
const spots = () => [...(room || document.querySelector('#app')).querySelectorAll(SPOTS)]
  .filter((n) => n !== el && shown(n) && (room || !n.closest('dialog')) && n.getBoundingClientRect().top > (room ? 0 : 60) && n.getBoundingClientRect().bottom < floor() + SIZE);
const box = () => room?.getBoundingClientRect() ?? { left: 0, right: innerWidth, bottom: document.querySelector('#mobileBar')?.getClientRects()[0]?.top ?? innerHeight - 4 };
const floor = () => Math.min(innerHeight, box().bottom) - SIZE + 6;
const clampX = (v, w = size) => Math.max(box().left, Math.min(box().right - w, v));

function goal() {
  const b = perch && shown(perch) ? perch.getBoundingClientRect() : null;
  if (b && perch.matches(SPOTS)) return { x: b.left, y: b.top, w: b.width };
  if (b) return { x: clampX(b.left + b.width / 2 - SIZE / 2), y: b.top - SIZE + 8, w: SIZE };
  const button = plus()?.getBoundingClientRect();
  const limit = button ? button.left - SIZE + 6 : Infinity;
  return { x: Math.min(clampX(target, SIZE), limit), y: floor(), w: SIZE };
}

// mostly he strolls along the bar; now and then he climbs the + button or plays
function next(now) {
  const dice = Math.random();
  if (dice < .15) {
    act = { mood: ['welcoming', 'excited', 'curious'][Math.floor(Math.random() * 3)], until: now + 2600 };
    if (act.mood === 'excited') jump(el);
    return;
  }
  const button = plus();
  perch = button && button !== perch && dice < .3 ? button : null;
  const { left, right } = box();
  const end = button ? Math.min(right, button.getBoundingClientRect().left + 6) : right;
  const span = end - left - SIZE;
  // always a real walk: at least a third of the bar away from where he stands
  target = left + ((x - left + span * (.33 + Math.random() * .34)) % span);
}

// follow the person into dialogs that have a place for him; stay out of the rest
function enter() {
  const open = [...document.querySelectorAll('dialog[open]')];
  const top = document.activeElement?.closest('dialog[open]') || open.at(-1);
  const welcome = !top || [...top.querySelectorAll(SPOTS)].some((n) => n !== el);
  const nextRoom = welcome ? top || null : null;
  if (nextRoom !== room) {
    room = nextRoom;
    (room || document.body).append(el);
    el.hidden = false;
    at = { x: 0, y: 0 };
    el.style.translate = '0 0';
    perch = room ? spots()[0] || null : null;
    rest = 0;
  }
  return welcome;
}

function step(now) {
  requestAnimationFrame(step);
  const dt = Math.min(.05, (now - last) / 1000);
  last = now;
  // the page is only searched a few times a second, not on every frame
  if (now - checked > 200) {
    checked = now;
    signedIn = !document.querySelector('#app').hidden;
    document.body.classList.toggle('roaming', signedIn);
    welcome = signedIn && enter();
    el.hidden = !welcome;
    el.classList.toggle('shy', !!field?.isConnected && field.getBoundingClientRect().bottom > floor() - 8);
    // hung from the bottom edge like the bar itself, so the browser keeps the two together between frames
    el.style.bottom = `${(document.querySelector('#mobileBar')?.offsetHeight || 4) - 6}px`;
  }
  if (!welcome) return;
  // the screen changes height as the browser's toolbar slides: move with the bar, don't chase it
  const level = floor();
  if (ground !== null && !grab) { y += level - ground; if (hop) hop.y += level - ground; if (fall) fall.from += level - ground; }
  ground = level;
  // measure before writing anything, so the browser lays out once per frame
  const r = el.getBoundingClientRect();
  const origin = { x: r.left - at.x, y: r.top - at.y };
  const place = () => {
    const nextX = x - origin.x, nextY = y - origin.y;
    if (Math.abs(nextX - at.x) < .1 && Math.abs(nextY - at.y) < .1) return;
    at = { x: nextX, y: nextY };
    el.style.translate = `${nextX}px ${nextY}px`;
  };
  if (grab?.moved) {
    el.dataset.pip = 'surprised';
    el.dataset.walk = '0';
    return place();
  }
  if (fall) {
    fall.speed += 2200 * dt;
    y += fall.speed * dt;
    const ground = fall.spot ? fall.spot.getBoundingClientRect().top : floor();
    if (y >= ground) {
      y = ground;
      if (ground - fall.from > 50) {
        hurt(el);
        el.classList.add('ouch');
        setTimeout(() => el.classList.remove('ouch'), 1600);
        act = { mood: 'sad', until: now + 2800 };
      }
      perch = fall.spot;
      target = x;
      rest = now + 9000;
      fall = null;
    }
    el.dataset.walk = '0';
    return place();
  }
  if (perch && !shown(perch)) perch = null;
  const to = goal();
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (size !== to.w) {
    size = Math.abs(to.w - size) < .5 ? to.w : size + (to.w - size) * Math.min(1, dt * 6);
    el.style.width = `${size}px`;
  }
  if (still) { x = to.x; y = to.y; hop = null; }
  else if (hop) {
    const k = Math.min(1, (now - hop.at) / 550);
    x = hop.x + (to.x - hop.x) * k;
    y = hop.y + (to.y - hop.y) * k - Math.sin(Math.PI * k) * 60;
    if (k === 1) { hop = null; jump(el); }
    el.dataset.walk = '0';
  } else if (Math.abs(to.y - y) > 14 && (perch || field || Math.abs(to.y - y) > 90)) {
    hop = { x, y, at: now };
  } else {
    y = to.y;
    const dx = to.x - x;
    const moving = Math.abs(dx) > 3;
    if (moving) {
      dir = Math.sign(dx);
      x += dir * Math.min(Math.abs(dx), 85 * dt);
    } else if (!rest) rest = now + 2200 + Math.random() * 2500;
    else if (now > rest) { rest = 0; if (!field) next(now); }
    el.dataset.walk = moving ? String(dir) : '0';
  }
  if (act && now > act.until) act = null;
  const mood = perch?.dataset.pip;
  el.dataset.pip = act?.mood || (mood && mood !== 'sleeping' ? mood : 'happy');
  place();
}

// pick him up, carry him, let go: he drops, and a long drop hurts
function carry() {
  el.addEventListener('pointerdown', (e) => {
    grab = { dx: e.clientX - x, dy: e.clientY - y, sx: e.clientX, sy: e.clientY, moved: false };
    fall = hop = null;
  });
  el.addEventListener('pointermove', (e) => {
    if (!grab) return;
    grab.moved ||= Math.hypot(e.clientX - grab.sx, e.clientY - grab.sy) > 6;
    if (!grab.moved) return;
    x = clampX(e.clientX - grab.dx);
    y = Math.max(0, Math.min(floor(), e.clientY - grab.dy));
  });
  const release = () => {
    if (grab?.moved) {
      // let go just above one of his places and he lands on it
      const spot = spots().find((n) => {
        const b = n.getBoundingClientRect();
        return Math.abs(b.left + b.width / 2 - x - size / 2) < b.width / 2 && b.top >= y - 10;
      }) || null;
      perch = null;
      act = null;
      fall = { speed: 0, from: y, spot };
    }
    grab = null;
  };
  el.addEventListener('pointerup', release);
  el.addEventListener('pointercancel', release);
}

export function start() {
  if (el) return;
  el = document.createElement('div');
  el.className = 'mascot roamPip';
  el.dataset.pip = 'happy';
  el.innerHTML = pip('happy');
  document.body.append(el);
  y = innerHeight - 2 * SIZE;
  attach(el);
  carry();
  const typing = (n) => n.matches?.('input:not([type=checkbox]):not([type=file]), textarea') && !n.closest('dialog');
  addEventListener('focusin', (e) => { if (typing(e.target)) field = e.target; });
  addEventListener('focusout', () => { field = null; });
  addEventListener('input', (e) => { if (e.target === field && !hop) jump(el); });
  addEventListener('click', (e) => {
    if (e.target.closest('.loveBtn, .saveBtn')) jump(el);
    else if (e.target.closest('#mobileUpload, #fab')) { perch = plus() || null; jump(el); }
  }, true);
  addEventListener('scroll', () => {
    if (perch?.matches(SPOTS)) { perch = null; target = x; rest = performance.now() + 9000; }
  }, { passive: true, capture: true });
  requestAnimationFrame((now) => { last = now; step(now); });
}
