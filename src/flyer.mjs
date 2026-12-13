// Agent Deck flyer art: an original winged armored pilot, painted procedurally (no imports, no assets).
// createFlyer(doc, character) -> { draw(ctx, pose, time, alpha = 1), dispose() }
// draw() paints into a canvas already transformed so the sprite occupies local units -50..50 on both
// axes, centered on (0,0), facing right. The wrist emitter sits at (44,-4) (idle/thinking bob moves it
// by at most ~1 unit). Poses: idle, typing, send, thinking, stream, complete, error. time is in ms.
// Body frames are pre-rendered lazily into small offscreen canvases (bounded LRU, sized to the target
// scale); exhaust, emitter and visor glows are cheap live overlays drawn from cached glow sprites.

const TAU = Math.PI * 2
const EMITTER_X = 44
const EMITTER_Y = -4
const MARGIN = 56 // frame canvases cover local -56..56 so raised wings never clip
const FRAME_BUDGET_BYTES = 8 * 1024 * 1024
const RIM = 'rgba(206,238,246,0.85)' // thin light rim baked into cached frames: separates the graphite figure from dark themes

const POSE_SPEC = {
  idle: { frames: 10, period: 1800, bob: 1.0, bobPeriod: 2400, thrust: 0.42, pack: 0.3, glow: 0.35 },
  typing: { frames: 8, period: 900, bob: 0.5, bobPeriod: 1300, thrust: 0.55, pack: 0.4, glow: 0.55 },
  send: { frames: 8, period: 520, bob: 0, bobPeriod: 1000, thrust: 1, pack: 1, glow: 1 },
  thinking: { frames: 10, period: 2200, bob: 0.9, bobPeriod: 2800, thrust: 0.34, pack: 0.24, glow: 0.3 },
  stream: { frames: 8, period: 640, bob: 0.3, bobPeriod: 1100, thrust: 0.78, pack: 0.66, glow: 0.75 },
  complete: { frames: 10, period: 1100, bob: 0.7, bobPeriod: 1400, thrust: 0.7, pack: 0.6, glow: 0.6 },
  error: { frames: 8, period: 700, bob: 0, bobPeriod: 1000, thrust: 0.26, pack: 0.12, glow: 0.2 },
}

const LIGHT = (() => { const l = Math.hypot(-0.42, -0.91); return [-0.42 / l, -0.91 / l] })()

function hexRgb(h) { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255] }
function mixHex(a, b, t) {
  const x = hexRgb(a), y = hexRgb(b)
  const c = x.map((v, i) => Math.round(v + (y[i] - v) * t))
  return '#' + c.map(v => v.toString(16).padStart(2, '0')).join('')
}
function rgba(h, a) { const [r, g, b] = hexRgb(h); return `rgba(${r},${g},${b},${a})` }

function armorSet(hi, lt, base, dk, deep, rim) {
  return { hi, lt, base, dk, deep, rim, line: '#05070a', spec: 'rgba(255,255,255,0.55)' }
}
function dimSet(p, t) {
  const d = '#06080b'
  return { hi: mixHex(p.hi, d, t), lt: mixHex(p.lt, d, t), base: mixHex(p.base, d, t), dk: mixHex(p.dk, d, t), deep: mixHex(p.deep, d, t), rim: mixHex(p.rim, d, t * 1.2 > 1 ? 1 : t * 1.2), line: p.line, spec: 'rgba(255,255,255,0.22)' }
}

const LOOKS = {
  // Kestrel: graphite, turquoise livery and seams, amber visor band, finned dome helm, segmented blade wings.
  kestrel: {
    armor: armorSet('#d6dfe7', '#97a4b1', '#4d5866', '#2a323c', '#151b22', '#29d3c3'),
    trim: '#1fc9b9', trimHi: '#a2fbf1', livery: '#19b3a5',
    visor: '#ffb547', visorHi: '#fff1c8', visorGlow: 'amber',
    light: '#ffb547', lightGlow: 'amber',
    helmet: 'dome', wings: 'blades', wingLen: 24,
  },
  // Aurora: pale gunmetal with amber livery, turquoise wraparound visor, twin-crest helm, membrane wings.
  aurora: {
    armor: armorSet('#e3e9ee', '#a1adb8', '#58636e', '#2c343d', '#151a20', '#ffbf5e'),
    trim: '#ffb547', trimHi: '#fff0c4', livery: '#f0a03a',
    visor: '#4ff0e2', visorHi: '#e4fffc', visorGlow: 'teal',
    light: '#3fe6d6', lightGlow: 'teal',
    helmet: 'crest', wings: 'membrane', wingLen: 25,
  },
}
for (const look of Object.values(LOOKS)) { look.far = dimSet(look.armor, 0.42); look.mid = dimSet(look.armor, 0.18) }

function rot(x, y, a) { const c = Math.cos(a), s = Math.sin(a); return [x * c - y * s, x * s + y * c] }
function lightIn(r) { return rot(LIGHT[0], LIGHT[1], -r) }
function lerp(a, b, t) { return a + (b - a) * t }
function frac(v) { return v - Math.floor(v) }

// Pose skeleton parameters at loop phase p (radians). Angles: a = body axis (hips -> chest), spread = wing
// lift from trailing (0) through perpendicular (pi/2), leg drop toward the belly, knee fold toward the back.
function poseParams(pose, p) {
  const s = Math.sin, c = Math.cos
  // Mostly upright (a near -1.2 = chest well above hips) so the figure reads as a standing pilot:
  // helmet on top, the near arm reaching forward to the emitter, legs hanging with knees forward.
  switch (pose) {
    case 'typing': return {
      sx: 15, sy: -15, a: -1.05 + 0.02 * s(p), spread: 1.95 + 0.14 * s(2 * p), farSpread: 2.3 + 0.14 * s(2 * p - 0.5),
      leg: [0.42 + 0.05 * s(p), 0.62 + 0.12 * s(p)], leg2: [0.12 - 0.05 * s(p), 0.8 - 0.12 * s(p)],
      head: 0.12, farArm: [2.35, 1.55 + 0.2 * s(2 * p)],
    }
    case 'send': return {
      sx: 14.5 - 1.4 * Math.max(0, s(p)), sy: -11, a: -0.62, spread: 1.25 + 0.07 * s(p), farSpread: 1.6 + 0.07 * s(p - 0.4),
      leg: [0.16, 0.34], leg2: [-0.02, 0.5], head: 0.04, farArm: [Math.PI - 0.5, Math.PI - 0.3],
    }
    case 'thinking': return {
      sx: 14, sy: -17, a: -1.28 + 0.03 * s(p), spread: 2.1 + 0.12 * s(p), farSpread: 2.45 + 0.12 * s(p - 0.5),
      leg: [0.5, 0.95], leg2: [0.18, 0.55], head: 0.3 + 0.06 * s(p), farArm: [2.45, 0.05], farFront: true,
    }
    case 'stream': return {
      sx: 15, sy: -13, a: -0.78, spread: 1.5 + 0.1 * s(3 * p), farSpread: 1.9 + 0.1 * s(3 * p - 0.6),
      leg: [0.24 + 0.04 * s(p), 0.42], leg2: [0.04, 0.55 + 0.04 * c(p)], head: 0.06, farArm: [Math.PI - 0.55, Math.PI - 0.3],
    }
    case 'complete': return {
      sx: 14, sy: -17, a: -1.32 + 0.05 * s(p), spread: 2.3 + 0.28 * s(p), farSpread: 2.65 + 0.28 * s(p - 0.35),
      leg: [0.36, 0.5], leg2: [0.05, 0.85], head: -0.2, farArm: [1.75 + 0.08 * s(p), -0.25 + 0.14 * s(p)], farFront: true,
    }
    case 'error': return {
      sx: 16, sy: -12, a: -0.75 + 0.12 * s(3 * p), spread: 1.3 + 0.36 * s(3 * p), farSpread: 1.85 + 0.3 * s(3 * p + 1.7),
      leg: [0.72 + 0.15 * s(2 * p), 0.4], leg2: [0.12, 0.5 + 0.12 * s(2 * p)], head: 0.22 + 0.12 * s(3 * p),
      farArm: [0.45 + 0.5 * s(2 * p), -0.25 + 0.6 * s(2 * p)],
    }
    default: return { // idle hover
      sx: 15, sy: -16, a: -1.2 + 0.03 * s(p), spread: 2.0 + 0.22 * s(p), farSpread: 2.35 + 0.22 * s(p - 0.4),
      leg: [0.32 + 0.05 * s(p + 1), 0.58 + 0.08 * s(p + 1)], leg2: [0.06, 0.78], head: 0,
      farArm: [2.5, 1.85],
    }
  }
}

// ---------- painting primitives (work on any 2D context) ----------

function metal(g, pal, cx, cy, ext, r) {
  const [lx, ly] = lightIn(r)
  const gr = g.createLinearGradient(cx + lx * ext, cy + ly * ext, cx - lx * ext, cy - ly * ext)
  gr.addColorStop(0, pal.hi)
  gr.addColorStop(0.2, pal.lt)
  gr.addColorStop(0.47, pal.base)
  gr.addColorStop(0.55, pal.dk)
  gr.addColorStop(0.86, pal.deep)
  gr.addColorStop(1, pal.rim)
  return gr
}

function outline(g, pal, w = 0.7) { g.lineWidth = w; g.strokeStyle = pal.line; g.lineJoin = 'round'; g.lineCap = 'round'; g.stroke() }

function glowStroke(g, color, width, blur) {
  g.save()
  g.shadowColor = color; g.shadowBlur = blur
  g.strokeStyle = color; g.lineWidth = width; g.lineCap = 'round'; g.lineJoin = 'round'
  g.stroke()
  g.restore()
}

// Tapered armored segment from (x1,y1) to (x2,y2) in the current frame; r0 = the frame's world rotation.
function limb(g, pal, x1, y1, x2, y2, w1, w2, r0, opt) {
  const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 0.001, ang = Math.atan2(dy, dx)
  const r1 = w1 / 2, r2 = w2 / 2
  g.save(); g.translate(x1, y1); g.rotate(ang)
  g.beginPath()
  g.moveTo(0, -r1); g.lineTo(len, -r2); g.arc(len, 0, r2, -Math.PI / 2, Math.PI / 2); g.lineTo(0, r1); g.arc(0, 0, r1, Math.PI / 2, Math.PI * 1.5); g.closePath()
  g.fillStyle = metal(g, pal, len / 2, 0, Math.max(r1, r2) * 1.1, r0 + ang)
  g.fill(); outline(g, pal)
  const [, ly] = lightIn(r0 + ang); const side = ly < 0 ? 1 : -1 // local y side facing the light
  g.beginPath(); g.moveTo(len * 0.18, -side * r1 * 0.5); g.lineTo(len * 0.82, -side * r2 * 0.5)
  g.strokeStyle = pal.spec; g.lineWidth = 0.55; g.stroke()
  if (opt && opt.band) { // armor ring seam
    g.beginPath(); g.moveTo(len * opt.band, -lerp(r1, r2, opt.band)); g.lineTo(len * opt.band, lerp(r1, r2, opt.band))
    g.strokeStyle = pal.line; g.lineWidth = 0.5; g.stroke()
  }
  g.restore()
}

function plateShadow(g, s, on) {
  if (on) { g.shadowColor = 'rgba(0,0,0,0.5)'; g.shadowBlur = 2.4 * s; g.shadowOffsetX = 0.6 * s; g.shadowOffsetY = 0.9 * s }
  else { g.shadowColor = 'transparent'; g.shadowBlur = 0; g.shadowOffsetX = 0; g.shadowOffsetY = 0 }
}

// ---------- body parts ----------

function paintWing(g, look, pal, root, wingAng, spread, scale, far, s) {
  const L = look.wingLen * scale
  g.save(); g.translate(root[0], root[1]); g.rotate(wingAng)
  const elbow = [L * 0.42, -1.6], tip = [L, 0.8]
  const tail = -Math.min(spread * 0.92, 1.55)
  const stations = [0.3, 0.44, 0.58, 0.72, 0.86, 0.99]
  const lens = [12, 15, 18, 20, 21, 19]
  const sparAt = t => t < 0.42 ? [lerp(0, elbow[0], t / 0.42), lerp(0, elbow[1], t / 0.42)] : [lerp(elbow[0], tip[0], (t - 0.42) / 0.58), lerp(elbow[1], tip[1], (t - 0.42) / 0.58)]
  if (look.wings === 'membrane') {
    const trail = stations.map((t, i) => { const a = -lerp(0.08, -tail, 1 - t); const b = sparAt(t); const l = lens[i] * scale * 0.95; return [b[0] + Math.cos(a) * l, b[1] + Math.sin(a) * l] })
    g.beginPath(); g.moveTo(0, 0); g.lineTo(elbow[0], elbow[1]); g.lineTo(tip[0], tip[1])
    for (let i = trail.length - 1; i >= 0; i--) {
      const q = trail[i], prev = i === trail.length - 1 ? tip : trail[i + 1]
      g.quadraticCurveTo((prev[0] + q[0]) / 2 + 1.2, (prev[1] + q[1]) / 2 + 1.6, q[0], q[1])
    }
    g.quadraticCurveTo(trail[0][0] * 0.3, trail[0][1] * 0.6, 0, 0)
    g.closePath()
    const mid = sparAt(0.6), ta = [Math.cos(tail * 0.6), Math.sin(tail * 0.6)]
    const gr = g.createLinearGradient(mid[0], mid[1], mid[0] + ta[0] * 22 * scale, mid[1] + ta[1] * 22 * scale)
    gr.addColorStop(0, rgba('#2fe3d3', far ? 0.42 : 0.7))
    gr.addColorStop(0.55, rgba('#3aa8d8', far ? 0.25 : 0.42))
    gr.addColorStop(1, rgba('#ffb04a', far ? 0.2 : 0.38))
    g.fillStyle = gr; g.fill()
    g.lineWidth = 0.5; g.strokeStyle = rgba('#0b1a20', 0.6); g.stroke()
    // trailing edge light
    g.beginPath(); g.moveTo(tip[0], tip[1])
    for (let i = trail.length - 1; i >= 0; i--) { const q = trail[i], prev = i === trail.length - 1 ? tip : trail[i + 1]; g.quadraticCurveTo((prev[0] + q[0]) / 2 + 1.2, (prev[1] + q[1]) / 2 + 1.6, q[0], q[1]) }
    glowStroke(g, far ? rgba('#7ff6ec', 0.45) : '#8ff8ee', 0.7, 3 * s)
    // ribs
    for (let i = 0; i < stations.length; i += 1) {
      const b = sparAt(stations[i]), q = trail[i]
      g.beginPath(); g.moveTo(b[0], b[1]); g.lineTo(lerp(b[0], q[0], 0.92), lerp(b[1], q[1], 0.92))
      g.strokeStyle = far ? pal.deep : pal.dk; g.lineWidth = 0.9; g.stroke()
      g.strokeStyle = rgba(look.trim, far ? 0.35 : 0.7); g.lineWidth = 0.35; g.stroke()
    }
  } else {
    for (let i = 0; i < stations.length; i++) {
      const t = stations[i], b = sparAt(t), a = -lerp(0.08, -tail, 1 - t), l = lens[i] * scale, w = (3.6 + 0.5 * (i % 2)) * scale
      g.save(); g.translate(b[0], b[1]); g.rotate(a)
      g.beginPath(); g.moveTo(0, -w / 2); g.lineTo(l * 0.72, -w * 0.48); g.lineTo(l, -w * 0.05); g.lineTo(l * 0.8, w * 0.42); g.lineTo(0, w / 2); g.closePath()
      g.fillStyle = metal(g, far ? pal : dimSet(pal, 0.12), l / 2, 0, w, wingAng + a)
      g.fill(); outline(g, pal, 0.6)
      g.beginPath(); g.moveTo(l * 0.1, 0); g.lineTo(l * 0.78, -w * 0.08); g.strokeStyle = pal.deep; g.lineWidth = 0.45; g.stroke()
      if (i >= 2) { g.beginPath(); g.moveTo(l * 0.35, -w * 0.5); g.lineTo(l * 0.72, -w * 0.48); g.lineTo(l * 0.97, -w * 0.07); glowStroke(g, far ? rgba(look.trim, 0.45) : look.trim, 0.55, 2.4 * s) }
      g.restore()
    }
  }
  limb(g, pal, 0, 0, elbow[0], elbow[1], 4.6 * scale, 3.6 * scale, wingAng, { band: 0.55 })
  limb(g, pal, elbow[0], elbow[1], tip[0], tip[1], 3.6 * scale, 1.9 * scale, wingAng, { band: 0.4 })
  g.beginPath(); g.arc(elbow[0], elbow[1], 1.25 * scale, 0, TAU); g.fillStyle = far ? rgba(look.light, 0.5) : look.light
  g.save(); g.shadowColor = look.light; g.shadowBlur = far ? 0 : 3 * s; g.fill(); g.restore()
  g.beginPath(); g.arc(0, 0, 2.6 * scale, 0, TAU); g.fillStyle = metal(g, pal, 0, 0, 2.6, wingAng); g.fill(); outline(g, pal, 0.6)
  g.restore()
}

const HEAD_SCALE = 1.4 // a big, clear helmet is what makes the small figure read as a pilot

function paintHead(g, look, pal, hx, hy, ang, s) {
  g.save(); g.translate(hx, hy); g.rotate(ang); g.scale(HEAD_SCALE, HEAD_SCALE)
  plateShadow(g, s, true)
  g.beginPath()
  if (look.helmet === 'dome') {
    // rounded dome, flat faceplate, short chin guard
    g.moveTo(-6, -0.6)
    g.bezierCurveTo(-6.4, -7.8, 3.4, -9, 6.6, -3.8)
    g.lineTo(7.6, -0.6); g.lineTo(6.8, 3.2)
    g.quadraticCurveTo(5, 6.3, 1, 6.2); g.lineTo(-3, 5.6)
    g.quadraticCurveTo(-6.6, 4, -6, -0.6)
  } else {
    g.moveTo(-6, 0)
    g.bezierCurveTo(-6.6, -7.2, 3.4, -8.6, 6.6, -3)
    g.bezierCurveTo(7.9, -0.4, 7.6, 2.6, 6, 4.6)
    g.quadraticCurveTo(3, 6.6, -1, 6.1); g.quadraticCurveTo(-6.1, 5, -6, 0)
  }
  g.closePath()
  g.fillStyle = metal(g, pal, 0, 0, 7.2, ang); g.fill(); plateShadow(g, s, false); outline(g, pal)
  // fins / crest (behind the visor, over the shell)
  if (look.helmet === 'dome') {
    g.beginPath(); g.moveTo(-3.2, -6.4); g.lineTo(-9.6, -8.2); g.lineTo(-5.8, -3.2); g.closePath()
    g.fillStyle = metal(g, pal, -6, -6, 4, ang); g.fill(); outline(g, pal, 0.55)
    g.beginPath(); g.moveTo(-3.6, -5.8); g.lineTo(-8.6, -7.6); glowStroke(g, look.trim, 0.45, 2 * s)
  } else {
    for (const [x0, y0, x1, y1] of [[-0.6, -7.2, -12, -11.2], [-3.4, -5.8, -12.6, -7.4]]) {
      g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.lineTo(x0 - 2.2, y0 + 2.4); g.closePath()
      g.fillStyle = metal(g, pal, (x0 + x1) / 2, (y0 + y1) / 2, 4, ang); g.fill(); outline(g, pal, 0.5)
      g.beginPath(); g.arc(x1 + 0.9, y1 + 0.5, 0.75, 0, TAU); g.save(); g.shadowColor = look.light === '#3fe6d6' ? '#ffb547' : look.trim; g.shadowBlur = 3 * s; g.fillStyle = '#ffc56a'; g.fill(); g.restore()
    }
  }
  // visor
  g.beginPath()
  if (look.helmet === 'dome') { g.moveTo(1.4, -2.9); g.quadraticCurveTo(5, -3.4, 7.3, -2.2); g.lineTo(7.1, 0.5); g.quadraticCurveTo(4, 0.9, 1.1, 0.4) }
  else { g.moveTo(-0.4, -3.4); g.quadraticCurveTo(4.6, -3.8, 7.3, -1.9); g.quadraticCurveTo(7.5, 0.3, 7, 1.6); g.quadraticCurveTo(3.2, 1.6, 0.2, 0.9) }
  g.closePath()
  const vg = g.createLinearGradient(0, -3, 0, 1.6)
  vg.addColorStop(0, look.visorHi); vg.addColorStop(0.45, look.visor); vg.addColorStop(1, mixHex(look.visor, '#3a1400', 0.45))
  g.save(); g.shadowColor = look.visor; g.shadowBlur = 4 * s; g.fillStyle = vg; g.fill(); g.restore()
  g.lineWidth = 0.45; g.strokeStyle = pal.line; g.stroke()
  // panel seams and glint
  g.beginPath(); g.moveTo(-1.2, -7.4); g.quadraticCurveTo(-2.6, -1, -1, 5.8); g.strokeStyle = pal.line; g.lineWidth = 0.45; g.stroke()
  g.beginPath(); g.moveTo(1.2, 2.2); g.lineTo(5.6, 3.1); g.stroke()
  g.beginPath(); g.moveTo(-3.6, -4.6); g.quadraticCurveTo(-0.5, -7.3, 3.4, -6.4); g.strokeStyle = 'rgba(255,255,255,0.7)'; g.lineWidth = 0.7; g.stroke()
  g.beginPath(); g.moveTo(-5, 1.4); g.quadraticCurveTo(-4.2, 4.4, -1.6, 5.2); glowStroke(g, look.trim, 0.5, 2 * s)
  g.restore()
  const v = rot((look.helmet === 'dome' ? 4.6 : 4.2) * HEAD_SCALE, -1 * HEAD_SCALE, ang)
  return { x: hx + v[0], y: hy + v[1] }
}

function paintTorso(g, look, pal, P, s) {
  g.save(); g.translate(P.sx, P.sy); g.rotate(P.a)
  g.beginPath()
  g.moveTo(3, -6.2)
  g.bezierCurveTo(-2, -8.2, -8, -8.2, -12, -6.6)
  g.quadraticCurveTo(-17, -4.6, -20, -4.8)
  g.quadraticCurveTo(-26, -6.2, -29, -2.4)
  g.quadraticCurveTo(-30, 2.2, -27, 4.4)
  g.lineTo(-21.5, 4.9)
  g.quadraticCurveTo(-17, 4.4, -13.5, 5.6)
  g.bezierCurveTo(-9, 8.4, -2, 8.6, 2, 6.6)
  g.quadraticCurveTo(5, 4.6, 5.2, 0.6)
  g.closePath()
  g.fillStyle = metal(g, pal, -12, 0, 9, P.a); g.fill(); outline(g, pal, 0.75)
  // chest plate edge, abdominal bands, belt
  g.strokeStyle = pal.line; g.lineWidth = 0.5
  g.beginPath(); g.moveTo(-10.5, -6.9); g.quadraticCurveTo(-12.2, 0, -10, 7.2); g.stroke()
  g.beginPath(); g.moveTo(-14.4, -5); g.quadraticCurveTo(-15.4, 0, -14.2, 5.6); g.stroke()
  g.beginPath(); g.moveTo(-17.6, -4.6); g.quadraticCurveTo(-18.4, 0, -17.4, 4.9); g.stroke()
  g.beginPath(); g.moveTo(-21, -5.1); g.quadraticCurveTo(-21.8, 0, -21, 4.9); g.lineWidth = 1.4; g.strokeStyle = pal.deep; g.stroke()
  g.beginPath(); g.moveTo(-21.2, -1); g.lineTo(-21.2, 2.2); glowStroke(g, look.light, 0.9, 3 * s)
  // livery stripe across the chest
  g.beginPath(); g.moveTo(-9.2, 6.6); g.quadraticCurveTo(-3, 2.6, 3.6, -4.2)
  g.strokeStyle = look.livery; g.lineWidth = 1.6; g.stroke()
  g.beginPath(); g.moveTo(-8.6, 5.6); g.quadraticCurveTo(-3, 2, 3, -4.4); glowStroke(g, look.trimHi, 0.35, 2 * s)
  // side seam light
  g.beginPath(); g.moveTo(-26, 1.4); g.quadraticCurveTo(-14, 2.6, -11.2, 1.4); glowStroke(g, look.trim, 0.45, 2.2 * s)
  // chest glint
  g.beginPath(); g.moveTo(-7.5, -5.8); g.quadraticCurveTo(-2.5, -7.1, 1.6, -5.2); g.strokeStyle = 'rgba(255,255,255,0.55)'; g.lineWidth = 0.7; g.stroke()
  g.restore()
}

function paintPack(g, look, pal, P, s) {
  g.save(); g.translate(P.sx, P.sy); g.rotate(P.a)
  plateShadow(g, s, true)
  g.beginPath()
  g.moveTo(-3, -6.4); g.lineTo(-4.2, -11.2); g.quadraticCurveTo(-10, -13.2, -16.4, -11.6); g.lineTo(-18.4, -9.6); g.lineTo(-17.4, -6.2); g.quadraticCurveTo(-10, -7.4, -3, -6.4)
  g.closePath()
  g.fillStyle = metal(g, pal, -10, -9.5, 4.5, P.a); g.fill(); plateShadow(g, s, false); outline(g, pal, 0.6)
  // nozzle bell
  g.beginPath(); g.moveTo(-17.8, -10.8); g.lineTo(-21.2, -11.8); g.lineTo(-21.2, -6.6); g.lineTo(-17.6, -7.2); g.closePath()
  g.fillStyle = metal(g, pal, -19.5, -9, 3, P.a); g.fill(); outline(g, pal, 0.55)
  g.beginPath(); g.moveTo(-21.2, -11.4); g.lineTo(-21.2, -7); glowStroke(g, '#7ff6ec', 0.8, 3 * s)
  g.beginPath(); g.moveTo(-6, -10.4); g.lineTo(-14.4, -11); glowStroke(g, look.trim, 0.45, 2 * s)
  g.restore()
  const n = rot(-21.6, -9.2, P.a)
  return { x: P.sx + n[0], y: P.sy + n[1], ang: P.a + Math.PI }
}

function legChain(P, hipBody, legA) {
  const h = rot(hipBody[0], hipBody[1], P.a)
  const hip = [P.sx + h[0], P.sy + h[1]]
  const tAng = P.a + Math.PI - legA[0]
  const knee = [hip[0] + Math.cos(tAng) * 15.5, hip[1] + Math.sin(tAng) * 15.5]
  const sAng = tAng + legA[1]
  const ankle = [knee[0] + Math.cos(sAng) * 14.5, knee[1] + Math.sin(sAng) * 14.5]
  const bAng = sAng + 0.12
  const toe = [ankle[0] + Math.cos(bAng) * 8, ankle[1] + Math.sin(bAng) * 8]
  return { hip, knee, ankle, toe, tAng, sAng, bAng }
}

function paintLeg(g, look, pal, L, s, near) {
  plateShadow(g, s, near)
  limb(g, pal, L.hip[0], L.hip[1], L.knee[0], L.knee[1], 7.6, 5.6, 0, { band: 0.62 })
  plateShadow(g, s, false)
  limb(g, pal, L.knee[0], L.knee[1], L.ankle[0], L.ankle[1], 5.4, 4.4, 0, { band: 0.5 })
  // boot thruster pod
  g.save(); g.translate(L.ankle[0], L.ankle[1]); g.rotate(L.bAng)
  g.beginPath(); g.moveTo(-1.6, -2.8); g.lineTo(6.2, -2.4); g.lineTo(8.2, -2.9); g.lineTo(8.2, 2.9); g.lineTo(6.2, 2.4); g.lineTo(-1.6, 2.8); g.quadraticCurveTo(-3.2, 0, -1.6, -2.8); g.closePath()
  g.fillStyle = metal(g, pal, 3, 0, 3.4, L.bAng); g.fill(); outline(g, pal, 0.6)
  g.beginPath(); g.moveTo(8.2, -2.4); g.lineTo(8.2, 2.4); glowStroke(g, near ? '#ffd28a' : rgba('#ffd28a', 0.5), 0.9, 3 * s)
  g.beginPath(); g.moveTo(1, -2.6); g.lineTo(5.6, -2.3); glowStroke(g, near ? look.trim : rgba(look.trim, 0.45), 0.45, 2 * s)
  g.restore()
  // knee guard
  g.save(); g.translate(L.knee[0], L.knee[1]); g.rotate(L.tAng)
  g.beginPath(); g.ellipse(0.2, 0.6, 3.6, 2.9, 0.2, 0, TAU)
  g.fillStyle = metal(g, pal, 0, 0, 3.2, L.tAng); g.fill(); outline(g, pal, 0.55)
  g.beginPath(); g.arc(0.8, 1.6, 0.7, 0, TAU); g.save(); g.shadowColor = look.light; g.shadowBlur = near ? 3 * s : 0; g.fillStyle = near ? look.light : rgba(look.light, 0.5); g.fill(); g.restore()
  g.restore()
  return { x: L.ankle[0] + Math.cos(L.bAng) * 8.4, y: L.ankle[1] + Math.sin(L.bAng) * 8.4, ang: L.bAng }
}

function solveArm(S, W, l1, l2, bellyDir) {
  const dx = W[0] - S[0], dy = W[1] - S[1]
  const d = Math.min(l1 + l2 - 0.01, Math.max(Math.abs(l1 - l2) + 0.1, Math.hypot(dx, dy)))
  const th = Math.atan2(dy, dx)
  const al = Math.acos(Math.max(-1, Math.min(1, (l1 * l1 + d * d - l2 * l2) / (2 * l1 * d))))
  const e1 = [S[0] + Math.cos(th + al) * l1, S[1] + Math.sin(th + al) * l1]
  const e2 = [S[0] + Math.cos(th - al) * l1, S[1] + Math.sin(th - al) * l1]
  const k1 = (e1[0] - S[0]) * bellyDir[0] + (e1[1] - S[1]) * bellyDir[1]
  const k2 = (e2[0] - S[0]) * bellyDir[0] + (e2[1] - S[1]) * bellyDir[1]
  return k1 >= k2 ? e1 : e2
}

function paintFarArm(g, look, pal, P, s) {
  const o = rot(-1.6, -1.8, P.a)
  const sh = [P.sx + o[0], P.sy + o[1]]
  const ua = P.a + P.farArm[0], fa = P.a + P.farArm[1]
  const el = [sh[0] + Math.cos(ua) * 12.5, sh[1] + Math.sin(ua) * 12.5]
  const wr = [el[0] + Math.cos(fa) * 11.5, el[1] + Math.sin(fa) * 11.5]
  limb(g, pal, sh[0], sh[1], el[0], el[1], 5, 4.2, 0, { band: 0.5 })
  limb(g, pal, el[0], el[1], wr[0], wr[1], 4.2, 4.8, 0, { band: 0.6 })
  g.save(); g.translate(wr[0], wr[1]); g.rotate(fa)
  g.beginPath(); g.ellipse(1.6, 0, 2.6, 2.3, 0, 0, TAU); g.fillStyle = metal(g, pal, 1.6, 0, 2.6, fa); g.fill(); outline(g, pal, 0.55)
  g.restore()
}

function paintNearArm(g, look, pal, P, s) {
  const S = [P.sx, P.sy]
  const E = [EMITTER_X, EMITTER_Y]
  const dir = Math.atan2(E[1] - S[1], E[0] - S[0])
  const W = [E[0] - Math.cos(dir) * 4.2, E[1] - Math.sin(dir) * 4.2]
  const belly = [-Math.sin(P.a), Math.cos(P.a)]
  const el = solveArm(S, W, 14.5, 13, belly)
  const faAng = Math.atan2(W[1] - el[1], W[0] - el[0])
  plateShadow(g, s, true)
  limb(g, pal, S[0], S[1], el[0], el[1], 5.6, 4.6, 0, { band: 0.55 })
  plateShadow(g, s, false)
  // fist tucked under the bracer
  g.save(); g.translate(W[0], W[1]); g.rotate(faAng)
  const fy = 3
  g.beginPath(); g.moveTo(-0.6, 1.2); g.lineTo(3.4, 1.4); g.quadraticCurveTo(4.8, 1.8, 4.4, fy + 1.6); g.quadraticCurveTo(2, fy + 2.8, -0.4, fy + 1.4); g.closePath()
  g.fillStyle = metal(g, pal, 2, 2.6, 2.6, faAng); g.fill(); outline(g, pal, 0.5)
  g.restore()
  plateShadow(g, s, true)
  limb(g, pal, el[0], el[1], W[0], W[1], 4.6, 5.6, 0, { band: 0.35 })
  plateShadow(g, s, false)
  // bracer muzzle and emitter lens
  g.save(); g.translate(W[0], W[1]); g.rotate(faAng)
  g.beginPath(); g.moveTo(-0.4, -2.9); g.lineTo(3.4, -2.5); g.lineTo(4.4, -1.9); g.lineTo(4.4, 1.9); g.lineTo(3.4, 2.5); g.lineTo(-0.4, 2.9); g.closePath()
  g.fillStyle = metal(g, pal, 2, 0, 3, faAng); g.fill(); outline(g, pal, 0.55)
  g.beginPath(); g.moveTo(0.4, -2.7); g.lineTo(3.2, -2.4); glowStroke(g, look.trim, 0.45, 2 * s)
  g.restore()
  g.beginPath(); g.arc(E[0], E[1], 2.1, 0, TAU)
  const lg = g.createRadialGradient(E[0] - 0.5, E[1] - 0.6, 0.2, E[0], E[1], 2.1)
  lg.addColorStop(0, '#fffbe8'); lg.addColorStop(0.45, '#ffc463'); lg.addColorStop(1, '#c45a10')
  g.save(); g.shadowColor = '#ffb547'; g.shadowBlur = 4 * s; g.fillStyle = lg; g.fill(); g.restore()
  g.lineWidth = 0.7; g.strokeStyle = mixHex(pal.dk, '#000000', 0.2); g.stroke()
  // pauldron over the shoulder
  const ua = Math.atan2(el[1] - S[1], el[0] - S[0])
  g.save(); g.translate(S[0], S[1]); g.rotate(ua)
  plateShadow(g, s, true)
  g.beginPath(); g.moveTo(-4.6, -3.6); g.quadraticCurveTo(1.4, -6.2, 6.4, -2.4); g.quadraticCurveTo(7.4, 1.6, 4.4, 3.6); g.quadraticCurveTo(-1.8, 4.8, -5, 1.4); g.quadraticCurveTo(-6, -1.6, -4.6, -3.6); g.closePath()
  g.fillStyle = metal(g, pal, 0.8, 0, 5.4, ua); g.fill(); plateShadow(g, s, false); outline(g, pal, 0.65)
  g.beginPath(); g.moveTo(-3.6, 2.2); g.quadraticCurveTo(1.2, 3.8, 5.4, 2.2); g.strokeStyle = look.livery; g.lineWidth = 1.1; g.stroke()
  g.beginPath(); g.moveTo(-3, -2.8); g.quadraticCurveTo(1, -4.8, 4.6, -2.6); g.strokeStyle = 'rgba(255,255,255,0.6)'; g.lineWidth = 0.6; g.stroke()
  g.restore()
}

// Paint the whole figure at loop phase p into g (already transformed to sprite units). Returns live anchors.
function paintFigure(g, look, pose, p, s) {
  const P = poseParams(pose, p)
  const n = rot(0, -1, P.a)
  const toW = (x, y) => { const r = rot(x, y, P.a); return [P.sx + r[0], P.sy + r[1]] }
  // far side (dimmed) first
  paintWing(g, look, look.far, toW(-0.8, -10.2), P.a + Math.PI + P.farSpread, P.farSpread, 0.9, true, s)
  const farLeg = legChain(P, [-23, -0.6], P.leg2)
  const bootFar = paintLeg(g, look, look.far, farLeg, s, false)
  if (!P.farFront) paintFarArm(g, look, look.far, P, s)
  paintTorso(g, look, look.armor, P, s)
  const pack = paintPack(g, look, look.armor, P, s)
  const nearLeg = legChain(P, [-24, 0.8], P.leg)
  const bootNear = paintLeg(g, look, look.armor, nearLeg, s, true)
  paintWing(g, look, look.armor, toW(-6.4, -9.2), P.a + Math.PI + P.spread, P.spread, 1, false, s)
  const neckA = toW(2, -1.2), head = toW(10.6, -3.2)
  limb(g, look.armor, neckA[0], neckA[1], head[0] - n[0], head[1] - n[1], 4.4, 4, 0)
  const visor = paintHead(g, look, look.armor, head[0], head[1], P.head, s)
  if (P.farFront) { plateShadow(g, s, true); paintFarArm(g, look, look.mid, P, s); plateShadow(g, s, false) }
  paintNearArm(g, look, look.armor, P, s)
  return { boots: [bootFar, bootNear], pack, visor }
}

// ---------- live glow sprites ----------

function makeCanvas(doc, w, h) {
  try {
    const c = doc && typeof doc.createElement === 'function' ? doc.createElement('canvas') : null
    if (!c) return null
    c.width = w; c.height = h
    const g = c.getContext && c.getContext('2d')
    return g ? { c, g } : null
  } catch { return null }
}

const GLOW_COLORS = { amber: ['#fff4d6', '#ffb547', '#ff7a1a'], teal: ['#e9fffd', '#45efe0', '#0e8f9e'], alarm: ['#fff0e8', '#ff6a3d', '#b3200f'] }

function paintGlow(g, cx, cy, r, kind) {
  const col = GLOW_COLORS[kind] || GLOW_COLORS.amber
  const gr = g.createRadialGradient(cx, cy, 0, cx, cy, r)
  gr.addColorStop(0, rgba(col[0], 1)); gr.addColorStop(0.18, rgba(col[1], 0.85)); gr.addColorStop(0.5, rgba(col[2], 0.28)); gr.addColorStop(1, rgba(col[2], 0))
  g.fillStyle = gr; g.beginPath(); g.arc(cx, cy, r, 0, TAU); g.fill()
}

function paintPlume(g, len, half, kind) {
  const col = GLOW_COLORS[kind] || GLOW_COLORS.amber
  const drop = (w, h, a0, a1, c0, c1) => {
    g.beginPath(); g.moveTo(0, -h); g.bezierCurveTo(w * 0.3, -h, w * 0.62, -h * 0.4, w, 0); g.bezierCurveTo(w * 0.62, h * 0.4, w * 0.3, h, 0, h); g.quadraticCurveTo(-h * 0.5, 0, 0, -h); g.closePath()
    const gr = g.createLinearGradient(0, 0, w, 0); gr.addColorStop(0, rgba(c0, a0)); gr.addColorStop(0.55, rgba(c1, a1)); gr.addColorStop(1, rgba(c1, 0)); g.fillStyle = gr; g.fill()
  }
  drop(len, half, 0.5, 0.18, col[2], col[2])
  drop(len * 0.72, half * 0.62, 0.85, 0.4, col[1], col[2])
  drop(len * 0.38, half * 0.34, 1, 0.6, col[0], col[1])
}

function noise(t, k) { return 0.5 + 0.25 * Math.sin(t * 0.037 + k) + 0.25 * Math.sin(t * 0.0113 + k * 2.3) * Math.sin(t * 0.071 + k) }

// ---------- public factory ----------

export function createFlyer(doc, character) {
  const look = LOOKS[character] || LOOKS.kestrel
  let disposed = false
  let scale = 0
  let budget = 32
  const frames = new Map() // key -> { canvas|null, anchors }
  let work = null // one shared scratch canvas: the figure is painted here, then copied with its rim
  const sprites = {} // glow / plume sprites keyed by name; null when canvases are unavailable

  const free = f => { if (f && f.canvas) { f.canvas.width = 0; f.canvas.height = 0 } }
  const clearFrames = () => { for (const f of frames.values()) free(f); frames.clear() }

  function sprite(name) {
    if (name in sprites) return sprites[name]
    const [type, kind] = name.split(':')
    let made = null
    if (type === 'glow') { made = makeCanvas(doc, 64, 64); if (made) paintGlow(made.g, 32, 32, 32, kind) }
    else { made = makeCanvas(doc, 128, 40); if (made) { made.g.translate(4, 20); paintPlume(made.g, 122, 18, kind) } }
    sprites[name] = made ? made.c : null
    return sprites[name]
  }

  function glow(ctx, kind, x, y, r, alpha) {
    if (!(r > 0) || !(alpha > 0)) return
    const sp = sprite('glow:' + kind)
    ctx.globalAlpha = Math.min(1, alpha)
    if (sp) ctx.drawImage(sp, x - r, y - r, r * 2, r * 2)
    else paintGlow(ctx, x, y, r, kind)
  }

  function plume(ctx, kind, a, len, half, alpha) {
    if (!a || !(len > 0)) return
    ctx.save(); ctx.translate(a.x, a.y); ctx.rotate(a.ang); ctx.globalAlpha = Math.min(1, alpha)
    const sp = sprite('plume:' + kind)
    if (sp) ctx.drawImage(sp, -len * 4 / 122, -half * 20 / 18, len * 128 / 122, half * 40 / 18)
    else paintPlume(ctx, len, half, kind)
    ctx.restore()
  }

  function targetScale(ctx) {
    let m = null
    try { m = typeof ctx.getTransform === 'function' ? ctx.getTransform() : null } catch { m = null }
    const raw = m ? Math.hypot(m.a, m.b) : 2
    return Math.max(1, Math.min(2.5, Math.ceil((Number.isFinite(raw) ? raw : 2) * 2) / 2))
  }

  function frame(pose, index, p, s) {
    if (s !== scale) {
      clearFrames(); scale = s
      const bytes = Math.ceil(MARGIN * 2 * s) ** 2 * 4
      budget = Math.max(16, Math.min(64, Math.floor(FRAME_BUDGET_BYTES / bytes)))
    }
    const key = pose + index
    const hit = frames.get(key)
    if (hit) { frames.delete(key); frames.set(key, hit); return hit }
    const px = Math.ceil(MARGIN * 2 * s)
    const made = makeCanvas(doc, px, px)
    if (!made) return null
    if (!work || work.c.width !== px) { if (work) { work.c.width = 0; work.c.height = 0 } work = makeCanvas(doc, px, px) }
    let anchors
    try {
      if (work) {
        work.g.setTransform(1, 0, 0, 1, 0, 0); work.g.clearRect(0, 0, px, px)
        work.g.setTransform(s, 0, 0, s, MARGIN * s, MARGIN * s)
        anchors = paintFigure(work.g, look, pose, p, s)
        made.g.shadowColor = RIM; made.g.shadowBlur = 1.5 * s
        made.g.drawImage(work.c, 0, 0)
        made.g.shadowColor = 'transparent'; made.g.shadowBlur = 0
      } else {
        made.g.setTransform(s, 0, 0, s, MARGIN * s, MARGIN * s)
        anchors = paintFigure(made.g, look, pose, p, s)
      }
    } catch { return null }
    const f = { canvas: made.c, anchors }
    frames.set(key, f)
    while (frames.size > budget) { const k = frames.keys().next().value; free(frames.get(k)); frames.delete(k) }
    return f
  }

  // alpha (0..1, default 1) fades the whole figure, e.g. for motion afterimages.
  function draw(ctx, pose, time, alpha) {
    const alphaK = Number.isFinite(alpha) ? Math.max(0, Math.min(1, alpha)) : 1
    if (disposed || !ctx || alphaK <= 0) return
    const name = Object.prototype.hasOwnProperty.call(POSE_SPEC, pose) ? pose : 'idle'
    const spec = POSE_SPEC[name]
    const t = Number.isFinite(time) ? time : 0
    const index = Math.floor(frac(t / spec.period) * spec.frames) % spec.frames
    const p = index / spec.frames * TAU
    const s = targetScale(ctx)
    ctx.save()
    try {
      let bob = spec.bob * Math.sin(t / spec.bobPeriod * TAU)
      let jx = 0
      if (name === 'error') { jx = (noise(t, 3) - 0.5) * 1.4; bob = (noise(t, 7) - 0.5) * 1.4 }
      ctx.translate(jx, bob)
      const f = frame(name, index, p, s)
      const sputter = name === 'error' ? (noise(t * 3, 1) > 0.45 ? 1 : 0.25) : 1
      const flick = k => 0.82 + 0.36 * noise(t, k)
      if (f) {
        const A = f.anchors
        ctx.globalCompositeOperation = 'lighter'
        const thrust = spec.thrust * sputter
        plume(ctx, 'amber', A.boots[0], (6 + 15 * thrust) * flick(1) * 0.85, 2.6, 0.55 * alphaK)
        plume(ctx, 'amber', A.boots[1], (6 + 17 * thrust) * flick(2), 2.9, 0.9 * alphaK)
        plume(ctx, 'teal', A.pack, (5 + 16 * spec.pack * sputter) * flick(4), 3.6, 0.8 * alphaK)
        ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = alphaK
        if (ctx.imageSmoothingEnabled !== undefined) { ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high' }
        ctx.drawImage(f.canvas, -MARGIN, -MARGIN, MARGIN * 2, MARGIN * 2)
      } else {
        // No offscreen canvas available: paint directly (uncached, slower but correct).
        ctx.save(); ctx.globalAlpha = alphaK; const A = paintFigure(ctx, look, name, p, s); ctx.restore()
        ctx.globalCompositeOperation = 'lighter'
        plume(ctx, 'amber', A.boots[1], (6 + 17 * spec.thrust * sputter) * flick(2), 2.9, 0.9 * alphaK)
        plume(ctx, 'teal', A.pack, (5 + 16 * spec.pack * sputter) * flick(4), 3.6, 0.8 * alphaK)
        ctx.globalCompositeOperation = 'source-over'
      }
      const A = f ? f.anchors : null
      ctx.globalCompositeOperation = 'lighter'
      // nozzle heat
      if (A) { for (const b of A.boots) glow(ctx, 'amber', b.x, b.y, 3.2 + 2 * spec.thrust, 0.55 * sputter * alphaK) }
      // emitter charge
      let e = spec.glow
      if (name === 'send') e = 0.75 + 0.5 * Math.max(0, Math.sin(frac(t / spec.period) * TAU))
      else if (name === 'stream') e = 0.65 + 0.25 * noise(t * 2, 5)
      else if (name === 'typing') e = 0.45 + 0.2 * noise(t * 2, 9)
      else if (name === 'error') e = noise(t * 4, 2) > 0.5 ? 0.35 : 0.05
      glow(ctx, name === 'error' ? 'alarm' : 'amber', EMITTER_X, EMITTER_Y, 4 + 9 * e, (0.35 + 0.6 * e) * alphaK)
      // visor
      if (A) {
        const vk = name === 'error' ? 'alarm' : look.visorGlow
        const va = name === 'error' ? (noise(t * 5, 4) > 0.5 ? 0.9 : 0.15) : name === 'thinking' ? 0.3 + 0.3 * (0.5 + 0.5 * Math.sin(t / 380)) : name === 'complete' ? 0.75 : 0.35
        glow(ctx, vk, A.visor.x, A.visor.y, 5, va * alphaK)
      }
    } finally {
      ctx.restore()
    }
  }

  function dispose() {
    if (disposed) return
    disposed = true
    clearFrames()
    if (work) { work.c.width = 0; work.c.height = 0; work = null }
    for (const k of Object.keys(sprites)) { const c = sprites[k]; if (c) { c.width = 0; c.height = 0 } delete sprites[k] }
  }

  return { draw, dispose }
}
