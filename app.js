// Cone Lamp — 3D turntable gallery + depth-parallax room placement.
// Plain JS / WebGL1, no dependencies.

const SPRITE = { src: 'assets/lamp-sprite.webp', frames: 72, w: 540, h: 460, cols: 12 };
const ROOM = { w: 2000, h: 1123 };
// Where the lamp sits in the room photo (image pixels): sprite frame 0 scaled to the photographed lamp.
const LAMP_SCALE = 1.215;
const LAMP_IN_ROOM = { x: 677 - 269.5 * LAMP_SCALE, y: 213 - 7 * LAMP_SCALE, w: SPRITE.w * LAMP_SCALE, h: SPRITE.h * LAMP_SCALE };
const LAMP_DEPTH = 0.27;      // depth-map value at the lamp (from Depth Anything V2)
const FOCUS = 0.28;           // depth plane that stays still while parallaxing (the nightstand)
const PARALLAX = 0.03;        // max uv shift per unit of depth
const ZOOM_REST = 1.06, ZOOM_INTRO = 1.16;

// Six finishes of the same lamp. `fill` tints the turntable frames (canvas "color" blend),
// `shader` re-tints the lamp in the room photo (tint rgb, amount, luminance scale).
const FINISHES = [
  { name: 'Graphite',      swatch: '#4a4a4c', fill: null,      a: 0,   bright: 1.0,  shader: [[.46,.46,.47], 1.0, .42] },
  { name: 'Satin Steel',   swatch: '#a9b3bd', fill: '#8fa3b8', a: .35, bright: 1.55, shader: [[.62,.67,.72], .55, .95] },
  { name: 'Antique Brass', swatch: '#b8892f', fill: '#b8892f', a: .85, bright: 1.35, shader: [[.84,.60,.24], .9, .85] },
  { name: 'Copper',        swatch: '#b5643a', fill: '#b5643a', a: .85, bright: 1.3,  shader: [[.82,.44,.26], .9, .8] },
  { name: 'Champagne',     swatch: '#d8c39b', fill: '#d8c39b', a: .7,  bright: 1.65, shader: [[.85,.77,.60], .55, 1.0] },
  { name: 'Patina',        swatch: '#5f8a76', fill: '#5f8a76', a: .8,  bright: 1.25, shader: [[.38,.56,.48], .8,  .7 ] },
];

const $ = (s) => document.querySelector(s);
const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const easeInOut = (t) => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
const easeOut = (t) => 1 - Math.pow(1 - t, 3);
const mod = (n, m) => ((n % m) + m) % m;

function loadImage(src) {
  return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
}

const [sprite, roomEmpty, roomLit, depthEmpty, depthLit, lampMask] = await Promise.all([
  SPRITE.src, 'assets/room-empty.webp', 'assets/room-lit.webp',
  'assets/depth-empty.png', 'assets/depth-lit.png', 'assets/lamp-mask.png',
].map(loadImage));

// ---------- Lamp frame rendering (with finish tint) ----------
const scratch = document.createElement('canvas');
scratch.width = SPRITE.w; scratch.height = SPRITE.h;
const sctx = scratch.getContext('2d');

function drawLamp(ctx, frame, finish) {
  const f = mod(Math.round(frame), SPRITE.frames);
  const sx = (f % SPRITE.cols) * SPRITE.w, sy = Math.floor(f / SPRITE.cols) * SPRITE.h;
  const { w, h } = SPRITE;
  sctx.globalCompositeOperation = 'source-over';
  sctx.clearRect(0, 0, w, h);
  sctx.filter = finish.bright !== 1 ? `brightness(${finish.bright})` : 'none';
  sctx.drawImage(sprite, sx, sy, w, h, 0, 0, w, h);
  sctx.filter = 'none';
  if (finish.fill) {
    sctx.globalCompositeOperation = 'color';
    sctx.globalAlpha = finish.a;
    sctx.fillStyle = finish.fill;
    sctx.fillRect(0, 0, w, h);
    sctx.globalAlpha = 1;
    sctx.globalCompositeOperation = 'destination-in';
    sctx.drawImage(sprite, sx, sy, w, h, 0, 0, w, h);
  }
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(scratch, 0, 0);
}

// ---------- Gallery ----------
const gallery = $('#gallery');
const cards = FINISHES.map((finish, i) => {
  const el = document.createElement('section');
  el.className = 'card';
  el.innerHTML = `<canvas width="${SPRITE.w}" height="${SPRITE.h}"></canvas>
    <div class="meta"><div class="name">Cone ${String(i + 1).padStart(2, '0')}</div>
    <div class="finish"><span class="swatch" style="background:${finish.swatch}"></span>${finish.name}</div></div>
    <div class="cta">Place in room</div>`;
  gallery.appendChild(el);
  const canvas = el.querySelector('canvas');
  const card = { el, canvas, ctx: canvas.getContext('2d'), finish, angle: i * 9, target: i * 9, tilt: 0, tiltT: 0, drawn: -1 };
  el.addEventListener('click', () => placeInRoom(card));
  return card;
});

const pointer = { x: innerWidth / 2, y: innerHeight / 2, nx: 0, ny: 0, moved: false };
addEventListener('pointermove', (e) => {
  pointer.x = e.clientX; pointer.y = e.clientY; pointer.moved = true;
  pointer.nx = (e.clientX / innerWidth) * 2 - 1;
  pointer.ny = (e.clientY / innerHeight) * 2 - 1;
});

let state = 'gallery'; // gallery | flying | room
let lastT = performance.now();

function updateGallery(dt, t) {
  for (const [i, c] of cards.entries()) {
    const r = c.canvas.getBoundingClientRect();
    if (pointer.moved) {
      // Cursor x sweeps the turntable: one full turn across the screen, and a card turns
      // a little further toward the cursor's side when hovered.
      const local = clamp((pointer.x - (r.left + r.width / 2)) / r.width, -1, 1);
      c.target = (pointer.x / innerWidth) * 360 + local * 50 + i * 9;
      c.tiltT = clamp((pointer.y - (r.top + r.height / 2)) / innerHeight, -.5, .5) * -14;
    } else {
      c.target = t * 0.012 + i * 9; // idle slow spin until the cursor moves
    }
    c.angle = lerp(c.angle, c.target, 1 - Math.exp(-dt * 7));
    c.tilt = lerp(c.tilt, c.tiltT, 1 - Math.exp(-dt * 5));
    const frame = mod(Math.round(c.angle / 360 * SPRITE.frames), SPRITE.frames);
    if (frame !== c.drawn) { drawLamp(c.ctx, frame, c.finish); c.drawn = frame; }
    c.canvas.style.transform = `perspective(900px) rotateX(${c.tilt.toFixed(2)}deg)`;
  }
}

// ---------- Room (WebGL depth parallax) ----------
const roomCanvas = $('#room');
const gl = roomCanvas.getContext('webgl', { antialias: false, premultipliedAlpha: false });

const VS = `attribute vec2 p; void main(){ gl_Position = vec4(p, 0., 1.); }`;
const FS = `
precision highp float;
uniform vec2 uRes; uniform vec4 uRect; uniform vec2 uOff; uniform float uMix, uFocus;
uniform sampler2D tEmpty, tLit, dEmpty, dLit, tMask;
uniform vec3 uTint; uniform float uTintAmt, uLumScale;

float lum(vec3 c){ return dot(c, vec3(.3,.59,.11)); }
vec3 setLum(vec3 c, float l){
  c += l - lum(c);
  float L = lum(c), n = min(min(c.r,c.g),c.b), x = max(max(c.r,c.g),c.b);
  if (n < 0.) c = L + (c - L) * L / (L - n);
  if (x > 1.) c = L + (c - L) * (1. - L) / (x - L);
  return c;
}
// Iterative depth-aware lookup: find the source uv whose displaced position lands on this pixel.
vec2 parallaxUV(sampler2D depth, vec2 uv){
  vec2 q = uv;
  for (int i = 0; i < 4; i++) q = uv - uOff * (texture2D(depth, q).r - uFocus);
  return q;
}
void main(){
  vec2 px = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec2 uv = (px - uRect.xy) / uRect.zw;
  vec3 ce = texture2D(tEmpty, parallaxUV(dEmpty, uv)).rgb;
  vec2 ql = parallaxUV(dLit, uv);
  vec3 cl = texture2D(tLit, ql).rgb;
  float m = texture2D(tMask, ql).r * uTintAmt;
  float l = lum(cl);
  cl = mix(cl, setLum(uTint, pow(l, 1.35) * uLumScale * 1.15), m);
  vec3 c = mix(ce, cl, uMix);
  // gentle vignette
  vec2 v = gl_FragCoord.xy / uRes - .5;
  c *= 1. - dot(v, v) * .45;
  gl_FragColor = vec4(c, 1.);
}`;

function shader(type, src) {
  const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
  return s;
}
const prog = gl.createProgram();
gl.attachShader(prog, shader(gl.VERTEX_SHADER, VS));
gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FS));
gl.linkProgram(prog);
gl.useProgram(prog);
gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
const loc = gl.getAttribLocation(prog, 'p');
gl.enableVertexAttribArray(loc);
gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
const U = {};
for (const n of ['uRes', 'uRect', 'uOff', 'uMix', 'uFocus', 'uTint', 'uTintAmt', 'uLumScale',
  'tEmpty', 'tLit', 'dEmpty', 'dLit', 'tMask']) U[n] = gl.getUniformLocation(prog, n);

[[roomEmpty, 'tEmpty'], [roomLit, 'tLit'], [depthEmpty, 'dEmpty'], [depthLit, 'dLit'], [lampMask, 'tMask']]
  .forEach(([img, name], unit) => {
    const tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, img);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.uniform1i(U[name], unit);
  });
gl.uniform1f(U.uFocus, FOCUS);

const room = { zoom: ZOOM_INTRO, mix: 0, off: [0, 0], offT: [0, 0], finish: FINISHES[0] };

// Cover-fit rect of the room photo in CSS px, zoomed about the screen centre.
function roomRect() {
  const W = innerWidth, H = innerHeight;
  const s = Math.max(W / ROOM.w, H / ROOM.h) * room.zoom;
  const w = ROOM.w * s, h = ROOM.h * s;
  return { x: (W - w) / 2, y: (H - h) / 2, w, h, s };
}
// Where the lamp should be on screen (CSS px), including the parallax shift at its depth.
function lampScreenRect() {
  const r = roomRect();
  const k = LAMP_DEPTH - FOCUS;
  return {
    x: r.x + LAMP_IN_ROOM.x * r.s + room.off[0] * k * r.w,
    y: r.y + LAMP_IN_ROOM.y * r.s + room.off[1] * k * r.h,
    w: LAMP_IN_ROOM.w * r.s, h: LAMP_IN_ROOM.h * r.s,
  };
}

function resizeRoom() {
  const dpr = Math.min(devicePixelRatio || 1, 2);
  roomCanvas.width = Math.round(innerWidth * dpr);
  roomCanvas.height = Math.round(innerHeight * dpr);
}
addEventListener('resize', resizeRoom);
resizeRoom();

function renderRoom(dt, t) {
  // Parallax follows the cursor; with no recent cursor input it sways gently on its own.
  const idle = !pointer.moved;
  room.offT[0] = (idle ? Math.sin(t * .0004) * .5 : pointer.nx) * -PARALLAX;
  room.offT[1] = (idle ? Math.sin(t * .00031) * .3 : pointer.ny) * -PARALLAX * .6;
  const k = 1 - Math.exp(-dt * 4);
  room.off[0] = lerp(room.off[0], room.offT[0], k);
  room.off[1] = lerp(room.off[1], room.offT[1], k);

  const dpr = roomCanvas.width / innerWidth;
  const r = roomRect();
  gl.viewport(0, 0, roomCanvas.width, roomCanvas.height);
  gl.uniform2f(U.uRes, roomCanvas.width, roomCanvas.height);
  gl.uniform4f(U.uRect, r.x * dpr, r.y * dpr, r.w * dpr, r.h * dpr);
  gl.uniform2f(U.uOff, room.off[0], room.off[1]);
  gl.uniform1f(U.uMix, room.mix);
  const [tint, amt, ls] = room.finish.shader;
  gl.uniform3f(U.uTint, ...tint);
  gl.uniform1f(U.uTintAmt, amt);
  gl.uniform1f(U.uLumScale, ls);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
}

// ---------- Flight ----------
const flyer = $('#flyer');
const fctx = flyer.getContext('2d');
let flight = null;
const tweens = [];
function tween(dur, fn, delay = 0) {
  return new Promise((res) => tweens.push({ start: performance.now() + delay, dur, fn, res }));
}

function placeInRoom(card) {
  if (state !== 'gallery') return;
  state = 'flying';
  room.finish = card.finish;
  room.mix = 0;
  room.zoom = ZOOM_INTRO;
  $('#roomFinish').textContent = card.finish.name;

  const from = card.canvas.getBoundingClientRect();
  const startFrame = card.angle / 360 * SPRITE.frames;
  // Spin forward and finish on frame 0 (the angle the lamp is photographed at) after at least one turn.
  const endFrame = (Math.floor(startFrame / SPRITE.frames) + 2) * SPRITE.frames;
  flight = { from, startFrame, endFrame, finish: card.finish, t: 0, start: performance.now(), dur: 1500 };

  drawLamp(fctx, startFrame, card.finish);
  flyer.style.opacity = 1;
  flyer.style.display = 'block';
  card.el.classList.add('chosen');
  document.body.classList.add('in-room');

  tween(1900, (t) => { room.zoom = lerp(ZOOM_INTRO, ZOOM_REST, easeOut(t)); });
}

function updateFlight(now) {
  if (!flight) return;
  const p = clamp((now - flight.start) / flight.dur, 0, 1);
  const e = easeInOut(p);
  const to = lampScreenRect();
  const f = flight.from;
  const sw = lerp(f.width, to.w, e);
  const sh = sw * SPRITE.h / SPRITE.w;
  // Bottom-centre of the lamp travels along an arc, so it "drops" onto the nightstand.
  const bx = lerp(f.left + f.width / 2, to.x + to.w / 2, e);
  const by = lerp(f.top + f.height, to.y + to.h, e) - Math.sin(Math.PI * e) * innerHeight * .14;
  const squash = p > .9 ? 1 - Math.sin((p - .9) / .1 * Math.PI) * .025 : 1;
  flyer.style.transform =
    `translate(${bx - sw / 2}px, ${by - sh * squash}px) scale(${sw / SPRITE.w}, ${sw / SPRITE.w * squash})`;
  const frame = lerp(flight.startFrame, flight.endFrame, easeOut(p));
  drawLamp(fctx, frame, flight.finish);

  if (p >= 1 && state === 'flying') {
    state = 'room';
    // Landed: the lamp "switches on" — crossfade to the lit photo while the flyer dissolves into it.
    tween(1100, (t) => { room.mix = easeInOut(t); }, 60);
    tween(700, (t) => { flyer.style.opacity = 1 - t; }, 250).then(() => {
      if (state === 'room') { flyer.style.display = 'none'; flight = null; }
    });
    document.body.classList.add('landed');
  }
}

$('#back').addEventListener('click', () => {
  if (state !== 'room') return;
  state = 'leaving';
  document.body.classList.remove('landed', 'in-room');
  flyer.style.display = 'none';
  flight = null;
  setTimeout(() => {
    cards.forEach((c) => c.el.classList.remove('chosen'));
    room.mix = 0;
    state = 'gallery';
  }, 800);
});
addEventListener('keydown', (e) => { if (e.key === 'Escape') $('#back').click(); });

// ---------- Main loop ----------
function loop(now) {
  const dt = Math.min(.05, (now - lastT) / 1000);
  lastT = now;
  for (let i = tweens.length - 1; i >= 0; i--) {
    const tw = tweens[i];
    if (now < tw.start) continue;
    const p = clamp((now - tw.start) / tw.dur, 0, 1);
    tw.fn(p);
    if (p >= 1) { tweens.splice(i, 1); tw.res(); }
  }
  if (state === 'gallery' || state === 'leaving') updateGallery(dt, now);
  if (state !== 'gallery') { renderRoom(dt, now); updateFlight(now); }
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);
$('#loading').classList.add('done');
