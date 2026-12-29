const FS = `precision mediump float;
uniform vec2 R,L;uniform float T,B,C,F,Q,S,P,K;
float el(vec3 p,vec3 r){float k=length(p/r);return (k-1.)*min(min(r.x,r.y),r.z);}
float sm(float a,float b,float k){float h=clamp(.5+.5*(b-a)/k,0.,1.);return mix(b,a,h)-k*h*(1.-h);}
mat2 rot(float a){return mat2(cos(a),-sin(a),sin(a),cos(a));}
vec2 U(vec2 a,float d,float m){return d<a.x?vec2(d,m):a;}
vec2 map(vec3 p){
 vec3 f=p;f.x=abs(f.x)-.3;
 vec2 d=vec2(el(f-vec3(0,-1.03,.22),vec3(.25,.11,.34)),3.);
 p.y-=sin(T*2.)*.012;p.xy*=rot(Q*(p.y+1.)*.5);p.xz*=rot(L.x*.35);
 vec3 h=p-vec3(0,.45,0);h.yz*=rot(L.y*.2);
 float body=sm(el(p-vec3(0,-.35,0),vec3(.76,.74,.68)),el(h,vec3(.62,.6,.58)),.3);
 d=U(d,body,1.);
 float s=sign(p.x);vec3 w=p;w.x=abs(w.x);w-=vec3(.64,-.02,0);
 float up=F*(s>0.?1.:mix(1.,.8,K))+.3;
 w.xy*=rot(-up);w-=vec3(.06,-.34,0);
 vec3 wc=mix(w,p-vec3(s*.24,.5-K*s*.04-K*.04,.6),C);
 d=U(d,el(wc,mix(vec3(.14,.45,.25),vec3(.27,.17,.11),C)),1.);
 vec3 e=h;e.x=abs(e.x)-.22;e-=vec3(0,.08,.5);
 d=U(d,el(e,vec3(.14,.17*B+.012,.1)),4.);
 d=U(d,el(e-vec3(L.x*.035-.015,-L.y*.04,.075),vec3(.085,.11*B+.008,.055)),5.);
 d=U(d,length(e-vec3(.015,.045*B,.135))-.028*B,6.);
 d=U(d,sm(el(h-vec3(0,-.11,.6),vec3(.17,.07,.19)),el(h-vec3(0,-.18-S*.04,.55),vec3(.11,.05,.13)),.03),3.);
 vec2 q=vec2(length(p.xz*vec2(1,1.14))-.66,p.y-.02+p.z*.08);
 d=U(d,length(q)-.095,2.);
 d=U(d,el(p-vec3(.28,-.24,.66),vec3(.12,.28,.07)),2.);
 if(P>0.){vec3 c=p-vec3(0,-.45+sin(T*4.)*.05,.86);c.xy*=rot(sin(T*2.)*.12);
  vec3 b=abs(c)-vec3(.3,.24,.015);
  d=U(d,length(max(b,0.))-.02,max(abs(c.x)-.25,abs(c.y-.02)-.17)<0.?7.:4.);}
 return d;}
void main(){
 vec2 uv=(gl_FragCoord.xy*2.-R)/R.y;
 vec3 ro=vec3(0,.25,5.),rd=normalize(vec3(uv*1.32,-4.6)+vec3(0,-.2,0));
 float t=3.,m=0.,near=1.;vec3 p;
 for(int i=0;i<48;i++){p=ro+rd*t;vec2 h=map(p);near=min(near,h.x);if(h.x<.003){m=h.y;break;}t+=h.x*.85;if(t>7.)break;}
 if(m==0.){float g=length(vec2(uv.x*1.5,(uv.y+.83)*6.));gl_FragColor=vec4(0,0,0,.28*smoothstep(1.2,.2,g));return;}
 vec2 k=vec2(.004,-.004);
 vec3 n=normalize(k.xyy*map(p+k.xyy).x+k.yyx*map(p+k.yyx).x+k.yxy*map(p+k.yxy).x+k.xxx*map(p+k.xxx).x);
 vec3 c=vec3(.07,.08,.13);
 if(m==1.){vec3 q=p;q.y-=sin(T*2.)*.012;q.xz*=rot(L.x*.35);
  float belly=length((q.xy-vec2(0,-.45))/vec2(.55,.6));
  float face=length((vec2(abs(q.x)-.2,q.y-.45))/vec2(.3,.34));
  if(q.z>0.)c=mix(c,vec3(.98,.95,.88),max(smoothstep(1.03,.97,belly),smoothstep(1.03,.97,face)));}
 if(m==2.)c=vec3(.87,.706,.322);
 if(m==3.)c=vec3(1,.53,.1);
 if(m==4.)c=vec3(.97);
 if(m==5.)c=vec3(.03);
 if(m==6.)c=vec3(1);
 if(m==7.)c=mix(vec3(.45,.7,.85),vec3(.87,.706,.322),step(p.y,-.5));
 vec3 lg=normalize(vec3(-.5,.8,.6));
 float dif=max(dot(n,lg),0.),ao=clamp(map(p+n*.15).x/.15,0.,1.);
 float spec=pow(max(dot(reflect(rd,n),lg),0.),24.),rim=pow(1.-max(dot(n,-rd),0.),3.);
 vec3 col=c*(.5+.6*dif)*(.65+.35*ao)+spec*.25+rim*vec3(.35,.3,.18);
 gl_FragColor=vec4(m==6.?vec3(1):col,1);}`;

const MOODS = {
  happy: {}, welcoming: { wave: 1 }, excited: { flap: 1.3, hop: 1 }, celebrating: { flap: 1.9, hop: 1 },
  curious: { tilt: .2, scan: 1 }, thinking: { tilt: -.14, scan: 1 }, surprised: { flap: .9, open: 1 },
  sad: { tilt: .12, down: 1 }, confused: { tilt: .26, scan: 1 }, sleeping: { tilt: .15, shut: 1 },
};

const SIZE = 300;
const still = matchMedia('(prefers-reduced-motion: reduce)');
const hosts = new Map();
const pointer = { x: 0, y: 0, at: 0 };
let gl, source, U = {}, timer = 0;

function init() {
  source = document.createElement('canvas');
  source.width = source.height = SIZE;
  gl = source.getContext('webgl', { premultipliedAlpha: false, preserveDrawingBuffer: true, powerPreference: 'low-power' });
  if (!gl) return false;
  const program = gl.createProgram();
  for (const [type, code] of [[gl.VERTEX_SHADER, 'attribute vec2 a;void main(){gl_Position=vec4(a,0,1);}'], [gl.FRAGMENT_SHADER, FS]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, code);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return false;
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  for (const name of 'RLTBCFQSPK') U[name] = gl.getUniformLocation(program, name);
  gl.uniform2f(U.R, SIZE, SIZE);

  addEventListener('pointermove', (e) => Object.assign(pointer, { x: e.clientX, y: e.clientY, at: performance.now() }), { passive: true });
  addEventListener('visibilitychange', wake);
  addEventListener('focusin', wake);
  addEventListener('click', wake);
  return true;
}

function draw(el, state, now) {
  const mood = MOODS[el.dataset.pip] || MOODS.happy;
  const t = still.matches ? 1 : now / 1000;
  const box = state.canvas.getBoundingClientRect();
  const field = document.activeElement;
  const secret = field?.type === 'password' && el.closest('dialog') === field.closest('dialog');
  const following = now - pointer.at < 2500;
  const clamp = (v) => Math.max(-1, Math.min(1, v));
  const poked = now - state.poked < 900;
  const goal = {
    x: following ? clamp((pointer.x - box.x - box.width / 2) / 300) : mood.scan ? Math.sin(t * 1.3) : Math.sin(t * .4) * .25,
    y: following ? clamp((pointer.y - box.y - box.height / 2) / 300) : mood.down ? .8 : 0,
    cover: secret ? 1 : 0,
    peek: secret && field.value.length >= 8 ? 1 : 0,
    flap: poked ? 1.8 : mood.flap ? mood.flap + Math.sin(t * 9) * .25 : 0,
    tilt: mood.tilt || 0,
  };
  for (const key in goal) state[key] += (goal[key] - state[key]) * (still.matches ? 1 : .22);
  const wave = mood.wave && !secret ? Math.max(0, Math.sin(t * .8)) * (1.6 + Math.sin(t * 10) * .25) : 0;
  const blink = mood.shut ? 0 : t % 4 > 3.85 ? .1 : 1;

  gl.uniform1f(U.T, t);
  gl.uniform2f(U.L, state.x, state.y);
  gl.uniform1f(U.B, blink);
  gl.uniform1f(U.C, state.cover);
  gl.uniform1f(U.K, wave ? 1 - state.cover : state.peek);
  gl.uniform1f(U.F, state.flap + wave);
  gl.uniform1f(U.Q, state.tilt);
  gl.uniform1f(U.S, mood.open || poked ? 1 : 0);
  gl.uniform1f(U.P, el.id === 'uploadPip' && ['thinking', 'excited'].includes(el.dataset.pip) ? 1 : 0);
  gl.drawArrays(gl.TRIANGLES, 0, 3);

  const ctx = state.ctx;
  ctx.clearRect(0, 0, SIZE, SIZE);
  const hop = !still.matches && (mood.hop || poked) ? Math.abs(Math.sin(t * 7)) * 12 : 0;
  ctx.drawImage(source, 0, -hop);
}

function frame() {
  timer = 0;
  if (document.hidden) return;
  const now = performance.now();
  let visible = false;
  for (const [el, state] of hosts) {
    if (!el.isConnected) { hosts.delete(el); continue; }
    if (!el.offsetWidth || !el.checkVisibility?.()) continue;
    visible = true;
    draw(el, state, now);
    el.classList.add('is3d');
  }
  if (!hosts.size) return;
  timer = setTimeout(frame, !visible ? 500 : still.matches ? 400 : 33);
}

function wake() {
  clearTimeout(timer);
  timer = setTimeout(frame, 0);
}

export function attach(el) {
  if (gl === undefined && !init()) gl = null;
  if (!gl) return;
  let state = hosts.get(el);
  if (!state) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = SIZE;
    canvas.className = 'pip3d';
    canvas.setAttribute('aria-hidden', 'true');
    state = { canvas, ctx: canvas.getContext('2d'), x: 0, y: 0, cover: 0, peek: 0, flap: 0, tilt: 0, poked: -1e4 };
    canvas.addEventListener('click', () => { state.poked = performance.now(); });
    hosts.set(el, state);
  }
  if (!state.canvas.isConnected) el.append(state.canvas);
  wake();
}
