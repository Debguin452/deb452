// One Pip for the whole signed-in app: he walks, visits each Pip spot, climbs the + button and reacts to you.
import { attach, jump } from './mascot3d.js';
import { pip } from './mascot.js';

const SIZE = 72;
const SPOTS = '.mascot, .uploadPip, .profilePip, .notifyPip, .friendsPip';
let el, x = 8, y = 0, size = SIZE, at = { x: 0, y: 0 }, dir = 1, target = 160, perch = null, field = null, rest = 0, last = 0, hop = null, room = null;

const shown = (n) => n && n.getClientRects().length > 0 && !n.hidden;
const plus = () => (room ? null : ['#mobileUpload', '#fab'].map((s) => document.querySelector(s)).find(shown));
// every place a still Pip used to sit, on the screen or dialog you are looking at
const spots = () => [...(room || document.querySelector('#app')).querySelectorAll(SPOTS)]
  .filter((n) => n !== el && shown(n) && (room || !n.closest('dialog')) && n.getBoundingClientRect().bottom > 0 && n.getBoundingClientRect().top < innerHeight);
const box = () => room?.getBoundingClientRect() ?? { left: 0, right: innerWidth, bottom: document.querySelector('#mobileBar')?.getClientRects()[0]?.top ?? innerHeight - 4 };
const floor = () => Math.min(innerHeight, box().bottom) - SIZE + 6;
const clampX = (v, w = size) => Math.max(box().left, Math.min(box().right - w, v));

function goal() {
  if (field?.isConnected) {
    const r = field.getBoundingClientRect();
    return { x: clampX(r.right - SIZE), y: r.top - SIZE + 8, w: SIZE };
  }
  const b = perch && shown(perch) ? perch.getBoundingClientRect() : null;
  if (b && perch.matches(SPOTS)) return { x: b.left, y: b.top, w: b.width };
  if (b) return { x: clampX(b.left + b.width / 2 - SIZE / 2), y: b.top - SIZE + 8, w: SIZE };
  return { x: clampX(target), y: floor(), w: SIZE };
}

function next() {
  const places = [...spots(), plus()].filter((n) => n && n !== perch);
  perch = places.length && Math.random() < .65 ? places[Math.floor(Math.random() * places.length)] : null;
  target = box().left + Math.random() * (box().right - box().left - SIZE);
}

// follow the person into dialogs that have a place for him; stay out of the rest
function enter() {
  const open = [...document.querySelectorAll('dialog[open]')];
  const top = document.activeElement?.closest('dialog[open]') || open.at(-1);
  const welcome = !top || top.matches('#profileDialog, #albumsDialog') || [...top.querySelectorAll(SPOTS)].some((n) => n !== el);
  const nextRoom = welcome ? top || null : null;
  if (nextRoom !== room) {
    room = nextRoom;
    (room || document.body).append(el);
    el.hidden = false;
    at = { x: 0, y: 0 };
    el.style.translate = '0 0';
    perch = spots()[0] || null;
    rest = 0;
  }
  return welcome;
}

function step(now) {
  requestAnimationFrame(step);
  const dt = Math.min(.05, (now - last) / 1000);
  last = now;
  const signedIn = !document.querySelector('#app').hidden;
  document.body.classList.toggle('roaming', signedIn);
  el.hidden = !signedIn || !enter();
  if (el.hidden) return;
  if (perch && !shown(perch)) perch = null;
  if (!perch && !field && !rest) perch = spots()[0] || null;
  const to = goal();
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  size += (to.w - size) * Math.min(1, dt * 6);
  el.style.width = `${size}px`;
  if (still) { x = to.x; y = to.y; hop = null; }
  else if (hop) {
    const k = Math.min(1, (now - hop.at) / 550);
    x = hop.x + (to.x - hop.x) * k;
    y = hop.y + (to.y - hop.y) * k - Math.sin(Math.PI * k) * 60;
    if (k === 1) { hop = null; jump(el); }
    el.dataset.walk = '0';
  } else if (Math.abs(to.y - y) > 14) {
    hop = { x, y, at: now };
  } else {
    y = to.y;
    const dx = to.x - x;
    const moving = Math.abs(dx) > 3;
    if (moving) {
      dir = Math.sign(dx);
      x += dir * Math.min(Math.abs(dx), 85 * dt);
    } else if (!rest) rest = now + 1800 + Math.random() * 1800;
    else if (now > rest) { rest = 0; if (!field) next(); }
    el.dataset.walk = moving ? String(dir) : '0';
  }
  // take on the mood of the spot he is standing on, but never doze off
  const mood = perch?.dataset.pip;
  el.dataset.pip = mood && mood !== 'sleeping' ? mood : 'happy';
  // inside a dialog "fixed" can be relative to the dialog, so measure where zero really is
  const r = el.getBoundingClientRect();
  const origin = { x: r.left - at.x, y: r.top - at.y };
  at = { x: x - origin.x, y: y - origin.y };
  el.style.translate = `${at.x}px ${at.y}px`;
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
  const typing = (n) => n.matches?.('input:not([type=checkbox]):not([type=file]), textarea') && !n.closest('dialog');
  addEventListener('focusin', (e) => { if (typing(e.target)) field = e.target; });
  addEventListener('focusout', () => { field = null; });
  addEventListener('input', (e) => { if (e.target === field && !hop) jump(el); });
  addEventListener('click', (e) => {
    if (e.target.closest('.loveBtn, .saveBtn')) jump(el);
    else if (e.target.closest('#mobileUpload, #fab')) { perch = plus() || null; jump(el); }
  }, true);
  requestAnimationFrame((now) => { last = now; step(now); });
}
