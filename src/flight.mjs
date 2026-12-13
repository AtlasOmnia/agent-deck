// Agent Deck flight engine: one click-through, aria-hidden canvas layer that flies the companion
// and paints its effects. Dependency-free; the only import is the art module. All positions are
// viewport CSS pixels. Never reads or writes page text; never takes focus or pointer input.
// createFlight(doc, options) -> { cue(pose, point), avoid(rects), dispose() }; avoid() takes the boxes the
// resting flyer must keep off (newest reply, prompt, composer) and moves it clear, or to the edge.
import * as Art from './flyer.mjs'

const POSES = ['idle', 'typing', 'send', 'thinking', 'stream', 'complete', 'error']
const SIZES = { small: 56, medium: 76, large: 100 }
const ACTIVITY = {
  subtle: { sparks: 6, cap: 24, burstMs: 900, speed: 0.55, bob: 2, trail: false, finale: 'hop' },
  normal: { sparks: 12, cap: 64, burstMs: 450, speed: 0.8, bob: 3.5, trail: false, finale: 'roll' },
  cinematic: { sparks: 22, cap: 140, burstMs: 260, speed: 1.05, bob: 5, trail: true, finale: 'loop' },
}
const MOVING_MS = 1000 / 30 // flight, patrol, effects
const HOVER_MS = 1000 / 15 // perched near a target
const IDLE_MS = 1000 / 8 // idle breathing, then full rest
const IDLE_ANIM_MS = 6000
const EARLY_MS = 4 // tolerance when a frame arrives slightly early
const MAX_DPR = 2
const MAX_PIXELS = 4000000
const MAX_BOLTS = 6
const MAX_RINGS = 8
const MAX_VOICES = 6
// Clearance: half-extents of the painted figure (fraction of size), the gap kept around text the resting
// flyer must not cover, and the edge retreat (how close to the right edge its centre may sit, partly off screen).
const BODY_W = 0.46
const BODY_H = 0.48
const KEEP_PAD = 10
const MAX_KEEP = 6
const TUCK = 0.12
const HOLD = { send: 650, complete: 1300, error: 1400, typing: 4500, stream: 15000, thinking: 120000 }
const QUALITY = [{ dpr: 1, particles: 0.35 }, { dpr: 1.5, particles: 0.6 }, { dpr: MAX_DPR, particles: 1 }]
const BUDGET_MS = 8
const COLOR = { teal: '#3fe0d0', amber: '#ffb347', hot: '#fff1c9', err: '#ff5d4a', ember: '#ff8a3d', smoke: '#6b7480' }
const SOUNDS = {
  send: [{ type: 'triangle', f0: 740, f1: 370, dur: 0.14, peak: 0.6, at: 0 }],
  tick: [{ type: 'sine', f0: 1320, f1: 1180, dur: 0.05, peak: 0.25, at: 0 }],
  complete: [{ type: 'sine', f0: 660, f1: 660, dur: 0.12, peak: 0.45, at: 0 }, { type: 'sine', f0: 990, f1: 990, dur: 0.16, peak: 0.45, at: 0.09 }],
  error: [{ type: 'sine', f0: 220, f1: 150, dur: 0.22, peak: 0.5, at: 0 }],
}
const SOUND_GAP = { send: 200, tick: 700, complete: 400, error: 400 }

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v)
const ease = p => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2)
const pick = (v, table, fallback) => (Object.prototype.hasOwnProperty.call(table, v) ? v : fallback)

function normalizeOptions(o) {
  const src = o && typeof o === 'object' ? o : {}
  return {
    character: src.character === 'aurora' ? 'aurora' : 'kestrel',
    size: pick(src.size, SIZES, 'medium'),
    activity: pick(src.activity, ACTIVITY, 'normal'),
    sound: src.sound === true,
  }
}

function seeded(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function inertHandle() {
  const h = { cue() {}, avoid() {}, dispose() {} }
  Object.defineProperty(h, 'inspect', { value: () => ({ inert: true, disposed: true }) })
  return h
}

export function createFlight(doc, options) {
  let win, host
  try {
    if (!doc || typeof doc.createElement !== 'function') return inertHandle()
    win = doc.defaultView || null
    host = doc.body || doc.documentElement
  } catch { return inertHandle() }
  if (!host || typeof host.appendChild !== 'function') return inertHandle()

  const opt = normalizeOptions(options)
  const act = ACTIVITY[opt.activity]
  const G = win || {}
  const fn = (o, k) => (o && typeof o[k] === 'function' ? o[k].bind(o) : null)
  const perf = G.performance
  const clock = perf && typeof perf.now === 'function' ? () => perf.now() : () => Date.now()
  const setT = fn(G, 'setTimeout') || (typeof setTimeout === 'function' ? setTimeout : null)
  const clearT = fn(G, 'clearTimeout') || (typeof clearTimeout === 'function' ? clearTimeout : null)
  const raf = fn(G, 'requestAnimationFrame')
  const caf = fn(G, 'cancelAnimationFrame')
  const rand = seeded(0x5eed1e)

  // ── surface ──
  let layer = null, canvas = null, ctx = null
  try {
    layer = doc.createElement('div')
    canvas = doc.createElement('canvas')
    ctx = canvas && typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null
  } catch { ctx = null }
  if (!layer || !canvas || !ctx) return inertHandle()
  const attr = (el, k, v) => { try { el.setAttribute(k, v) } catch {} }
  attr(layer, 'aria-hidden', 'true')
  attr(layer, 'inert', '')
  attr(layer, 'data-agent-deck-flight', '')
  attr(canvas, 'aria-hidden', 'true')
  try { layer.inert = true } catch {}
  try {
    Object.assign(layer.style, { position: 'fixed', top: '0', left: '0', right: '0', bottom: '0', pointerEvents: 'none', zIndex: '35', overflow: 'hidden', contain: 'strict', userSelect: 'none' })
    Object.assign(canvas.style, { position: 'absolute', top: '0', left: '0', width: '100%', height: '100%', display: 'block', pointerEvents: 'none' })
  } catch {}
  try {
    layer.appendChild(canvas)
    host.appendChild(layer)
  } catch {
    try { layer.parentNode && layer.parentNode.removeChild(layer) } catch {}
    return inertHandle()
  }

  // ── art ──
  let sprite = null
  try {
    const made = typeof Art.createFlyer === 'function' ? Art.createFlyer(doc, opt.character) : null
    if (made && typeof made.draw === 'function') sprite = made
  } catch { sprite = null }

  // ── environment listeners (every one is tracked for dispose) ──
  const listeners = []
  const listen = (target, type, handler, opts) => {
    if (!target) return
    try {
      if (typeof target.addEventListener === 'function') { target.addEventListener(type, handler, opts || false); listeners.push([target, type, handler, false]) }
      else if (type === 'change' && typeof target.addListener === 'function') { target.addListener(handler); listeners.push([target, type, handler, true]) }
    } catch {}
  }
  let mq = null
  try { mq = typeof G.matchMedia === 'function' ? G.matchMedia('(prefers-reduced-motion: reduce)') : null } catch { mq = null }
  let reduced = !!(mq && mq.matches)
  const isHidden = () => { try { return doc.visibilityState === 'hidden' || doc.hidden === true } catch { return false } }
  let hidden = isHidden()

  // ── state ──
  const t0 = clock()
  let vw = 800, vh = 600, scale = 1, size = SIZES[opt.size], quality = 2, needResize = false
  const st = {
    pose: 'idle', deadline: 0, rest: false, point: null,
    x: 0, y: 0, vx: 0, vy: 0, face: 1, facing: 1, angle: 0,
    path: null, patrol: null, maneuver: null,
    nextBurst: 0, pendingBurst: null, retargetAt: -1e9,
  }
  const particles = [], bolts = [], rings = []
  let keep = [] // keep-out boxes (padded) from avoid(): text the perched or idle flyer must not cover
  let prevBounds = null, bounds = null
  let rafId = 0, timerId = 0, timerDue = 0, lastFrame = 0, hadFrame = false, dirty = true
  let frames = 0, errors = 0, slowEma = 0, budgetFrames = 0, artFailed = false, disposed = false
  let audio = null, master = null, soundsPlayed = 0
  const voices = new Set()
  const lastSound = {}

  function viewport() {
    let w = Number(G.innerWidth), h = Number(G.innerHeight)
    if (!(w > 0) || !(h > 0)) {
      const de = doc.documentElement
      w = (de && de.clientWidth) || 800
      h = (de && de.clientHeight) || 600
    }
    return { w: Math.min(w, 16384), h: Math.min(h, 16384) }
  }
  function applyResize() {
    needResize = false
    const v = viewport()
    vw = v.w; vh = v.h
    size = SIZES[opt.size] * (vw < 560 ? 0.8 : 1)
    const dpr = Number(G.devicePixelRatio) > 0 ? Number(G.devicePixelRatio) : 1
    let s = Math.min(dpr, QUALITY[quality].dpr)
    if (vw * vh * s * s > MAX_PIXELS) s = Math.sqrt(MAX_PIXELS / (vw * vh))
    scale = s
    const w = Math.max(1, Math.round(vw * s)), h = Math.max(1, Math.round(vh * s))
    if (canvas.width !== w) canvas.width = w
    if (canvas.height !== h) canvas.height = h
    prevBounds = null
    // Keep everything that is anchored somewhere inside the new viewport.
    const c = clampPos({ x: st.x, y: st.y }, true); st.x = c.x; st.y = c.y
    if (st.point) st.point = clampPoint(st.point)
    if (st.path) { const e = clampPos({ x: st.path.x1, y: st.path.y1 }, true); st.path.x1 = e.x; st.path.y1 = e.y }
    if (st.patrol) {
      Object.assign(st.patrol, patrolShape(st.patrol))
      if (!(st.patrol.rx > 0)) { st.x = st.patrol.cx; st.y = st.patrol.cy; st.patrol = null }
    }
  }
  // `tuck` allows the edge retreat: the centre may sit near the right edge with part of the figure off screen.
  function clampPos(p, tuck) {
    const m = size * 0.55, mr = tuck ? size * TUCK : m
    return { x: clamp(p.x, Math.min(m, vw / 2), Math.max(vw - mr, vw / 2)), y: clamp(p.y, Math.min(m, vh / 2), Math.max(vh - m, vh / 2)) }
  }
  const clampPoint = p => ({ x: clamp(p.x, 0, vw), y: clamp(p.y, 0, vh) })
  const home = () => clearSpot({ x: vw - size * 0.7 - 12, y: vh * 0.6 })
  function perch(p) {
    const side = p.x > vw * 0.62 ? -1 : 1
    return clearSpot({ x: p.x + side * size * 1.05, y: p.y - size * 0.85 })
  }

  // ── clearance: keep the resting flyer off the newest reply and the composer ──
  function setKeep(rects) {
    const next = []
    for (const r of Array.isArray(rects) ? rects : []) {
      if (next.length >= MAX_KEEP) break
      if (!r || typeof r !== 'object') continue
      const l = Number(r.left), t = Number(r.top)
      const rr = r.right != null ? Number(r.right) : l + Number(r.width)
      const b = r.bottom != null ? Number(r.bottom) : t + Number(r.height)
      if (![l, t, rr, b].every(Number.isFinite) || rr <= l || b <= t) continue
      next.push({ l: l - KEEP_PAD, t: t - KEEP_PAD, r: rr + KEEP_PAD, b: b + KEEP_PAD })
    }
    const same = next.length === keep.length && next.every((k, i) => Math.abs(k.l - keep[i].l) + Math.abs(k.t - keep[i].t) + Math.abs(k.r - keep[i].r) + Math.abs(k.b - keep[i].b) < 2)
    keep = next
    return !same
  }
  // Area (CSS px²) of keep-out boxes under a figure box centred at (x, y) with half-extents hx, hy.
  function covered(x, y, hx, hy) {
    let a = 0
    for (const k of keep) {
      const w = Math.min(x + hx, k.r) - Math.max(x - hx, k.l), h = Math.min(y + hy, k.b) - Math.max(y - hy, k.t)
      if (w > 0 && h > 0) a += w * h
    }
    return a
  }
  // The nearest spot to `want` where the figure (widened by ex, ey for a patrol sweep) covers no keep-out box.
  // When no such spot exists, retreat to the right edge (part of the figure off screen) or take the least cover.
  function clearSpot(want, ex = 0, ey = 0) {
    const w = clampPos(want)
    if (!keep.length) return w
    const hx = size * BODY_W + ex, hy = size * BODY_H + ey
    if (covered(w.x, w.y, hx, hy) <= 0) return w
    let best = w, bestScore = Infinity
    const consider = (x, y, extra) => {
      // Vertical moves count more: in a chat column the free space is beside the text, not above it.
      const score = covered(x, y, hx, hy) * 6 + Math.hypot(x - w.x, (y - w.y) * 1.6) + extra
      if (score < bestScore) { bestScore = score; best = { x, y } }
    }
    for (const k of keep) {
      for (const [x, y] of [[k.r + hx, w.y], [k.l - hx, w.y], [w.x, k.t - hy], [w.x, k.b + hy]]) {
        const c = clampPos({ x: clamp(x, ex, vw - ex), y: clamp(y, ey, vh - ey) })
        consider(c.x, c.y, 0)
      }
    }
    const m = size * 0.55, step = Math.max(10, size * 0.3)
    const x0 = Math.min(m + ex, vw / 2), x1 = Math.max(vw - m - ex, vw / 2)
    const y0 = Math.min(m + ey, vh / 2), y1 = Math.max(vh - m - ey, vh / 2)
    const xt = Math.max(vw - size * TUCK - ex, vw / 2)
    for (let y = y0; y <= y1 + 0.01; y += step) {
      for (let x = x0; x <= x1 + 0.01; x += step) consider(x, y, 0)
      consider(xt, y, size * 0.8)
    }
    return best
  }
  // New keep-out boxes: move the flyer (or its destination, or its patrol) only if it now covers one.
  function refit(t) {
    // A send is a short action in place; the patrol that follows is fitted clear of the new boxes.
    if (!keep.length || st.pose === 'send') return false
    const hx = size * BODY_W, hy = size * BODY_H
    if (st.path) {
      const P = st.path
      if (covered(P.x1, P.y1, hx, hy) <= 0) return false
      flyTo(clearSpot({ x: P.x1, y: P.y1 }), t)
      return true
    }
    if (st.patrol) {
      const P = st.patrol
      if (covered(P.cx, P.cy, hx + P.rx, hy + P.ry / 2) <= 0) return false
      const shape = patrolShape({ cx: P.cx, cy: P.cy })
      const dur = flyTo({ x: shape.cx, y: shape.cy }, t)
      st.patrol = shape.rx > 0 && !reduced ? { ...shape, t0: t + dur, period: P.period } : null
      return true
    }
    if (covered(st.x, st.y, hx, hy) <= 0) return false
    flyTo(clearSpot({ x: st.x, y: st.y }), t)
    return true
  }
  function cleanPoint(point) {
    if (!point || typeof point !== 'object') return null
    const x = Number(point.x), y = Number(point.y)
    return Number.isFinite(x) && Number.isFinite(y) ? clampPoint({ x, y }) : null
  }

  // ── motion ──
  function flyTo(target, t) {
    const dx = target.x - st.x, dy = target.y - st.y, d = Math.hypot(dx, dy)
    if (reduced || d < 1) { st.x = target.x; st.y = target.y; st.path = null; return 0 }
    const dur = clamp(d / act.speed, 280, 1300)
    // Bow the curve upward, and blend in current velocity so retargets stay smooth.
    let nx = -dy / d, ny = dx / d
    if (ny > 0) { nx = -nx; ny = -ny }
    const arc = clamp(d * 0.28, 20, 180)
    let cx = (st.x + target.x) / 2 + nx * arc, cy = (st.y + target.y) / 2 + ny * arc
    if (Math.hypot(st.vx, st.vy) > 0.05) { cx = (cx + st.x + st.vx * dur * 0.33) / 2; cy = (cy + st.y + st.vy * dur * 0.33) / 2 }
    cx = clamp(cx, -size, vw + size); cy = clamp(cy, -size, vh + size)
    st.path = { x0: st.x, y0: st.y, cx, cy, x1: target.x, y1: target.y, t0: t, dur }
    return dur
  }
  function snapPath() {
    if (st.path) { st.x = st.path.x1; st.y = st.path.y1; st.path = null }
  }
  function patrolShape(c) {
    const narrow = vw < 560
    const rx = Math.min(vw * (narrow ? 0.18 : 0.22), size * 2.2), ry = Math.min(vh * 0.1, size * 0.9)
    const cc = clampPos({ x: clamp(c.cx, rx + size * 0.6, vw - rx - size * 0.6), y: clamp(c.cy, ry + size * 0.6, vh - ry - size * 0.6) })
    if (!keep.length) return { cx: cc.x, cy: cc.y, rx, ry }
    // Keep the whole sweep clear: try the full loop, then a half loop, then a plain hover.
    for (const k of [1, 0.5, 0]) {
      const spot = clearSpot({ x: cc.x, y: cc.y }, rx * k, (ry * k) / 2)
      if (k === 0 || covered(spot.x, spot.y, size * BODY_W + rx * k, size * BODY_H + (ry * k) / 2) <= 0) return { cx: spot.x, cy: spot.y, rx: rx * k, ry: ry * k }
    }
    return { cx: cc.x, cy: cc.y, rx, ry }
  }
  function enterPatrol(p, t) {
    setPose('thinking', t)
    const base = p ? { cx: p.x, cy: p.y - size * 1.6 } : { cx: vw * 0.5, cy: vh * 0.55 }
    const shape = patrolShape(base)
    const dur = flyTo({ x: shape.cx, y: shape.cy }, t)
    st.patrol = reduced || !(shape.rx > 0) ? null : { ...shape, t0: t + dur, period: 5200 / (act.speed / 0.8) }
    st.deadline = t + HOLD.thinking
  }
  function toIdle(t, goHome, p) {
    setPose('idle', t)
    const dur = p ? flyTo(perch(p), t) : goHome ? flyTo(home(), t) : 0
    st.deadline = t + dur + IDLE_ANIM_MS
  }
  function setPose(pose, t) {
    if (st.pose === 'stream' && pose !== 'stream') st.pendingBurst = null
    st.pose = pose
    st.rest = false
    st.patrol = null
    st.maneuver = null
    st.deadline = 0
    void t
  }

  // ── effects ──
  // The wrist emitter (art units 44,-4) for a figure drawn at (x, y) rotated by a.
  function emitterAt(x, y, a) {
    const s = size / 100, lx = 44 * st.face * s, ly = -4 * s
    return { x: x + lx * Math.cos(a) - ly * Math.sin(a), y: y + lx * Math.sin(a) + ly * Math.cos(a) }
  }
  const emitter = () => emitterAt(st.x, st.y, st.angle)
  function fire(p, t, strength, color) {
    if (reduced || hidden || !p) return
    const e = emitter()
    const d = Math.hypot(p.x - e.x, p.y - e.y)
    const lift = clamp(d * 0.18, 8, 70)
    if (bolts.length >= MAX_BOLTS) bolts.shift()
    // Travel slow enough to be seen (several frames even at 15fps), then an afterglow that retracts and fades.
    bolts.push({ x0: e.x, y0: e.y, cx: (e.x + p.x) / 2, cy: Math.min(e.y, p.y) - lift, lift, x1: p.x, y1: p.y, t0: t, dur: clamp(d / 1.25, 200, 420), fade: Math.round(280 * strength * strength), hit: false, strength, color })
  }
  function impact(x, y, strength, palette) {
    if (reduced || hidden) return
    if (rings.length >= MAX_RINGS) rings.shift()
    rings.push({ x, y, t0: lastFrame, dur: 420, r: size * 0.42 * strength, color: palette[0] })
    const cap = Math.max(4, Math.round(act.cap * QUALITY[quality].particles))
    const n = Math.min(cap, Math.max(1, Math.round(act.sparks * strength * QUALITY[quality].particles)))
    while (particles.length + n > cap) particles.shift()
    for (let i = 0; i < n; i++) {
      const a = rand() * Math.PI * 2, v = 0.08 + rand() * 0.27
      const life = 280 + rand() * 370
      particles.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 0.05, life, max: life, color: palette[i % palette.length] })
    }
  }
  function puff(x, y, n, palette, t) {
    if (reduced || hidden) return
    const cap = Math.max(4, Math.round(act.cap * QUALITY[quality].particles))
    n = Math.min(n, cap)
    while (particles.length + n > cap) particles.shift()
    for (let i = 0; i < n; i++) {
      const life = 380 + rand() * 420
      particles.push({ x: x + (rand() - 0.5) * size * 0.3, y, vx: (rand() - 0.5) * 0.06, vy: -0.04 - rand() * 0.06, life, max: life, color: palette[i % palette.length] })
    }
    void t
  }
  // Still far from where it is flying: stream bursts wait, so they never streak across the page mid-flight.
  const enRoute = () => !!(st.path && Math.hypot(st.path.x1 - st.x, st.path.y1 - st.y) > size * 1.5)
  function burst(p, t) {
    st.pendingBurst = null
    st.nextBurst = t + act.burstMs
    if (!p) return
    fire(p, t, 0.45, COLOR.teal)
    sound('tick', t)
  }

  // ── sound (optional, quiet, synthesized, lazily created) ──
  function sound(kind, t) {
    if (!opt.sound || disposed || hidden) return
    if (t - (lastSound[kind] ?? -1e9) < SOUND_GAP[kind]) return
    if (voices.size >= MAX_VOICES) return
    lastSound[kind] = t
    try {
      if (!audio) {
        const AC = G.AudioContext || G.webkitAudioContext
        if (typeof AC !== 'function') { opt.sound = false; return }
        audio = new AC()
        master = audio.createGain()
        master.gain.value = 0.05
        master.connect(audio.destination)
      }
      if (audio.state === 'suspended' && typeof audio.resume === 'function') {
        const r = audio.resume()
        if (r && typeof r.catch === 'function') r.catch(() => {})
      }
      const now = Number(audio.currentTime) || 0
      for (const n of SOUNDS[kind]) {
        const osc = audio.createOscillator(), g = audio.createGain()
        const at = now + n.at
        osc.type = n.type
        osc.frequency.setValueAtTime(n.f0, at)
        if (n.f1 !== n.f0) osc.frequency.exponentialRampToValueAtTime(n.f1, at + n.dur)
        g.gain.setValueAtTime(0.0001, at)
        g.gain.linearRampToValueAtTime(n.peak, at + 0.01)
        g.gain.exponentialRampToValueAtTime(0.0001, at + n.dur)
        osc.connect(g)
        g.connect(master)
        osc.onended = () => { voices.delete(osc); try { g.disconnect() } catch {} }
        voices.add(osc)
        osc.start(at)
        osc.stop(at + n.dur + 0.02)
      }
      soundsPlayed++
    } catch {}
  }

  // ── cues ──
  function cue(pose, point) {
    if (disposed) return
    try {
      if (!POSES.includes(pose)) return
      if (needResize) applyResize()
      const t = clock()
      const p = cleanPoint(point)
      if (handle(pose, p, t)) { dirty = true; kick() }
    } catch {}
  }
  function handle(pose, p, t) {
    const moved = (a, b, d) => !a || !b || Math.hypot(a.x - b.x, a.y - b.y) > d
    switch (pose) {
      case 'idle':
        toIdle(t, true, p)
        return true
      case 'typing':
        if (st.pose === 'typing' && (!p || (st.point && !moved(p, st.point, 24)))) { st.deadline = t + HOLD.typing; return false }
        setPose('typing', t)
        if (p) { st.point = p; flyTo(perch(p), t) }
        st.deadline = t + HOLD.typing
        return true
      case 'send': {
        const target = p || st.point
        setPose('send', t)
        st.point = target
        snapPathIfLong(t)
        if (target) st.facing = target.x >= st.x ? 1 : -1
        st.maneuver = { kind: 'recoil', t0: t, dur: 220 }
        fire(target, t, 1, COLOR.amber)
        sound('send', t)
        st.deadline = t + HOLD.send
        return true
      }
      case 'thinking':
        if (st.pose === 'thinking' && (!p || (st.point && !moved(p, st.point, size * 0.8)))) return false
        if (p) st.point = p
        enterPatrol(p || st.point, t)
        return true
      case 'stream': {
        const target = p || st.point
        let changed = false
        if (st.pose !== 'stream') {
          setPose('stream', t)
          st.point = target
          if (target) flyTo(perch(target), t)
          st.retargetAt = t
          changed = true
        } else if (target && moved(target, st.point, size * 0.5) && t - st.retargetAt > 300) {
          st.point = target
          flyTo(perch(target), t)
          st.retargetAt = t
          changed = true
        } else if (target) {
          st.point = target
        }
        st.deadline = t + HOLD.stream
        if (reduced) return changed
        if (t >= st.nextBurst && !enRoute()) burst(target, t)
        else st.pendingBurst = target || st.pendingBurst
        return true
      }
      case 'complete':
        setPose('complete', t)
        if (p) st.point = p
        st.maneuver = { kind: act.finale, t0: t, dur: 1100 }
        sound('complete', t)
        st.deadline = t + HOLD.complete
        return true
      case 'error':
        setPose('error', t)
        if (p) st.point = p
        st.maneuver = { kind: 'shake', t0: t, dur: 700 }
        puff(st.x, st.y + size * 0.1, Math.round(act.sparks * 0.8), [COLOR.err, COLOR.smoke, COLOR.ember], t)
        sound('error', t)
        st.deadline = t + HOLD.error
        return true
    }
    return false
  }
  // Keep-out boxes (viewport CSS px: left/top/right/bottom or width/height) the resting flyer must not cover,
  // e.g. the newest reply and the composer. Replaces the previous set; an empty list clears it.
  function avoid(rects) {
    if (disposed) return
    try {
      if (needResize) applyResize()
      if (!setKeep(rects)) return
      if (refit(clock())) { dirty = true; kick() }
    } catch {}
  }
  function snapPathIfLong(t) {
    // A send interrupts any approach: finish where the flyer already is heading if almost there.
    if (st.path && (t - st.path.t0) / st.path.dur > 0.8) snapPath()
  }
  function advanceState(t) {
    for (let i = 0; i < 4 && st.deadline && t >= st.deadline; i++) {
      const at = st.deadline
      switch (st.pose) {
        case 'send': enterPatrol(st.point, at); break
        case 'typing': toIdle(at, false); break
        case 'idle': st.deadline = 0; st.rest = true; break
        default: toIdle(at, true)
      }
    }
  }

  // ── scheduling: ~30fps when moving, 15fps perched, 8fps idle, nothing at rest/hidden/reduced ──
  function animating() {
    return !!(st.path || st.patrol || st.maneuver || particles.length || bolts.length || rings.length || st.pendingBurst)
  }
  function nextInterval() {
    if (dirty) return MOVING_MS
    if (reduced) return st.deadline ? Math.max(0, st.deadline - lastFrame) : Infinity
    if (animating()) return MOVING_MS
    if (st.pose === 'idle') return st.rest ? Infinity : IDLE_MS
    return HOVER_MS
  }
  function cancelScheduled() {
    if (rafId && caf) { try { caf(rafId) } catch {} }
    rafId = 0
    if (timerId && clearT) { try { clearT(timerId) } catch {} }
    timerId = 0
  }
  function requestFrame(t) {
    if (raf) { try { rafId = raf(tick); return } catch { rafId = 0 } }
    if (setT) { timerDue = t + 16; timerId = setT(() => { timerId = 0; tick() }, 16) }
  }
  function kick() {
    if (disposed || hidden || rafId) return
    const t = clock()
    const iv = nextInterval()
    if (!Number.isFinite(iv)) { cancelScheduled(); return }
    const due = hadFrame ? lastFrame + iv : t
    if (timerId) {
      if (timerDue <= due + 1) return
      try { clearT(timerId) } catch {}
      timerId = 0
    }
    const wait = due - t
    if (wait > 24 && setT) { timerDue = due; timerId = setT(() => { timerId = 0; requestFrame(clock()) }, wait - 12) }
    else requestFrame(t)
  }
  function tick() {
    rafId = 0
    if (disposed || hidden) return
    const t = clock()
    const iv = nextInterval()
    if (!Number.isFinite(iv)) return
    if (hadFrame && t < lastFrame + iv - EARLY_MS) { kick(); return }
    frame(t)
    kick()
  }
  function frame(t) {
    // Motion integrates at most 50 ms per frame (no jumps after a stall); effect lifetimes use real time
    // (up to 250 ms per frame) so sparks still fade on schedule when the renderer runs slowly.
    const elapsed = hadFrame ? clamp(t - lastFrame, 0, 250) : 16
    const dt = Math.min(elapsed, 50)
    hadFrame = true
    lastFrame = t
    dirty = false
    frames++
    try {
      if (needResize) applyResize()
      advanceState(t)
      step(t, dt, elapsed)
      const b = clock()
      render(t)
      budget(clock() - b)
      errors = 0
    } catch {
      if (++errors >= 3) dispose()
    }
  }
  function budget(ms) {
    if (!(ms >= 0) || !animating()) return
    slowEma = slowEma ? slowEma * 0.8 + ms * 0.2 : ms
    budgetFrames++
    if (slowEma > BUDGET_MS && budgetFrames > 20 && quality > 0) {
      quality--
      budgetFrames = 0
      slowEma = 0
      needResize = true
      const cap = Math.max(4, Math.round(act.cap * QUALITY[quality].particles))
      if (particles.length > cap) particles.splice(0, particles.length - cap)
    }
  }

  // ── simulation ──
  function step(t, dt, elapsed = dt) {
    const px = st.x, py = st.y
    if (st.path) {
      const p = (t - st.path.t0) / st.path.dur
      if (p >= 1) snapPath()
      else {
        const e = ease(clamp(p, 0, 1)), u = 1 - e, P = st.path
        st.x = u * u * P.x0 + 2 * u * e * P.cx + e * e * P.x1
        st.y = u * u * P.y0 + 2 * u * e * P.cy + e * e * P.y1
      }
    } else if (st.patrol && t >= st.patrol.t0) {
      const P = st.patrol, ph = ((t - P.t0) / P.period) * Math.PI * 2
      st.x = P.cx + P.rx * Math.sin(ph)
      st.y = P.cy + (P.ry * Math.sin(2 * ph)) / 2
    }
    if (dt > 0) { st.vx = (st.x - px) / dt; st.vy = (st.y - py) / dt }
    const speed = Math.hypot(st.vx, st.vy)
    const hop = st.path && Math.hypot(st.path.x1 - st.path.x0, st.path.y1 - st.path.y0) < size * 2.5
    if (st.point && (st.pose === 'send' || ((st.pose === 'stream' || st.pose === 'typing') && (!st.path || hop)))) {
      // Face the target for a shot and through short perch hops, so the figure does not flip back and forth.
      const dx = st.point.x - st.x
      if (Math.abs(dx) > 4) st.facing = dx > 0 ? 1 : -1
    } else if (Math.abs(st.vx) > 0.03) st.facing = st.vx > 0 ? 1 : -1
    else if (st.point && (st.pose === 'typing' || st.pose === 'stream' || st.pose === 'send')) {
      const dx = st.point.x - st.x
      if (Math.abs(dx) > 4) st.facing = dx > 0 ? 1 : -1
    }
    st.face += (st.facing - st.face) * Math.min(1, dt / 70)
    if (Math.abs(st.face) < 0.08) st.face = st.facing * 0.08 // never fully edge-on
    const fs = st.face >= 0 ? 1 : -1
    const want = clamp(st.vy * 0.9, -0.45, 0.45) * fs
    st.angle += (want - st.angle) * Math.min(1, dt / 140)

    for (let i = bolts.length - 1; i >= 0; i--) {
      const b = bolts[i], age = t - b.t0
      if (!b.hit && age >= b.dur) {
        b.hit = true
        impact(b.x1, b.y1, b.strength, b.color === COLOR.amber ? [COLOR.hot, COLOR.amber, COLOR.teal] : [COLOR.teal, COLOR.hot])
      }
      if (age >= b.dur + b.fade) bolts.splice(i, 1)
    }
    for (let i = particles.length - 1; i >= 0; i--) {
      const q = particles[i]
      q.life -= elapsed
      if (q.life <= 0) { particles.splice(i, 1); continue }
      q.x += q.vx * dt
      q.y += q.vy * dt
      q.vy += 0.00035 * dt
      const drag = 1 - Math.min(0.5, 0.0022 * dt)
      q.vx *= drag
      q.vy *= drag
    }
    for (let i = rings.length - 1; i >= 0; i--) if (t - rings[i].t0 >= rings[i].dur) rings.splice(i, 1)
    if (act.trail && quality > 0 && speed > 0.25 && !reduced) {
      const cap = Math.max(4, Math.round(act.cap * QUALITY[quality].particles))
      if (particles.length < cap) {
        const life = 220 + rand() * 160
        particles.push({ x: st.x - fs * size * 0.38, y: st.y + size * 0.05, vx: -st.vx * 0.15, vy: 0.02, life, max: life, color: COLOR.ember })
      }
    }
    if (st.pendingBurst && t >= st.nextBurst && !enRoute()) burst(st.pendingBurst, t)
    const m = st.maneuver
    if (m && t - m.t0 >= m.dur) {
      if (m.kind === 'roll' || m.kind === 'loop') impact(st.x, st.y, 0.8, [COLOR.teal, COLOR.amber, COLOR.hot])
      st.maneuver = null
    }
    if (reduced) { st.maneuver = null; st.patrol = null; snapPath() }
  }

  // ── rendering (dirty-rect clears; one canvas) ──
  function grow(x, y, r) {
    if (!bounds) bounds = { x0: x - r, y0: y - r, x1: x + r, y1: y + r }
    else {
      if (x - r < bounds.x0) bounds.x0 = x - r
      if (y - r < bounds.y0) bounds.y0 = y - r
      if (x + r > bounds.x1) bounds.x1 = x + r
      if (y + r > bounds.y1) bounds.y1 = y + r
    }
  }
  function render(t) {
    ctx.setTransform(scale, 0, 0, scale, 0, 0)
    if (prevBounds) ctx.clearRect(prevBounds.x0 - 4, prevBounds.y0 - 4, prevBounds.x1 - prevBounds.x0 + 8, prevBounds.y1 - prevBounds.y0 + 8)
    bounds = null
    // flyer placement with hover bob and maneuver offsets
    const fs = st.face >= 0 ? 1 : -1
    let amp = reduced || st.pose === 'error' ? 0 : act.bob
    if (st.pose === 'idle' && st.deadline) amp *= clamp((st.deadline - t) / 1000, 0, 1)
    else if (st.pose === 'idle') amp = 0
    const bx = st.x + Math.sin(t * 0.0021) * amp * 0.4, by = st.y + Math.sin(t * 0.0045) * amp
    let x = bx, y = by, rot = st.angle
    const m = st.maneuver
    const s = size / 100
    if (m && !reduced) {
      const p = clamp((t - m.t0) / m.dur, 0, 1)
      // Roll and loop leave two fading afterimages so the maneuver reads even in a single frame.
      if ((m.kind === 'roll' || m.kind === 'loop') && sprite && !artFailed) {
        for (const [lag, alpha] of [[0.2, 0.18], [0.1, 0.36]]) {
          if (p - lag <= 0 || p >= 1) continue
          const o = maneuverAt(m, p - lag, t, fs)
          const g = clampPos({ x: bx + o.dx, y: by + o.dy }, true)
          ctx.save()
          ctx.translate(g.x, g.y)
          ctx.rotate(rot + o.dr)
          ctx.scale(st.face * s, s)
          try { sprite.draw(ctx, st.pose, t - t0, alpha) } catch { artFailed = true }
          ctx.restore()
          grow(g.x, g.y, size * 0.85)
        }
      }
      const o = maneuverAt(m, p, t, fs)
      x += o.dx; y += o.dy; rot += o.dr
      // Swoosh: two arcs sweeping around the figure in the spin direction, so a single frame reads as a spin.
      if ((m.kind === 'roll' || m.kind === 'loop') && p > 0.04 && p < 0.96) {
        const k = Math.sin(Math.PI * p), r = size * 0.62, a0 = rot + (m.kind === 'loop' ? -fs : fs) * -0.3
        const dir = m.kind === 'loop' ? -fs : fs
        ctx.globalCompositeOperation = 'lighter'
        ctx.lineCap = 'round'
        for (const [rr, w, alpha, col, span] of [[r, 3, 0.55, COLOR.teal, 2.4], [r * 0.8, 1.6, 0.4, COLOR.amber, 1.6]]) {
          ctx.globalAlpha = alpha * k
          ctx.strokeStyle = col
          ctx.lineWidth = w
          ctx.beginPath()
          ctx.arc(x, y, rr, a0 - dir * span, a0, dir < 0)
          ctx.stroke()
        }
        ctx.globalCompositeOperation = 'source-over'
        ctx.globalAlpha = 1
        grow(x, y, r + 4)
      }
    }
    const c = clampPos({ x, y }, true); x = c.x; y = c.y
    const em = emitterAt(x, y, rot)

    ctx.globalCompositeOperation = 'lighter'
    for (const r of rings) {
      const p = clamp((t - r.t0) / r.dur, 0, 1), rad = r.r * (0.3 + p)
      if (p < 0.3) {
        ctx.globalAlpha = (1 - p / 0.3) * 0.55
        ctx.fillStyle = COLOR.hot
        ctx.beginPath()
        ctx.arc(r.x, r.y, rad * 0.6, 0, Math.PI * 2)
        ctx.fill()
      }
      ctx.globalAlpha = (1 - p) * 0.8
      ctx.strokeStyle = r.color
      ctx.lineWidth = 2.5
      ctx.beginPath()
      ctx.arc(r.x, r.y, rad, 0, Math.PI * 2)
      ctx.stroke()
      grow(r.x, r.y, rad + 3)
    }
    for (const b of bolts) {
      if (!b.hit) { // a travelling bolt stays attached to the drawn hand
        b.x0 = em.x; b.y0 = em.y
        b.cx = (em.x + b.x1) / 2; b.cy = Math.min(em.y, b.y1) - b.lift
      }
      drawBolt(b, t)
    }
    if (reduced && st.point && (st.pose === 'send' || st.pose === 'stream')) {
      ctx.globalAlpha = 0.55
      ctx.strokeStyle = st.pose === 'send' ? COLOR.amber : COLOR.teal
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.arc(st.point.x, st.point.y, size * 0.18, 0, Math.PI * 2)
      ctx.stroke()
      grow(st.point.x, st.point.y, size * 0.18 + 2)
    }
    ctx.globalCompositeOperation = 'source-over'
    ctx.globalAlpha = 1

    ctx.save()
    ctx.translate(x, y)
    ctx.rotate(rot)
    ctx.scale(st.face * s, s)
    const pose = st.pose
    if (sprite && !artFailed) {
      try { sprite.draw(ctx, pose, t - t0) } catch { artFailed = true }
    }
    if (!sprite || artFailed) drawFallback(pose)
    ctx.restore()
    ctx.globalAlpha = 1
    ctx.globalCompositeOperation = 'source-over'
    grow(x, y, size * 0.85)

    if (particles.length) {
      ctx.globalCompositeOperation = 'lighter'
      ctx.lineWidth = 1.6
      ctx.lineCap = 'round'
      for (const color of [COLOR.hot, COLOR.amber, COLOR.teal, COLOR.err, COLOR.ember, COLOR.smoke]) {
        for (let band = 0; band < 3; band++) {
          let any = false
          for (const q of particles) {
            if (q.color !== color) continue
            const f = q.life / q.max
            if ((f > 0.66 ? 2 : f > 0.33 ? 1 : 0) !== band) continue
            if (!any) { ctx.beginPath(); any = true }
            const tx = q.x - q.vx * 18, ty = q.y - q.vy * 18
            ctx.moveTo(q.x, q.y)
            ctx.lineTo(tx, ty)
            // Both ends: fast sparks have tails longer than the clear margin, which used to leave stale dashes.
            grow(q.x, q.y, 4)
            grow(tx, ty, 4)
          }
          if (any) { ctx.globalAlpha = 0.3 + band * 0.33; ctx.strokeStyle = color; ctx.stroke() }
        }
      }
      ctx.globalAlpha = 1
      ctx.globalCompositeOperation = 'source-over'
    }
    prevBounds = bounds
  }
  // A bolt: muzzle flash, a bright head with a long glowing body while it travels, then the body retracts
  // into the target and fades (strength scales width and afterglow; stream bursts stay lighter than a send).
  function drawBolt(b, t) {
    const age = t - b.t0, p = clamp(age / b.dur, 0, 1), k = b.strength
    const after = age > b.dur ? clamp((age - b.dur) / Math.max(1, b.fade), 0, 1) : 0
    const at = u => { const v = 1 - u; return { x: v * v * b.x0 + 2 * v * u * b.cx + u * u * b.x1, y: v * v * b.y0 + 2 * v * u * b.cy + u * u * b.y1 } }
    // A full-strength shot stays connected to the hand for most of the way, so any single frame reads as a shot;
    // light stream bursts are short darts.
    const head = p, tail = after > 0 ? after : Math.max(0, p - (0.25 + 0.55 * k * k))
    if (head - tail > 0.001) {
      for (const [w, a, col] of [[3 + 8 * k, 0.2, b.color], [1 + 3.5 * k, 0.6, b.color], [1 + 1.2 * k, 0.95, COLOR.hot]]) {
        ctx.globalAlpha = a * (1 - after)
        ctx.strokeStyle = col
        ctx.lineWidth = w
        ctx.beginPath()
        for (let i = 0; i <= 8; i++) {
          const q = at(tail + ((head - tail) * i) / 8)
          if (i === 0) ctx.moveTo(q.x, q.y)
          else ctx.lineTo(q.x, q.y)
          grow(q.x, q.y, w + 2)
        }
        ctx.stroke()
      }
    }
    ctx.fillStyle = COLOR.hot
    if (p < 1) {
      const q = at(head)
      ctx.globalAlpha = 0.9
      ctx.beginPath()
      ctx.arc(q.x, q.y, 1.5 + 2.5 * k, 0, Math.PI * 2)
      ctx.fill()
      grow(q.x, q.y, 6 + 3 * k)
    }
    if (age < 160) {
      const f = 1 - age / 160, r = (3 + 7 * k) * (0.6 + 0.4 * f)
      ctx.globalAlpha = 0.75 * f
      ctx.beginPath()
      ctx.arc(b.x0, b.y0, r, 0, Math.PI * 2)
      ctx.fill()
      grow(b.x0, b.y0, r + 2)
    }
  }
  function maneuverAt(m, p, t, fs) {
    const e = ease(p)
    if (m.kind === 'roll') return { dx: fs * Math.sin(Math.PI * p) * size * 0.25, dy: -Math.sin(Math.PI * p) * size * 0.6, dr: 2 * Math.PI * p * p * (3 - 2 * p) * fs }
    if (m.kind === 'loop') { const r = size * 0.9; return { dx: Math.sin(2 * Math.PI * e) * r * fs, dy: -(1 - Math.cos(2 * Math.PI * e)) * r, dr: -2 * Math.PI * e * fs } }
    if (m.kind === 'hop') return { dx: 0, dy: -Math.sin(Math.PI * p) * size * 0.3, dr: 0 }
    if (m.kind === 'recoil') return { dx: -fs * Math.sin(Math.PI * p) * size * 0.12, dy: 0, dr: 0 }
    if (m.kind === 'shake') return { dx: Math.sin(t * 0.09) * (1 - p) * size * 0.08, dy: Math.sin(Math.PI * p) * size * 0.18, dr: 0 }
    return { dx: 0, dy: 0, dr: 0 }
  }
  function drawFallback(pose) {
    // Minimal stand-in when the art module is missing or fails: graphite body, turquoise visor, amber thruster.
    ctx.globalAlpha = 1
    ctx.fillStyle = '#3a4048'
    ctx.beginPath()
    ctx.ellipse ? ctx.ellipse(0, 0, 30, 16, 0, 0, Math.PI * 2) : ctx.arc(0, 0, 22, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = pose === 'error' ? COLOR.err : COLOR.teal
    ctx.beginPath()
    ctx.arc(18, -6, 6, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = COLOR.amber
    ctx.beginPath()
    ctx.arc(-32, 4, 4, 0, Math.PI * 2)
    ctx.fill()
  }

  // ── environment reactions ──
  const onResize = () => { needResize = true; dirty = true; kick() }
  const onVisibility = () => {
    const h = isHidden()
    if (h === hidden) return
    hidden = h
    if (h) {
      cancelScheduled()
      particles.length = 0; bolts.length = 0; rings.length = 0
      st.pendingBurst = null
      snapPath()
      if (audio && typeof audio.suspend === 'function') { try { const r = audio.suspend(); if (r && r.catch) r.catch(() => {}) } catch {} }
    } else {
      dirty = true
      kick()
    }
  }
  const onMotion = () => {
    reduced = !!(mq && mq.matches)
    if (reduced) { particles.length = 0; bolts.length = 0; rings.length = 0; st.pendingBurst = null; st.patrol = null; st.maneuver = null; snapPath() }
    dirty = true
    kick()
  }
  listen(G.addEventListener ? G : null, 'resize', onResize, { passive: true })
  listen(doc, 'visibilitychange', onVisibility)
  listen(mq, 'change', onMotion)

  function dispose() {
    if (disposed) return
    disposed = true
    cancelScheduled()
    for (const [target, type, handler, legacy] of listeners) {
      try { legacy ? target.removeListener(handler) : target.removeEventListener(type, handler, false) } catch {}
    }
    listeners.length = 0
    particles.length = 0; bolts.length = 0; rings.length = 0
    st.path = null; st.patrol = null; st.maneuver = null; st.pendingBurst = null
    keep = []
    try { sprite && typeof sprite.dispose === 'function' && sprite.dispose() } catch {}
    sprite = null
    for (const v of voices) { try { v.onended = null; v.stop(0) } catch {} }
    voices.clear()
    if (audio) {
      try { master && master.disconnect() } catch {}
      try { const r = audio.close(); if (r && typeof r.catch === 'function') r.catch(() => {}) } catch {}
    }
    audio = null; master = null
    try { canvas.width = 0; canvas.height = 0 } catch {}
    try { if (layer.parentNode) layer.parentNode.removeChild(layer) } catch {}
    ctx = null; mq = null; prevBounds = null
  }

  function inspect() {
    return {
      inert: false, disposed, pose: st.pose, rest: st.rest, x: st.x, y: st.y, face: st.face,
      flying: !!st.path, patrolling: !!st.patrol, maneuver: st.maneuver ? st.maneuver.kind : null,
      particles: particles.length, bolts: bolts.length, rings: rings.length,
      particleCap: Math.max(4, Math.round(act.cap * QUALITY[quality].particles)),
      quality, scale, size, viewport: { w: vw, h: vh }, frames, reduced, hidden,
      scheduled: !!(rafId || timerId), listeners: listeners.length,
      artFailed: artFailed || !sprite, sounds: soundsPlayed, voices: voices.size, audio: !!audio,
      keepOut: keep.length, covered: covered(st.x, st.y, size * BODY_W, size * BODY_H),
      target: st.path ? { x: st.path.x1, y: st.path.y1 } : st.patrol ? { x: st.patrol.cx, y: st.patrol.cy } : { x: st.x, y: st.y },
      options: { ...opt },
    }
  }

  // ── enter idle on creation ──
  applyResize()
  const startAt = home()
  st.x = startAt.x; st.y = startAt.y
  st.deadline = t0 + IDLE_ANIM_MS
  if (!hidden) frame(t0)
  kick()

  const handle_ = { cue, avoid, dispose }
  Object.defineProperty(handle_, 'inspect', { value: inspect })
  return handle_
}
