const VS = `attribute vec3 p,n;uniform mat3 M;uniform vec3 O,S,H;uniform float B,V,W;varying vec3 N,Q;varying float Y;
mat3 rx(float a){return mat3(1,0,0,0,cos(a),sin(a),0,-sin(a),cos(a));}
mat3 ry(float a){return mat3(cos(a),0,-sin(a),0,1,0,sin(a),0,cos(a));}
mat3 rz(float a){return mat3(cos(a),sin(a),0,-sin(a),cos(a),0,0,0,1);}
void main(){
 vec3 w=M*p+O;Q=M*p;Y=w.y;
 float k=B*smoothstep(-.15,.45,w.y);
 mat3 h=ry(H.x*k)*rx(H.y*k)*rz(H.z*k),view=rx(.1)*ry(V);
 vec3 c=vec3(0,.1,0);w=view*(h*(w-c)+c);
 N=view*h*(M*(n/S));
 float d=1.-w.z*.1;
 gl_Position=vec4((w.x+W)*.75,(w.y-.02)*.75,-w.z*.3*d,d);}`;

const FS = `#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec3 N,Q;varying float Y;uniform vec3 C;uniform float P,A,G,K;
float spot(vec2 q){return 1.-smoothstep(.975,1.025,length(q));}
void main(){
 vec3 n=normalize(N),c=C;
 if(P>.5){
  float x=abs(Q.x),front=smoothstep(.02,.14,Q.z);
  float lobes=spot((vec2(x-.21,Q.y-.56))/vec2(.3,.32));
  vec2 j=vec2(x/.5,(Q.y-.5)/.45);j=abs(j);
  float jaw=(1.-smoothstep(.975,1.025,pow(j.x*j.x*j.x+j.y*j.y*j.y,.3333)))*(1.-step(.56,Q.y));
  float head=max(lobes,jaw)*smoothstep(-.006,.006,Q.y-.15-1.3*x*x*x);
  float notch=.045+.07*pow(clamp((Q.y-.56)/.32,0.,1.),3.);
  head*=1.-(1.-smoothstep(notch-.008,notch+.008,x))*step(.47,Q.y);
  float belly=spot(vec2(Q.x,Q.y+.46)/vec2(.6,.6))*(1.-smoothstep(-.006,.006,Q.y-.095+3.4*x*x*x*x));
  float white=max(head,belly)*front;
  c=mix(c,vec3(1.,.955,.9)-.025*smoothstep(0.,-1.,Q.y),white);
  vec2 nose=(Q.xy-vec2(0.,.4))/vec2(.21,.13),side=(vec2(x,Q.y)-vec2(.4,.6))/vec2(.15,.22),socket=(vec2(x,Q.y)-vec2(.21,.57))/vec2(.17,.19);
  float shade=.55*exp(-dot(nose,nose)*1.4)+.6*exp(-dot(side,side)*1.5)+.3*exp(-dot(socket,socket)*1.8);
  c=mix(c,c*vec3(.74,.64,.66),min(shade,.75)*white);
  c=mix(c,vec3(1.,.6,.58),.55*spot(vec2(x-.37,Q.y-.36)/vec2(.085,.05))*front);}
 if(A<1.){gl_FragColor=vec4(0,0,0,1)*A*pow(abs(n.z),4.);return;}
 vec3 base=pow(c,vec3(2.2)),view=vec3(0,0,1);
 vec3 key=normalize(vec3(-.5,.7,.6)),fill=normalize(vec3(.8,.1,.55));
 float wrap=max((dot(n,key)+.35)/1.35,0.);
 float ao=mix(.62,1.,smoothstep(-1.12,-.5,Y));
 vec3 light=vec3(1.02,.98,.93)*wrap*.82+vec3(.3,.34,.45)*max(dot(n,fill),0.)*.55+mix(vec3(.2,.16,.13),vec3(.36,.38,.44),n.y*.5+.5);
 vec3 r=reflect(-view,n);
 vec3 env=mix(vec3(.12,.09,.06),vec3(.75,.8,.9),smoothstep(-.35,.8,r.y))+vec3(1.)*pow(max(dot(r,key),0.),12.);
 float fresnel=pow(1.-max(n.z,0.),3.);
 vec3 col=base*light*ao*(1.-K*.65);
 col+=mix(vec3(1.),base,K)*env*(G*(.04+.2*fresnel)+K*.6)*ao;
 col+=pow(max(dot(n,normalize(key+view)),0.),mix(12.,90.,G))*G*.3;
 col+=vec3(.26,.3,.42)*fresnel*max(dot(n,normalize(vec3(.6,.5,-.3)))+.4,0.)*.35;
 gl_FragColor=vec4(pow(col/(1.+col*.12)*1.08,vec3(1./2.2)),1);}`;

const NAVY = [.13, .15, .23], GOLD = [.9, .72, .3], ORANGE = [1, .56, .08], WHITE = [1, .98, .95], BLACK = [.03, .03, .06], BLUE = [.16, .42, .72];
const PROFILE = [[0, -1], [0, -1], [.5, -.95], [.77, -.72], [.83, -.38], [.76, -.02], [.65, .25], [.63, .5], [.59, .78], [.45, 1], [.24, 1.11], [0, 1.14], [0, 1.14]];
const TAU = Math.PI * 2;

const unit = (v) => { const l = Math.hypot(...v) || 1; return v.map((x) => x / l); };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

function surface(cols, rows, at) {
  const data = [], index = [];
  for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) data.push(...at(i / cols, j / rows));
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const a = j * (cols + 1) + i, b = a + cols + 1;
    index.push(a, a + 1, b, b, a + 1, b + 1);
  }
  return { data, index };
}

const shape = (cols, rows, f) => surface(cols, rows, (u, v) => {
  const e = .002, w = Math.max(e, Math.min(1 - e, v));
  const du = f(u + e, w).map((x, i) => x - f(u - e, w)[i]);
  const dv = f(u, w + e).map((x, i) => x - f(u, w - e)[i]);
  return [...f(u, v), ...unit(cross(du, dv))];
});

const round = (u, v) => {
  const a = u * TAU, b = (v - .5) * Math.PI;
  return [Math.sin(a) * Math.cos(b), Math.sin(b), Math.cos(a) * Math.cos(b)];
};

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

const star = () => {
  const data = [], index = [];
  const rim = (i) => { const a = i * TAU / 10, r = i % 2 ? .45 : 1; return [Math.sin(a) * r, Math.cos(a) * r, 0]; };
  for (let i = 0; i < 10; i++) {
    const tri = [[0, 0, .4], rim(i + 1), rim(i)];
    const n = unit(cross(...[1, 2].map((k) => tri[k].map((x, j) => x - tri[0][j]))));
    for (const p of tri) data.push(...p, ...(n[2] < 0 ? n.map((x) => -x) : n));
    index.push(i * 3, i * 3 + 1, i * 3 + 2);
  }
  return { data, index };
};

// the lathe body, pushed and pressed into a face: cheeks, muzzle, brow and eye hollows
const DENTS = [[.3, .36, .2, .042], [0, .4, .17, .05], [.22, .76, .17, .024], [.21, .57, .13, -.022]];
function skin(u, v) {
  const a = u * TAU, [r, y] = spline(v), x = Math.sin(a) * r, z = Math.cos(a) * r * .9;
  let push = 0;
  if (z > 0) for (const [cx, cy, size, depth] of DENTS) {
    for (const side of cx ? [-1, 1] : [1]) push += depth * Math.exp(-(((x - side * cx) ** 2 + (y - cy) ** 2) / (size * size)) * 1.6);
  }
  push *= Math.min(1, z * 4);
  return [x * (1 + push * .5), y, z + push];
}
function sculpted(u, v) {
  const e = .004, v0 = Math.max(.002, v - e), v1 = Math.min(.998, v + e);
  const minus = (p, q) => p.map((n, k) => n - q[k]);
  const across = minus(skin(u + e, v), skin(u - e, v)), up = minus(skin(u, v1), skin(u, v0));
  const n = cross(across, up);
  // the two poles have no width to take a normal from
  const normal = Math.hypot(...n) > 1e-9 ? unit(n) : [0, v < .5 ? -1 : 1, 0];
  return [...skin(u, v), ...normal];
}

const meshes = {
  star: star(),
  box: box(),
  peak: { data: [-1, -1, 0, 0, 0, 1, 1, -1, 0, 0, 0, 1, 0, 1, 0, 0, 0, 1], index: [0, 1, 2] },
  body: surface(72, 80, sculpted),
  ball: surface(32, 22, (u, v) => [...round(u, v), ...round(u, v)]),
  beak: shape(36, 24, (u, v) => {
    const [x, y, z] = round(u, v), tip = Math.max(0, z);
    const taper = 1 - .72 * tip ** 1.6;
    const crest = y > 0 ? Math.exp(-x * x / .11) * (1 - tip) : 0;
    return [x * taper, (y > 0 ? y * (1 - .3 * tip) * (1 + .95 * crest) : y * .55) * (1 - .45 * tip) - .26 * tip ** 3, z + .12 * tip ** 4 - .2 * crest * Math.max(0, y)];
  }),
  foot: shape(60, 20, (u, v) => {
    const [x, y, z] = round(u, v), toe = Math.max(0, z);
    return [x * (1 + .25 * toe), y * (1 - .45 * toe), z * (1 + .22 * toe * Math.cos(Math.atan2(x, z) * 7))];
  }),
  smile: shape(24, 8, (u, v) => {
    const a = (u - .5) * 2.4, r = .1 + Math.cos(v * TAU) * .022 * Math.sin(Math.PI * (.05 + .9 * u));
    return [Math.sin(a) * r, Math.cos(a) * r - .07, Math.sin(v * TAU) * .02];
  }),
};

const source = document.createElement('canvas');
const gl = source.getContext('webgl', { antialias: true, powerPreference: 'low-power' });
const loc = {};
const arms = [];

function upload(mesh, usage = gl.STATIC_DRAW) {
  mesh.vbo ||= gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, mesh.vbo);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(mesh.data), usage);
  mesh.ibo ||= gl.createBuffer();
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.ibo);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(mesh.index), usage);
  return mesh;
}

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
  for (const name of 'MOSHBCPAVWGK') loc[name] = gl.getUniformLocation(program, name);
  Object.values(meshes).forEach((mesh) => upload(mesh));
  gl.enableVertexAttribArray(0);
  gl.enableVertexAttribArray(1);
  gl.enable(gl.DEPTH_TEST);
  return true;
}

const ready = !!gl && setup();
const UP = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
const tilt = (a) => [[Math.cos(a), Math.sin(a), 0], [-Math.sin(a), Math.cos(a), 0], [0, 0, 1]];

function part(mesh, color, at, size, { axes = UP, bend = 1, paint = 0, alpha = 1, gloss = .3, metal = 0 } = {}) {
  const m = typeof mesh === 'string' ? meshes[mesh] : mesh;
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
  gl.uniform1f(loc.G, gloss);
  gl.uniform1f(loc.K, metal);
  gl.drawElements(gl.TRIANGLES, m.index.length, gl.UNSIGNED_SHORT, 0);
}

function wing(side, [angle, radius, height], lift) {
  const slot = side < 0 ? 0 : 1;
  const key = [angle, radius, height].map((v) => v.toFixed(2)).join();
  const draw = () => part(arms[slot], NAVY, [0, lift, 0], [1, 1, 1], { bend: 0, gloss: .28 });
  if (arms[slot]?.key === key) return draw();
  const from = [side * .6, .1, .03];
  const hand = [side * radius * Math.cos(angle), height, radius * Math.sin(angle)];
  const bow = Math.max(0, Math.sin(angle));
  const bend = from.map((x, i) => (x + hand[i]) / 2 + [side * (.14 + .2 * bow), 0, .16 * bow][i]);
  const reach = unit(hand.map((x, i) => x - bend[i]));
  const to = hand.map((x, i) => x + reach[i] * .17);
  const turn = Math.max(0, Math.min(1, Math.max(reach[2], reach[1] + .6)));
  const ref = [1 - turn, 0, turn * side + .001];
  const at = (u, v) => {
    const t = Math.max(0, Math.min(1, v)), a = u * TAU;
    const c = from.map((x, i) => (1 - t) * (1 - t) * x + 2 * t * (1 - t) * bend[i] + t * t * to[i]);
    const along = unit(from.map((x, i) => (1 - t) * (bend[i] - x) + t * (to[i] - bend[i])));
    const dot = ref.reduce((sum, r, i) => sum + r * along[i], 0);
    const x = unit(ref.map((r, i) => r - along[i] * dot)), z = cross(along, x);
    const swell = Math.sqrt(Math.max(0, 1 - Math.abs(2 * t - 1) ** 2.6));
    return c.map((value, i) => value + (x[i] * Math.cos(a) * .095 + z[i] * Math.sin(a) * (.21 - .06 * t)) * swell);
  };
  const mesh = shape(20, 24, at);
  arms[slot] = upload(Object.assign(arms[slot] || {}, mesh, { key }), gl.DYNAMIC_DRAW);
  draw();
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
  part('ball', BLACK, [0, -1.11, .05], [.86, .07, .55], { bend: 0, alpha: .34 });
  for (const s of [-1, 1]) part('ball', BLACK, [s * .32, -1.085, .36], [.3, .045, .34], { bend: 0, alpha: .3 });
  gl.depthMask(true);
  for (const s of [-1, 1]) part('foot', ORANGE, [s * (.32 + pose.sit * .1), -1 + pose.hop * .8 + Math.max(0, s * pose.step) * .11, .33 + pose.sit * .4], [.21, .11 + pose.sit * .03, .29], { bend: 0, gloss: .4, axes: tilt(-s * .08) });

  part('body', NAVY, [0, y(0), 0], [1, 1, 1], { paint: 1, gloss: .22 });

  for (const s of [-1, 1]) {
    const shut = s > 0 ? pose.wink : 0;
    const open = Math.max(0, pose.blink * (1 - pose.smile) * (1 - shut) * (1 - pose.lid * .55));
    if (open < .22) part('smile', BLACK, [s * .215, y(pose.smile > .5 || shut > .5 ? .565 : .5), .587], [1, pose.smile > .5 || shut > .5 ? 1 : -.7, 1], { gloss: .2 });
    else {
      const x = s * .215 + pose.gazeX * .03, at = .565 - pose.gazeY * .028 - pose.lid * .035, iris = pose.pupil;
      part('ball', WHITE, [s * .22, y(.565 - pose.lid * .035), .485], [.135, .165 * open, .085], { gloss: .6 });
      part('ball', BLUE, [x, y(at), .545], [.096 * iris, .118 * open * iris, .045], { gloss: .9 });
      part('ball', BLACK, [x, y(at), .578], [.062 * iris, .08 * open * iris, .022], { gloss: 1 });
      part('ball', WHITE, [x + .033, y(at + .045 * open), .6], [.03, .034 * open, .01], { gloss: 1 });
      part('ball', WHITE, [x - .03, y(at - .04 * open), .6], [.013, .015 * open, .006], { gloss: 1 });
    }
    part('smile', NAVY, [s * .23, y(.79 + pose.lift * .045 - pose.lid * .02), .53], [.75, .45, .7], { axes: tilt(s * pose.brow * .4) });
  }
  const gape = pose.mouth;
  if (gape > .05) {
    part('ball', [.5, .1, .12], [0, y(.385 - gape * .035), .565], [.095, .015 + gape * .055, .085]);
    part('ball', [.98, .45, .45], [0, y(.368 - gape * .06), .61], [.055, .012 + gape * .016, .05]);
  }
  part('beak', ORANGE, [0, y(.45), .565], [.165, .085, .215], { gloss: .5 });
  part('beak', [.93, .45, .05], [0, y(.4 - gape * .085), .555], [.112, .038, .15], { gloss: .35, axes: [[1, 0, 0], [0, Math.cos(gape * .3), Math.sin(gape * .3)], [0, -Math.sin(gape * .3), Math.cos(gape * .3)]] });

  if (pose.photo > .01) {
    const k = pose.photo, py = y(-.66 + .22 * k);
    const sway = Math.sin(pose.orbit / 2) * .015;
    const card = (mesh, color, dx, dy, dz, w, h, d) => part(mesh, color, [dx * k, py + sway + dy * k, .86 + dz], [w * k, h * k, d], { bend: 0, gloss: .45 });
    card('box', WHITE, 0, 0, 0, .39, .3, .03);
    card('box', [.5, .76, .95], 0, 0, .031, .34, .25, .004);
    card('peak', [.3, .48, .68], .09, -.06, .037, .22, .15, 1);
    card('peak', [.2, .38, .55], -.1, -.04, .039, .24, .19, 1);
    card('box', [.93, .73, .34], 0, -.19, .04, .34, .06, .004);
    card('ball', GOLD, .2, .13, .042, .05, .05, .008);
  }
  for (const s of [-1, 1]) wing(s, s < 0 ? pose.left : pose.right, lift - drop);

  if (pose.dizzy > .05) {
    const c = Math.cos(pose.spin), n = Math.sin(pose.spin), size = .12 * pose.dizzy;
    for (let i = 0; i < 4; i++) {
      const a = pose.orbit + i * TAU / 4, x = Math.cos(a) * .72, z = Math.sin(a) * .45;
      // stars stay facing the viewer however far the body has been turned
      part('star', GOLD, [x * c - z * n, y(1.12) + Math.sin(a) * .07, x * n + z * c], [size, size, size], { axes: [[c, 0, n], [0, 1, 0], [-n, 0, c]], bend: 0, gloss: .8, metal: .25 });
    }
  }
}

const MOODS = {
  happy: {}, welcoming: { wave: 1, lift: .5, mouth: .35, pupil: 1.06 }, excited: { cheer: .8, hop: .5, lift: .8, mouth: .7, pupil: 1.12 },
  celebrating: { cheer: 1, hop: 1, lift: 1, mouth: .9 }, curious: { roll: .15, scan: 1, lift: .6, pupil: 1.08 },
  thinking: { roll: -.11, scan: 1, lid: .35, brow: -.25 }, surprised: { cheer: .4, mouth: 1, lift: 1.3, pupil: .78 },
  sad: { roll: .08, pitch: .24, brow: 1, lid: .4, pupil: 1.1 }, confused: { roll: .22, scan: 1, brow: .7, lift: .3, mouth: .15 },
  sleeping: { pitch: .25, shut: 1, sit: 1 },
};
const REST = [.1, .86, -.42], CHEER = [.1, 1.08, .42], WAVE = [.1, 1.1, .55], HIDE = [1.28, .77, .57], HOLD = [1.19, 1.05, -.45];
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
  const onLanding = !!el.closest('#landing');
  if (onLanding) state.born ??= now;
  const hello = onLanding && now - state.born < 4200;
  const field = document.activeElement;
  const secret = field?.type === 'password' && el.closest('dialog') === field.closest('dialog');
  const peek = secret && field.value.length >= 8;
  const poke = !base.shut && since < 1200 ? 1 : 0;
  const way2 = el.dataset.walk === undefined ? null : Number(el.dataset.walk);
  const dizzy = now < state.dizzy;
  const reel = dizzy && !still.matches ? t * 7 : 0;
  const following = now - pointer.at < 2500;
  const box = following ? state.canvas.getBoundingClientRect() : null;
  const clamp = (v) => Math.max(-1, Math.min(1, v));
  const glance = Math.floor(t / 1.9), jitter = still.matches ? 0 : (Math.sin(glance * 91.7) % 1) * .35;
  const lx = following ? clamp((pointer.x - box.x - box.width / 2) / 300) : Math.sin(t * (mood.scan ? 1.1 : .45)) * (mood.scan ? .9 : .2) + jitter;
  const ly = following ? clamp((pointer.y - box.y - box.height / 2) / 300) : 0;
  const holding = !secret && !hello && !!(el.closest('#landing, .feedState') || (el.id === 'uploadPip' && ['thinking', 'excited'].includes(el.dataset.pip)));
  const cheer = poke || mood.cheer || 0;
  const stroll = (t + 9) % 14;
  const walking = !still.matches && !onLanding && !following && !secret && !holding && !poke && way2 === null && !dizzy && stroll < 4 && ['happy', 'welcoming'].includes(el.dataset.pip) && !el.closest('.feedState');
  const way = walking ? Math.cos(stroll / 4 * Math.PI * 2) : 0;
  const waving = !secret && !walking && !holding && (hello || (mood.wave && t % 7 < 2.6));
  const talking = hello && !still.matches && now - state.born > 400 && now - state.born < 2600;
  const swing = Math.sin(t * 7) * .2;

  let left = mixAim(REST, CHEER, cheer), right = left;
  if (waving) right = [WAVE[0], WAVE[1], WAVE[2] + swing * .5];
  if (holding) left = right = HOLD;
  if (secret) { left = HIDE; right = peek ? [HIDE[0], HIDE[1], .34] : HIDE; }
  return {
    yaw: secret ? 0 : dizzy ? Math.sin(reel) * .45 : state.drag?.moved ? state.drag.lead : lx * .18, pitch: secret ? 0 : ly * .1 + (mood.pitch || 0) * .7, roll: (way2 ? Math.sin(t * 11) * .11 : 0) + (mood.roll || 0) + (reel ? Math.cos(reel) * .22 : 0) + (walking ? Math.sin(t * 8) * .07 : 0),
    walk: walking ? Math.sin(stroll / 4 * Math.PI * 2) * .28 : 0,
    step: way2 ? Math.sin(t * 11) : walking ? Math.sin(t * 8) : 0,
    gazeX: lx, gazeY: ly, brow: mood.brow || 0, lid: mood.lid || 0,
    lift: (mood.lift || 0) + (t % 6.5 < .45 ? .45 : 0), pupil: (mood.pupil || 1) + (following && Math.hypot(lx, ly) < .35 ? .1 : 0),
    wink: !secret && (!poke && mood.wave && t % 7 > 3 && t % 7 < 3.35) ? 1 : 0, mouth: poke ? .9 : talking ? .25 + .35 * Math.abs(Math.sin(t * 11)) : holding ? .2 : mood.mouth || ((following && Math.hypot(lx, ly) < .2) ? 1 : 0),
    sit: mood.sit || el.closest('.feedState') ? 1 : 0, smile: el.dataset.pip === 'celebrating' ? 1 : 0, photo: holding ? 1 : 0,
    hopping: still.matches ? 0 : poke || mood.hop || (way2 ? .45 : 0),
    shut: mood.shut || (secret && !peek) ? 1 : 0, left, right,
    dizzy: dizzy ? 1 : 0,
    spin: way2 && !state.drag ? way2 * .9 : state.drag || now - state.touched < 5000 ? state.spin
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
    else { state.pose[key] ??= value; ease(state, key, value, dt, key === 'photo' ? 7 : 11); }
  }
  const t = now / 1000, phase = t % 4.3;
  const blink = still.matches || phase > .24 ? 1 : 1 - Math.sin(Math.PI * phase / .24);
  const p = state.pose;
  const px = Math.min(448, Math.round(el.offsetWidth * Math.min(1.75, devicePixelRatio)));
  render({
    ...p,
    left: [p.left0, p.left1, p.left2], right: [p.right0, p.right1, p.right2],
    blink: blink * (1 - p.shut),
    orbit: still.matches ? .6 : t * 4,
    hop: p.hopping * .05 * (.5 - .5 * Math.cos(t * 9)),
    breathe: still.matches ? 0 : Math.sin(t * 2.2) * .012,
  }, px);
  if (state.canvas.width !== px) state.canvas.width = state.canvas.height = px;
  state.ctx.clearRect(0, 0, px, px);
  state.ctx.drawImage(source, 0, 0, px, px);
}

function frame(now) {
  frameId = 0;
  if (document.hidden) return;
  let visible = false;
  for (const [el, state] of hosts) {
    if (!el.isConnected) { hosts.delete(el); continue; }
    if (!el.offsetWidth || el.checkVisibility?.({ visibilityProperty: true, checkVisibilityCSS: true }) === false) continue;
    visible = true;
    // let scrolling have the whole frame budget
    const walker = Number(el.dataset.walk);
    if (!walker && now - scrolledAt < 140 && el.classList.contains('is3d')) continue;
    const busy = walker || state.drag || now - state.poked < 1500;
    if (!busy && el.classList.contains('is3d') && now - state.last < 30) continue;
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
    state = { canvas, ctx: canvas.getContext('2d'), pose: {}, speed: {}, last: performance.now(), poked: -1e4, spin: 0, touched: 0, dizzy: 0, drag: null };
    canvas.style.touchAction = 'pan-y';
    canvas.addEventListener('pointerdown', (e) => {
      state.drag = { x: e.clientX, spin: state.spin, moved: false, last: e.clientX, turned: 0, lead: 0 };
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
      const drag = state.drag;
      if (!drag) return;
      const dx = e.clientX - drag.x;
      if (Math.abs(dx) > 6) drag.moved = true;
      // the roaming Pip is carried around by roam.js instead of being spun
      if (!drag.moved || el.classList.contains('roamPip')) return;
      const step = (e.clientX - drag.last) * .016;
      drag.last = e.clientX;
      drag.turned += Math.abs(step);
      drag.lead = Math.max(-.6, Math.min(.6, step * 4));
      state.spin = drag.spin + dx * .016;
      if (drag.turned > 2.5) state.dizzy = performance.now() + 2200;
    });
    for (const type of ['pointerup', 'pointercancel']) canvas.addEventListener(type, () => {
      if (type === 'pointerup' && state.drag && !state.drag.moved) jump(el);
      state.drag = null;
      state.touched = performance.now();
    });
    hosts.set(el, state);
  }
  if (!state.canvas.isConnected) el.append(state.canvas);
  wake();
}

// a hard landing: he squashes, sees stars and reels for a moment
export function hurt(el) {
  const state = hosts.get(el);
  if (!state) return;
  state.dizzy = performance.now() + 2400;
  if (!still.matches) {
    state.canvas.style.transformOrigin = '50% 95%';
    state.canvas.animate(['1 1', '1.35 .6', '.88 1.15', '1.08 .94', '1 1'].map((scale) => ({ scale })), { duration: 650, easing: 'ease-out' });
  }
  wake();
}

// a real leap: the whole penguin leaves the ground, lands and bounces
export function jump(el) {
  const state = hosts.get(el);
  if (!state) return;
  state.poked = performance.now();
  if (!still.matches) state.canvas.animate([0, -24, 0, -9, 0].map((v) => ({ translate: `0 ${v}%` })), { duration: 850, easing: 'ease-in-out' });
  wake();
}

let scrolledAt = -1e4;
addEventListener('scroll', () => { scrolledAt = performance.now(); }, { passive: true, capture: true });

export function portrait(px, aims = {}) {
  source.width = source.height = px;
  render({ yaw: 0, pitch: 0, roll: 0, gazeX: 0, gazeY: 0, brow: 0, mouth: 0, smile: 0, lid: 0, lift: 0, pupil: 1, wink: 0, sit: 0, photo: 0, spin: 0, walk: 0, step: 0, hop: 0, breathe: 0, orbit: 0, dizzy: 0, blink: 1, left: REST, right: REST, ...aims }, px);
  return source.toDataURL('image/png');
}
