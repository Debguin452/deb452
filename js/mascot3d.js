const VS = `attribute vec3 p,n;uniform mat3 M;uniform vec3 O,S,H;uniform float B,V,W;varying vec3 N,Q;
mat3 rx(float a){return mat3(1,0,0,0,cos(a),sin(a),0,-sin(a),cos(a));}
mat3 ry(float a){return mat3(cos(a),0,-sin(a),0,1,0,sin(a),0,cos(a));}
mat3 rz(float a){return mat3(cos(a),sin(a),0,-sin(a),cos(a),0,0,0,1);}
void main(){
 vec3 w=M*p+O;Q=M*p;
 float k=B*smoothstep(-.15,.4,w.y);
 mat3 h=ry(H.x*k)*rx(H.y*k)*rz(H.z*k),view=rx(.1)*ry(V);
 vec3 c=vec3(0,.1,0);w=view*(h*(w-c)+c);
 N=view*h*(M*(n/S));
 float d=1.-w.z*.1;
 gl_Position=vec4((w.x+W)*.75,(w.y-.02)*.75,-w.z*.3*d,d);}`;

const FS = `precision mediump float;varying vec3 N,Q;uniform vec3 C;uniform float P,A,R;
float spot(vec2 q){return 1.-smoothstep(.96,1.04,length(q));}
void main(){
 vec3 n=normalize(N),c=C;
 if(P>.5&&Q.z>0.){
  float white=max(spot((Q.xy-vec2(0,-.43))/vec2(.56,.55)),spot((vec2(abs(Q.x)-.2,Q.y-.52))/vec2(.3,.32)));
  c=mix(c,vec3(.98,.96,.91),white);
  c=mix(c,vec3(.98,.55,.55),.5*spot((vec2(abs(Q.x)-.36,Q.y-.38))/vec2(.09,.05)));}
 if(A<1.){gl_FragColor=vec4(0,0,0,1)*A*n.z*n.z;return;}
 vec3 key=normalize(vec3(-.45,.65,.65)),fill=normalize(vec3(.6,.2,.45));
 float dk=dot(n,key)*.5+.5,df=max(dot(n,fill),0.),ao=.68+.32*max(n.y,0.);
 float gloss=mix(10.,70.,R),spec=mix(.05,.32,R);
 float s=pow(max(dot(n,normalize(key+vec3(0,0,1))),0.),gloss);
 float rim=pow(1.-max(n.z,0.),3.);
 vec3 col=c*ao*(.4+.66*dk*dk)+c*df*.13+s*spec+rim*vec3(.22,.21,.27);
 gl_FragColor=vec4(col,1);}`;

const NAVY = [.09, .11, .2], GOLD = [.87, .706, .322], ORANGE = [1, .54, .1], WHITE = [.99, .99, .97], BLACK = [.03, .03, .05];
const PROFILE = [[0, -.98], [0, -.98], [.5, -.93], [.73, -.66], [.77, -.3], [.67, .08], [.61, .42], [.57, .72], [.43, .97], [.23, 1.09], [0, 1.12], [0, 1.12]];

function surface(cols, rows, at) {
  const data = [], index = [];
  for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) data.push(...at(i / cols, j / rows));
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const a = j * (cols + 1) + i, b = a + cols + 1;
    index.push(a, a + 1, b, b, a + 1, b + 1);
  }
  return { data, index };
}

const spline = (t) => {
  const last = PROFILE.length - 3;
  const i = Math.min(last - 1, Math.floor(t * last)), u = t * last - i;
  return [0, 1].map((k) => {
    const [a, b, c, d] = [0, 1, 2, 3].map((o) => PROFILE[i + o][k]);
    return .5 * (2 * b + (c - a) * u + (2 * a - 5 * b + 4 * c - d) * u * u + (3 * b - a - 3 * c + d) * u * u * u);
  });
};

const box = () => {
  const data = [], index = [];
  for (let face = 0; face < 6; face++) {
    const k = face % 3, sign = face < 3 ? 1 : -1, n = [0, 0, 0];
    n[k] = sign;
    for (const [a, b] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      const p = [...n];
      p[(k + 1) % 3] = a;
      p[(k + 2) % 3] = b;
      data.push(...p, ...n);
    }
    index.push(...[0, 1, 2, 2, 1, 3].map((i) => face * 4 + i));
  }
  return { data, index };
};

const meshes = {
  box: box(),
  body: surface(64, 72, (u, v) => {
    const a = u * Math.PI * 2, [r, y] = spline(v);
    const [r0, y0] = spline(Math.max(0, v - .005)), [r1, y1] = spline(Math.min(1, v + .005));
    const len = Math.hypot(r1 - r0, y1 - y0), nr = (y1 - y0) / len, ny = (r0 - r1) / len;
    return [Math.sin(a) * r, y, Math.cos(a) * r * .9, Math.sin(a) * nr, ny, Math.cos(a) * nr / .9];
  }),
  ball: surface(32, 20, (u, v) => {
    const a = u * Math.PI * 2, b = (v - .5) * Math.PI;
    const p = [Math.sin(a) * Math.cos(b), Math.sin(b), Math.cos(a) * Math.cos(b)];
    return [...p, ...p];
  }),
  scarf: surface(64, 14, (u, v) => {
    const a = u * Math.PI * 2, b = v * Math.PI * 2, r = .665 + Math.cos(b) * .085;
    return [Math.sin(a) * r, Math.sin(b) * .085, Math.cos(a) * r * .9, Math.sin(a) * Math.cos(b), Math.sin(b), Math.cos(a) * Math.cos(b)];
  }),
};

const source = document.createElement('canvas');
const gl = source.getContext('webgl', { antialias: true, powerPreference: 'low-power' });
const loc = {};

function setup() {
  const program = gl.createProgram();
  for (const [type, code] of [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, FS]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, code);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.bindAttribLocation(program, 0, 'p');
  gl.bindAttribLocation(program, 1, 'n');
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return false;
  gl.useProgram(program);
  for (const name of 'MOSHBCPAVWR') loc[name] = gl.getUniformLocation(program, name);
  for (const mesh of Object.values(meshes)) {
    mesh.vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, mesh.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(mesh.data), gl.STATIC_DRAW);
    mesh.ibo = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(mesh.index), gl.STATIC_DRAW);
  }
  gl.enableVertexAttribArray(0);
  gl.enableVertexAttribArray(1);
  gl.enable(gl.DEPTH_TEST);
  return true;
}

const ready = !!gl && setup();
const UP = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];

function part(mesh, color, at, size, { axes = UP, bend = 1, paint = 0, alpha = 1, rough = .35 } = {}) {
  const m = meshes[mesh];
  gl.bindBuffer(gl.ARRAY_BUFFER, m.vbo);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, m.ibo);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
  gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
  gl.uniformMatrix3fv(loc.M, false, axes.flatMap((axis, i) => axis.map((x) => x * size[i])));
  gl.uniform3f(loc.S, ...size.map((s) => s * s));
  gl.uniform3f(loc.O, ...at);
  gl.uniform3f(loc.C, ...color);
  gl.uniform1f(loc.B, bend);
  gl.uniform1f(loc.P, paint);
  gl.uniform1f(loc.A, alpha);
  gl.uniform1f(loc.R, rough);
  gl.drawElements(gl.TRIANGLES, m.index.length, gl.UNSIGNED_SHORT, 0);
}

const unit = (v) => { const l = Math.hypot(...v) || 1; return v.map((x) => x / l); };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

// A limb segment's cross-section is an ellipse (radius .11 on one axis, `width` on
// the other), so its perpendicular frame must vary smoothly or the ellipse visibly
// twists ("snaps") as the limb moves. The first segment picks a stable reference
// axis from scratch (blending world x/z by how vertical the segment is); every
// later segment inherits and re-projects the previous segment's axis instead of
// recomputing one independently, so neighbouring segments never disagree on
// orientation at the joint between them.
function limb(from, to, width, extra, side, prevX) {
  const v = to.map((x, i) => x - from[i]);
  const up = unit(v.map((x) => -x));
  let x;
  if (prevX) {
    const along = prevX[0] * up[0] + prevX[1] * up[1] + prevX[2] * up[2];
    x = unit(prevX.map((p, i) => p - up[i] * along));
  } else {
    const turn = Math.max(0, Math.min(1, Math.max(-up[2], -up[1] + .6)));
    const ref = [1 - turn, 0, turn * side + .001];
    const along = ref[0] * up[0] + ref[2] * up[2];
    x = unit(ref.map((r, i) => r - up[i] * along));
  }
  part('ball', NAVY, from.map((f, i) => f + v[i] / 2), [.11, Math.hypot(...v) / 2 + extra, width], { axes: [x, up, cross(x, up)], bend: 0, rough: .3 });
  return x;
}

const bezier = (a, b, c, t) => { const u = 1 - t; return a.map((_, i) => u * u * a[i] + 2 * u * t * b[i] + t * t * c[i]); };
const FLIPPER_SEGMENTS = 6;

// One continuously curving, continuously tapering flipper (wide at the shoulder,
// flattening toward the tip) sampled along a smooth bezier through the shoulder,
// an elbow control point and the hand, instead of two straight segments meeting
// at a hard elbow kink. Segments overlap generously so there are no visible gaps
// or seams between them, and the perpendicular frame is carried continuously down
// the chain (see limb()) so there's no twist/orientation snap anywhere along it.
function flipper(side, [angle, radius, height], lift) {
  const shoulder = [side * .59, .1 + lift, .08];
  const hand = [side * radius * Math.cos(angle), height + lift, radius * Math.sin(angle)];
  const bow = Math.max(0, Math.sin(angle));
  const elbow = shoulder.map((x, i) => (x + hand[i]) / 2 + bow * [side * .5, -.08, .22][i]);
  let prevX = null;
  for (let i = 0; i < FLIPPER_SEGMENTS; i++) {
    const t0 = i / FLIPPER_SEGMENTS, t1 = (i + 1) / FLIPPER_SEGMENTS;
    const p0 = bezier(shoulder, elbow, hand, t0), p1 = bezier(shoulder, elbow, hand, t1);
    const w0 = .19 - .1 * Math.pow(t0, 1.3), w1 = .19 - .1 * Math.pow(t1, 1.3);
    const len = Math.hypot(...p1.map((x, k) => x - p0[k]));
    prevX = limb(p0, p1, (w0 + w1) / 2, len * .55, side, prevX);
  }
}

function render(pose, px) {
  if (source.width !== px) source.width = source.height = px;
  gl.viewport(0, 0, px, px);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.uniform3f(loc.H, pose.yaw, pose.pitch, pose.roll);
  gl.uniform1f(loc.V, pose.spin);
  gl.uniform1f(loc.W, pose.walk);
  const lift = pose.hop + pose.breathe;
  const drop = pose.sit * .1;
  const y = (v) => v + lift - drop;

  gl.depthMask(false);
  part('ball', BLACK, [0, -1.1, 0], [.82, .06, .5], { bend: 0, alpha: .3 });
  gl.depthMask(true);
  for (const s of [-1, 1]) part('ball', ORANGE, [s * (.3 + pose.sit * .08), -1 + pose.hop * .8 + Math.max(0, s * pose.step) * .11, .34 + pose.sit * .4], [.24, .11 + pose.sit * .03, .32], { bend: 0, rough: .5 });

  part('body', NAVY, [0, y(0), 0], [1, 1, 1], { paint: 1, rough: .3 });
  part('scarf', GOLD, [0, y(.08), 0], [1, 1, 1], { rough: .8 });
  part('ball', GOLD, [.27, y(-.2), .65], [.11, .27, .06], { rough: .8 });

  const open = Math.max(.08, pose.blink);
  for (const s of [-1, 1]) {
    part('ball', WHITE, [s * .21, y(.57), .5], [.14, .165 * open, .09], { rough: .55 });
    part('ball', BLACK, [s * .2 + pose.gazeX * .03, y(.57 - pose.gazeY * .03), .575], [.092, .112 * open, .05], { rough: .95 });
    part('ball', WHITE, [s * .2 + .03 + pose.gazeX * .03, y(.57 + .045 * open), .622], [.028, .028 * open, .012], { rough: 1 });
    part('ball', NAVY, [s * .21, y(.77 + pose.brow * .02), .49], [.11, .018, .04], { axes: [[1, s * pose.brow * .35, 0], [0, 1, 0], [0, 0, 1]], rough: .3 });
  }
  part('ball', ORANGE, [0, y(.39), .59], [.17, .072, .18], { rough: .5 });
  part('ball', ORANGE, [0, y(.33 - pose.mouth * .05), .56], [.115, .048, .14], { rough: .5 });

  if (pose.photo > .01) {
    const k = pose.photo, py = y(-.6 + .22 * k);
    part('box', WHITE, [0, py, .92], [.34 * k, .29 * k, .025], { bend: 0, rough: .2 });
    part('box', [.42, .68, .88], [0, py + .035 * k, .95], [.28 * k, .2 * k, .008], { bend: 0, rough: .15 });
    part('box', [.35, .65, .38], [0, py - .1 * k, .962], [.28 * k, .065 * k, .006], { bend: 0, rough: .15 });
    part('ball', GOLD, [.12 * k, py + .12 * k, .97], [.06 * k, .06 * k, .012], { bend: 0, rough: .85 });
  }
  for (const s of [-1, 1]) {
    const aim = s < 0 ? pose.left : pose.right;
    flipper(s, aim, lift - drop);
  }
}

const MOODS = {
  happy: {}, welcoming: { wave: 1 }, excited: { cheer: .8, hop: .5 }, celebrating: { cheer: 1, hop: 1 },
  curious: { roll: .17, scan: 1 }, thinking: { roll: -.12, scan: 1 }, surprised: { cheer: .45, mouth: 1 },
  sad: { roll: .09, pitch: .25, brow: 1 }, confused: { roll: .24, scan: 1, brow: .6 }, sleeping: { pitch: .25, shut: 1, sit: 1 },
};
const REST = [.11, .8, -.4], CHEER = [.1, 1.05, .36], WAVE = [.1, 1.08, .48], HIDE = [1.29, .78, .57], HOLD = [1.08, .97, -.4];
const mixAim = (a, b, t) => a.map((x, i) => x + (b[i] - x) * t);

const still = matchMedia('(prefers-reduced-motion: reduce)');
const hosts = new Map();
const pointer = { x: 0, y: 0, at: -1e4 };
let frameId = 0, idle = 0;

function goals(el, state, now) {
  const base = MOODS[el.dataset.pip] || MOODS.happy;
  const since = now - state.poked;
  const woken = !!base.shut && since < 6000;
  el.classList.toggle('awake', woken);
  const mood = woken ? { mouth: since < 1400 ? 1 : 0, cheer: since < 1400 ? .5 : 0 } : base;
  const t = still.matches ? 0 : now / 1000;
  const field = document.activeElement;
  const secret = field?.type === 'password' && el.closest('dialog') === field.closest('dialog');
  const peek = secret && field.value.length >= 8;
  const poke = base.shut || base.brow ? 0 : Math.max(0, 1 - since / 1200);
  const following = now - pointer.at < 2500;
  const box = following ? state.canvas.getBoundingClientRect() : null;
  const clamp = (v) => Math.max(-1, Math.min(1, v));
  const lx = following ? clamp((pointer.x - box.x - box.width / 2) / 300) : Math.sin(t * (mood.scan ? 1.1 : .45)) * (mood.scan ? .9 : .3);
  const ly = following ? clamp((pointer.y - box.y - box.height / 2) / 300) : 0;
  const holding = el.id === 'uploadPip' && ['thinking', 'excited'].includes(el.dataset.pip);
  const cheer = Math.max(mood.cheer || 0, poke ? 1 : 0);
  const stroll = (t + 9) % 14;
  const walking = !still.matches && !following && !secret && !holding && !poke && stroll < 4 && ['happy', 'welcoming'].includes(el.dataset.pip) && !el.closest('.feedState');
  const way = walking ? Math.cos(stroll / 4 * Math.PI * 2) : 0;
  const waving = mood.wave && !secret && !walking && t % 7 < 2.6;
  const swing = Math.sin(t * 7) * .2;

  let left = mixAim(REST, CHEER, cheer), right = left;
  if (waving) right = [WAVE[0], WAVE[1], WAVE[2] + swing * .5];
  if (holding) left = right = HOLD;
  if (secret) { left = HIDE; right = peek ? [HIDE[0], HIDE[1], .34] : HIDE; }
  return {
    yaw: secret ? 0 : lx * .18, pitch: secret ? 0 : ly * .1 + (mood.pitch || 0) * .7, roll: (mood.roll || 0) + (walking ? Math.sin(t * 8) * .07 : 0),
    walk: walking ? Math.sin(stroll / 4 * Math.PI * 2) * .28 : 0,
    step: walking ? Math.sin(t * 8) : 0,
    gazeX: lx, gazeY: ly, brow: mood.brow || 0, mouth: mood.mouth || (poke || (following && Math.hypot(lx, ly) < .2) ? 1 : 0),
    sit: mood.sit || el.closest('.feedState') ? 1 : 0, photo: holding ? 1 : 0,
    hopping: still.matches ? 0 : Math.max(mood.hop || 0, poke ? 1 : 0),
    shut: mood.shut || (secret && !peek) ? 1 : 0, left, right,
    spin: state.drag || now - state.touched < 5000 ? state.spin
      : Math.round(state.spin / 6.2832) * 6.2832 + (secret ? 0 : following ? lx * .5 : way * .7),
  };
}

function ease(state, key, goal, dt, stiffness = 11) {
  const value = state.pose[key], speed = state.speed[key] || 0;
  if (still.matches) { state.pose[key] = goal; return; }
  const next = speed + (stiffness * stiffness * (goal - value) - 2 * stiffness * speed) * dt;
  state.speed[key] = next;
  state.pose[key] = value + next * dt;
}

function draw(el, state, now) {
  const dt = Math.min(.033, (now - state.last) / 1000);
  state.last = now;
  const goal = goals(el, state, now);
  for (const [key, value] of Object.entries(goal)) {
    if (Array.isArray(value)) value.forEach((v, i) => {
      const id = key + i;
      state.pose[id] ??= v;
      ease(state, id, v, dt);
    });
    else { state.pose[key] ??= value; ease(state, key, value, dt); }
  }
  const t = now / 1000, phase = t % 4.3;
  const blink = still.matches || phase > .24 ? 1 : 1 - Math.sin(Math.PI * phase / .24);
  const p = state.pose;
  const px = Math.min(640, Math.round(el.offsetWidth * Math.min(2, devicePixelRatio)));
  render({
    ...p,
    left: [p.left0, p.left1, p.left2], right: [p.right0, p.right1, p.right2],
    blink: blink * (1 - p.shut),
    hop: p.hopping * .05 * (.5 - .5 * Math.cos(t * 9)),
    breathe: still.matches ? 0 : Math.sin(t * 2.2) * .012,
  }, px);
  if (state.canvas.width !== px) state.canvas.width = state.canvas.height = px;
  state.ctx.clearRect(0, 0, px, px);
  state.ctx.drawImage(source, 0, 0);
}

function frame(now) {
  frameId = 0;
  if (document.hidden) return;
  let visible = false;
  for (const [el, state] of hosts) {
    if (!el.isConnected) { hosts.delete(el); continue; }
    if (!el.offsetWidth || el.checkVisibility?.() === false) continue;
    visible = true;
    draw(el, state, now);
    el.classList.add('is3d');
  }
  if (!hosts.size) return;
  if (visible && !still.matches) frameId = requestAnimationFrame(frame);
  else idle = setTimeout(wake, 400);
}

function wake() {
  clearTimeout(idle);
  frameId ||= requestAnimationFrame(frame);
}

if (ready) {
  addEventListener('pointermove', (e) => Object.assign(pointer, { x: e.clientX, y: e.clientY, at: performance.now() }), { passive: true });
  addEventListener('pointerdown', (e) => Object.assign(pointer, { x: e.clientX, y: e.clientY, at: performance.now() }), { passive: true });
  for (const type of ['visibilitychange', 'focusin', 'click']) addEventListener(type, wake);
  source.addEventListener('webglcontextlost', () => {
    for (const el of hosts.keys()) el.classList.remove('is3d');
    hosts.clear();
  });
}

export function attach(el) {
  if (!ready || gl.isContextLost()) return;
  let state = hosts.get(el);
  if (!state) {
    const canvas = document.createElement('canvas');
    canvas.className = 'pip3d';
    canvas.setAttribute('aria-hidden', 'true');
    state = { canvas, ctx: canvas.getContext('2d'), pose: {}, speed: {}, last: performance.now(), poked: -1e4, spin: 0, touched: 0, drag: null };
    canvas.style.touchAction = 'pan-y';
    canvas.addEventListener('pointerdown', (e) => {
      state.drag = { x: e.clientX, spin: state.spin, moved: false };
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
      const drag = state.drag;
      if (!drag) return;
      const dx = e.clientX - drag.x;
      if (Math.abs(dx) > 6) drag.moved = true;
      if (drag.moved) state.spin = drag.spin + dx * .016;
    });
    for (const type of ['pointerup', 'pointercancel']) canvas.addEventListener(type, () => {
      if (type === 'pointerup' && state.drag && !state.drag.moved) state.poked = performance.now();
      state.drag = null;
      state.touched = performance.now();
    });
    hosts.set(el, state);
  }
  if (!state.canvas.isConnected) el.append(state.canvas);
  wake();
}

export function portrait(px, aims = {}) {
  render({ yaw: 0, pitch: 0, roll: 0, gazeX: 0, gazeY: 0, brow: 0, mouth: 0, sit: 0, photo: 0, spin: 0, walk: 0, step: 0, hop: 0, breathe: 0, blink: 1, left: REST, right: REST, ...aims }, px);
  return source.toDataURL('image/png');
}
