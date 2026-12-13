// Flight engine tests: deterministic fake DOM, fake clock and stub art (never the real art module).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { redirect } from './redirect.mjs'

// ── stub art: resolve './flyer.mjs' from src/flight.mjs to an in-memory module ──
const STUB_ART = `
export function createFlyer(doc, character) {
  const rec = { character, draws: [], disposed: false }
  ;(globalThis.__flyerStub ||= []).push(rec)
  if (globalThis.__flyerThrowOnCreate) throw new Error('art create failed')
  return {
    draw(ctx, pose, time, alpha) {
      if (rec.disposed) throw new Error('draw after dispose')
      rec.draws.push({ pose, time, alpha, at: ctx.__lastTranslate ? { ...ctx.__lastTranslate } : null, scale: ctx.__lastScale ? [...ctx.__lastScale] : null })
      if (globalThis.__flyerSlowMs) globalThis.__flyerAdvance(globalThis.__flyerSlowMs)
      if (globalThis.__flyerThrowOnDraw) throw new Error('art draw failed')
    },
    dispose() { rec.disposed = true },
  }
}`
const STUB_URL = 'data:text/javascript;base64,' + Buffer.from(STUB_ART).toString('base64')
redirect([{ specifier: './flyer.mjs', parent: '/src/flight.mjs', url: STUB_URL }])
const { createFlight } = await import('../src/flight.mjs')

// ── fake environment ──
function makeEnv(cfg = {}) {
  let now = 1000
  let nextId = 1
  const timers = new Map() // id -> {at, fn}
  const rafs = new Map() // id -> fn
  const winListeners = new Map(), docListeners = new Map()
  const addL = map => (type, fn) => { if (!map.has(type)) map.set(type, new Set()); map.get(type).add(fn) }
  const remL = map => (type, fn) => { map.get(type)?.delete(fn) }
  const countL = map => [...map.values()].reduce((n, s) => n + s.size, 0)

  function makeCtx() {
    const calls = { total: 0 }
    const target = { __lastTranslate: null, __lastScale: null, __calls: calls, __drawn: [], __stale: [] }
    return new Proxy(target, {
      get(t, k) {
        if (k in t) return t[k]
        if (typeof k === 'symbol') return undefined
        return (...args) => {
          calls.total++
          calls[k] = (calls[k] || 0) + 1
          if (k === 'translate') t.__lastTranslate = { x: args[0], y: args[1] }
          if (k === 'scale') t.__lastScale = args
          if (k === 'clearRect') {
            (t.__clears ||= []).push(args)
            // Every point drawn since the previous clear must lie inside this one, or it stays on screen.
            const [x, y, w, h] = args
            // (with half the stroke width plus a pixel of antialiasing around each point).
            for (const [px, py, m] of t.__drawn) if (px - m < x || px + m > x + w || py - m < y || py + m > y + h) t.__stale.push([px, py])
            t.__drawn = []
          }
          const m = (Number(t.lineWidth) || 1) / 2 + 1
          if (k === 'moveTo' || k === 'lineTo') t.__drawn.push([args[0], args[1], m])
          if (k === 'arc') t.__drawn.push([args[0] - args[2], args[1] - args[2], m], [args[0] + args[2], args[1] + args[2], m])
          if (k === 'createRadialGradient' || k === 'createLinearGradient') return { addColorStop() {} }
          return undefined
        }
      },
      set(t, k, v) { t[k] = v; return true },
    })
  }
  class El {
    constructor(tag) { this.tagName = tag.toUpperCase(); this.children = []; this.parentNode = null; this.style = {}; this.attrs = {} }
    setAttribute(k, v) { this.attrs[k] = String(v) }
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null }
    appendChild(c) { c.parentNode = this; this.children.push(c); return c }
    removeChild(c) { this.children = this.children.filter(x => x !== c); c.parentNode = null; return c }
    get textContent() { return this.children.map(c => c.textContent).join('') }
    getContext(kind) {
      if (this.tagName !== 'CANVAS' || cfg.noContext) return null
      assert.equal(kind, '2d')
      return (this.ctx ||= makeCtx())
    }
  }
  const audio = { created: [], }
  class FakeParam { setValueAtTime() {} linearRampToValueAtTime() {} exponentialRampToValueAtTime() {} }
  class FakeNode { constructor() { this.gain = new FakeParam(); this.frequency = new FakeParam(); this.connected = false } connect() { this.connected = true } disconnect() { this.connected = false } }
  class FakeAudioContext {
    constructor() { this.state = 'running'; this.currentTime = 0; this.closed = false; this.oscs = []; this.destination = {}; audio.created.push(this) }
    createGain() { const g = new FakeNode(); g.gain.value = 1; return g }
    createOscillator() { const o = new FakeNode(); o.started = false; o.stopped = false; o.start = () => { o.started = true }; o.stop = () => { o.stopped = true }; this.oscs.push(o); return o }
    resume() { this.state = 'running'; return Promise.resolve() }
    suspend() { this.state = 'suspended'; return Promise.resolve() }
    close() { this.closed = true; this.state = 'closed'; return Promise.resolve() }
  }
  const mq = {
    matches: !!cfg.reduced,
    listeners: new Set(),
    addEventListener(type, fn) { if (type === 'change') this.listeners.add(fn) },
    removeEventListener(type, fn) { if (type === 'change') this.listeners.delete(fn) },
  }
  const win = {
    innerWidth: cfg.width ?? 1280,
    innerHeight: cfg.height ?? 800,
    devicePixelRatio: cfg.dpr ?? 2,
    performance: { now: () => now },
    setTimeout: (fn, ms) => { const id = nextId++; timers.set(id, { at: now + Math.max(0, ms || 0), fn }); return id },
    clearTimeout: id => { timers.delete(id) },
    addEventListener: addL(winListeners),
    removeEventListener: remL(winListeners),
  }
  if (!cfg.noRaf) {
    win.requestAnimationFrame = fn => { const id = nextId++; rafs.set(id, fn); return id }
    win.cancelAnimationFrame = id => { rafs.delete(id) }
  }
  if (!cfg.noMatchMedia) win.matchMedia = q => { assert.equal(q, '(prefers-reduced-motion: reduce)'); return mq }
  if (cfg.audio) win.AudioContext = FakeAudioContext
  const body = new El('body')
  const doc = {
    defaultView: win,
    body,
    documentElement: new El('html'),
    visibilityState: 'visible',
    hidden: false,
    createElement: tag => new El(tag),
    addEventListener: addL(docListeners),
    removeEventListener: remL(docListeners),
  }
  let frameTicks = 0
  // Advance the clock, firing timers in order and rAF callbacks on a 60Hz vsync grid.
  function advance(ms) {
    const end = now + ms
    const V = 1000 / 60
    for (;;) {
      const nextVsync = (Math.floor(now / V + 1e-9) + 1) * V
      const horizon = Math.min(nextVsync, end)
      let nextTimer = null
      for (const [id, t] of timers) if (t.at <= horizon && (!nextTimer || t.at < nextTimer[1].at)) nextTimer = [id, t]
      if (nextTimer) { now = Math.max(now, nextTimer[1].at); timers.delete(nextTimer[0]); nextTimer[1].fn(); continue }
      if (nextVsync > end) break
      now = nextVsync
      const due = [...rafs]
      rafs.clear()
      for (const [, fn] of due) { frameTicks++; fn(now) }
    }
    now = end
  }
  globalThis.__flyerAdvance = ms => { now += ms }
  return {
    win, doc, body, mq, audio,
    advance,
    get now() { return now },
    pending: () => ({ timers: timers.size, rafs: rafs.size }),
    listenerCount: () => countL(winListeners) + countL(docListeners) + mq.listeners.size,
    setHidden(h) { doc.visibilityState = h ? 'hidden' : 'visible'; doc.hidden = h; for (const fn of docListeners.get('visibilitychange') || []) fn() },
    setReduced(r) { mq.matches = r; for (const fn of mq.listeners) fn() },
    resize(w, h) { win.innerWidth = w; win.innerHeight = h; for (const fn of winListeners.get('resize') || []) fn() },
    ticks: () => frameTicks,
  }
}

function setup(cfg = {}, options = {}) {
  globalThis.__flyerStub = []
  globalThis.__flyerSlowMs = 0
  globalThis.__flyerThrowOnCreate = !!cfg.throwOnCreate
  globalThis.__flyerThrowOnDraw = false
  const env = makeEnv(cfg)
  const flight = createFlight(env.doc, options)
  const art = globalThis.__flyerStub[0]
  return { env, flight, art, layer: env.body.children[0] }
}
// Frames drawn by the engine during `ms` (each frame draws the flyer exactly once).
function framesDuring(env, flight, ms) {
  const a = flight.inspect().frames
  env.advance(ms)
  return flight.inspect().frames - a
}
function assertClean(env, flight, art) {
  assert.equal(env.body.children.length, 0, 'layer removed')
  assert.deepEqual(env.pending(), { timers: 0, rafs: 0 }, 'no scheduled work')
  assert.equal(env.listenerCount(), 0, 'no listeners left')
  const s = flight.inspect()
  assert.equal(s.disposed, true)
  assert.equal(s.particles + s.bolts + s.rings, 0)
  assert.equal(s.scheduled, false)
  if (art) assert.equal(art.disposed, true, 'art disposed')
}

// ── tests ──
test('creation: one click-through aria-hidden layer, no text, enters idle and draws', () => {
  const { env, flight, art, layer } = setup()
  assert.equal(env.body.children.length, 1)
  assert.equal(layer.getAttribute('aria-hidden'), 'true')
  assert.equal(layer.getAttribute('inert'), '')
  assert.equal(layer.inert, true)
  assert.equal(layer.style.pointerEvents, 'none')
  assert.equal(layer.style.position, 'fixed')
  assert.equal(layer.getAttribute('tabindex'), null)
  assert.equal(layer.children.length, 1)
  const canvas = layer.children[0]
  assert.equal(canvas.tagName, 'CANVAS')
  assert.equal(canvas.style.pointerEvents, 'none')
  assert.equal(canvas.getAttribute('tabindex'), null)
  assert.equal(layer.textContent, '')
  assert.equal(flight.inspect().pose, 'idle')
  assert.ok(art.draws.length >= 1)
  assert.equal(art.draws[0].pose, 'idle')
  assert.deepEqual(Object.keys(flight).sort(), ['avoid', 'cue', 'dispose'])
  flight.dispose()
})

test('options normalize to defaults; character and size reach the art', () => {
  const a = setup({}, { character: 'nope', size: 'huge', activity: 'wild', sound: 'yes' })
  assert.deepEqual(a.flight.inspect().options, { character: 'kestrel', size: 'medium', activity: 'normal', sound: false })
  assert.equal(a.art.character, 'kestrel')
  a.flight.dispose()
  const b = setup({}, { character: 'aurora', size: 'large', activity: 'cinematic', sound: true })
  assert.deepEqual(b.flight.inspect().options, { character: 'aurora', size: 'large', activity: 'cinematic', sound: true })
  assert.equal(b.art.character, 'aurora')
  const large = Math.abs(b.art.draws[0].scale[0])
  b.flight.dispose()
  const c = setup({}, { size: 'small' })
  const small = Math.abs(c.art.draws[0].scale[0])
  assert.ok(large > small, `large ${large} > small ${small}`)
  assert.equal(Math.abs(c.art.draws[0].scale[1]), 0.56)
  c.flight.dispose()
})

test('missing APIs degrade gracefully', () => {
  for (const doc of [null, undefined, {}, { createElement: () => ({}) }, { createElement: 1, body: {} }]) {
    const f = createFlight(doc, {})
    assert.doesNotThrow(() => { f.cue('send', { x: 1, y: 2 }); f.dispose(); f.dispose() })
  }
  // No 2D context: nothing left behind.
  const nc = makeEnv({ noContext: true })
  const f1 = createFlight(nc.doc, {})
  assert.equal(nc.body.children.length, 0)
  assert.equal(nc.listenerCount(), 0)
  f1.cue('typing', { x: 10, y: 10 }); f1.dispose()
  // No rAF / matchMedia / defaultView: still animates on timers and disposes cleanly.
  const nr = makeEnv({ noRaf: true, noMatchMedia: true })
  globalThis.__flyerStub = []
  const f2 = createFlight(nr.doc, {})
  f2.cue('send', { x: 400, y: 500 })
  const n = framesDuring(nr, f2, 1000)
  assert.ok(n >= 20 && n <= 32, `timer-driven frames ${n}`)
  f2.dispose()
  assertClean(nr, f2, globalThis.__flyerStub[0])
  const nv = makeEnv()
  nv.doc.defaultView = null
  const f3 = createFlight(nv.doc, {})
  assert.doesNotThrow(() => { f3.cue('stream', { x: 50, y: 50 }); f3.dispose() })
  assert.equal(nv.body.children.length, 0)
})

test('art failures fall back to a built-in silhouette without throwing', () => {
  const a = setup({ throwOnCreate: true })
  assert.equal(a.flight.inspect().artFailed, true)
  a.flight.cue('send', { x: 300, y: 300 })
  assert.doesNotThrow(() => a.env.advance(500))
  assert.ok(a.flight.inspect().frames > 3)
  a.flight.dispose()
  const b = setup()
  globalThis.__flyerThrowOnDraw = true
  b.flight.cue('typing', { x: 300, y: 300 })
  assert.doesNotThrow(() => b.env.advance(300))
  globalThis.__flyerThrowOnDraw = false
  const s = b.flight.inspect()
  assert.equal(s.artFailed, true)
  assert.equal(s.disposed, false, 'a broken sprite does not take the engine down')
  const draws = b.art.draws.length
  b.env.advance(300)
  assert.equal(b.art.draws.length, draws, 'broken sprite is not retried every frame')
  b.flight.dispose()
})

test('typing: curved approach at ~30fps, then perches beside the point', () => {
  const { env, flight, art } = setup()
  env.advance(100)
  const start = { x: flight.inspect().x, y: flight.inspect().y }
  const point = { x: 300, y: 700 }
  flight.cue('typing', point)
  assert.equal(flight.inspect().flying, true)
  const before = art.draws.length
  const n = framesDuring(env, flight, 1000)
  assert.ok(n >= 26 && n <= 31, `moving frames/s ${n}`)
  env.advance(400)
  const path = art.draws.slice(before).map(d => d.at)
  const end = path.at(-1)
  // Arrived near (not on top of) the point.
  const s = flight.inspect()
  assert.equal(s.flying, false)
  const d = Math.hypot(s.x - point.x, s.y - point.y)
  assert.ok(d > 40 && d < 160, `perch distance ${d}`)
  assert.ok(s.y < point.y, 'perches above the composer point')
  // Curved: the farthest sample from the straight chord deviates meaningfully.
  const cx = end.x - start.x, cy = end.y - start.y, len = Math.hypot(cx, cy)
  const dev = Math.max(...path.map(p => Math.abs((p.x - start.x) * cy - (p.y - start.y) * cx) / len))
  assert.ok(dev > 20, `curve deviation ${dev}`)
  // Keystroke storm at the same spot does not retarget or add frames beyond hover rate.
  for (let i = 0; i < 30; i++) { flight.cue('typing', { x: 302, y: 701 }); env.advance(30) }
  assert.equal(flight.inspect().flying, false)
  const hover = framesDuring(env, flight, 1000)
  assert.ok(hover <= 16, `hover frames/s ${hover}`)
  assert.ok(art.draws.slice(-3).every(x => x.pose === 'typing'))
  flight.dispose()
})

test('idle is low-rate and then fully at rest with no scheduled work', () => {
  const { env, flight } = setup()
  const idle = framesDuring(env, flight, 1000)
  assert.ok(idle >= 6 && idle <= 9, `idle frames/s ${idle}`)
  env.advance(6000)
  const s = flight.inspect()
  assert.equal(s.rest, true)
  assert.equal(s.scheduled, false)
  assert.deepEqual(env.pending(), { timers: 0, rafs: 0 })
  const ticks = env.ticks()
  assert.equal(framesDuring(env, flight, 5000), 0)
  assert.equal(env.ticks(), ticks, 'no rAF wakeups at rest')
  flight.dispose()
})

test('send: blast to the point, impact sparks fade, then patrol (thinking)', () => {
  const { env, flight, art } = setup()
  flight.cue('send', { x: 640, y: 720 })
  let s = flight.inspect()
  assert.equal(s.pose, 'send')
  assert.equal(s.bolts, 1)
  env.advance(450)
  s = flight.inspect()
  assert.ok(s.particles > 0, 'impact sparks once the bolt lands')
  env.advance(400)
  s = flight.inspect()
  assert.equal(s.bolts, 0, 'bolt afterglow gone')
  assert.equal(s.pose, 'thinking')
  assert.equal(s.patrolling, true)
  env.advance(1500)
  assert.equal(flight.inspect().particles, 0, 'sparks faded')
  const a = { x: flight.inspect().x, y: flight.inspect().y }
  env.advance(800)
  const b = flight.inspect()
  assert.ok(Math.hypot(b.x - a.x, b.y - a.y) > 10, 'patrol keeps moving')
  assert.ok(art.draws.some(d => d.pose === 'send') && art.draws.at(-1).pose === 'thinking')
  // Patrol has a ceiling: it gives up and goes home.
  env.advance(125000)
  assert.equal(flight.inspect().pose, 'idle')
  flight.dispose()
})

test('stream: bursts are throttled, particles stay bounded per activity', () => {
  for (const [activity, burstMs] of [['subtle', 900], ['normal', 450], ['cinematic', 260]]) {
    const { env, flight } = setup({}, { activity })
    flight.cue('send', { x: 640, y: 720 })
    env.advance(800)
    let bolts = 0, maxParticles = 0
    const cap = flight.inspect().particleCap
    const t0 = env.now
    for (let i = 0; i < 300; i++) { // 300 deltas in 3s
      const before = flight.inspect().bolts
      flight.cue('stream', { x: 500 + (i % 7), y: 300 + Math.floor(i / 60) * 18 })
      if (flight.inspect().bolts > before) bolts++
      env.advance(10)
      maxParticles = Math.max(maxParticles, flight.inspect().particles)
    }
    const elapsed = env.now - t0
    const allowed = Math.ceil(elapsed / burstMs) + 1
    assert.ok(bolts >= 2 && bolts <= allowed, `${activity}: ${bolts} bursts in ${elapsed}ms (max ${allowed})`)
    assert.ok(maxParticles <= cap, `${activity}: particles ${maxParticles} <= ${cap}`)
    assert.ok(flight.inspect().bolts <= 6)
    flight.dispose()
  }
})

test('particle pool saturates at its cap and never exceeds it', () => {
  const { env, flight } = setup({}, { activity: 'subtle' })
  const cap = flight.inspect().particleCap
  let max = 0
  // Six bolts in flight at once (the bolt cap) land almost together: 6 impacts x 6 sparks > cap 24.
  for (let i = 0; i < 6; i++) { flight.cue('send', { x: 300 + i * 60, y: 300 + i * 20 }); env.advance(10) }
  assert.equal(flight.inspect().bolts, 6)
  for (let i = 0; i < 40; i++) {
    env.advance(20)
    max = Math.max(max, flight.inspect().particles)
    assert.ok(flight.inspect().particles <= cap, `particles ${flight.inspect().particles} <= ${cap}`)
  }
  assert.equal(max, cap, 'pool actually saturated')
  flight.dispose()
})

test('complete: maneuver then idle home; error: shake then idle', () => {
  const { env, flight, art } = setup({}, { activity: 'cinematic' })
  flight.cue('stream', { x: 400, y: 300 })
  env.advance(600)
  flight.cue('complete', null)
  assert.equal(flight.inspect().maneuver, 'loop')
  env.advance(1150)
  assert.equal(flight.inspect().maneuver, null)
  env.advance(400)
  let s = flight.inspect()
  assert.equal(s.pose, 'idle')
  env.advance(1500)
  s = flight.inspect()
  assert.ok(s.x > s.viewport.w * 0.8, 'returned home (right side), off the reading area')
  assert.ok(art.draws.some(d => d.pose === 'complete'))
  flight.cue('error', { x: 400, y: 300 })
  assert.equal(flight.inspect().maneuver, 'shake')
  assert.ok(flight.inspect().particles > 0, 'error smoke')
  env.advance(1500)
  assert.equal(flight.inspect().pose, 'idle')
  assert.ok(art.draws.some(d => d.pose === 'error'))
  flight.dispose()
})

test('invalid cues are ignored; points are clamped into the viewport', () => {
  const { env, flight } = setup({ width: 800, height: 600 })
  const frames = flight.inspect().frames
  assert.doesNotThrow(() => {
    flight.cue('dance', { x: 1, y: 1 })
    flight.cue(undefined)
    flight.cue({}, null)
  })
  assert.equal(flight.inspect().pose, 'idle')
  assert.equal(flight.inspect().frames, frames)
  flight.cue('typing', { x: NaN, y: 3 })
  assert.equal(flight.inspect().pose, 'typing')
  flight.cue('typing', { x: -5000, y: 99999 })
  env.advance(2000)
  const s = flight.inspect()
  assert.ok(s.x >= 0 && s.x <= 800 && s.y >= 0 && s.y <= 600, `clamped ${s.x},${s.y}`)
  flight.dispose()
})

test('hidden page pauses all work and drops stale effects; visible resumes', () => {
  const { env, flight } = setup()
  flight.cue('send', { x: 600, y: 600 })
  env.advance(300)
  env.setHidden(true)
  let s = flight.inspect()
  assert.equal(s.hidden, true)
  assert.equal(s.scheduled, false)
  assert.equal(s.particles + s.bolts + s.rings, 0)
  assert.deepEqual(env.pending(), { timers: 0, rafs: 0 })
  const ticks = env.ticks()
  flight.cue('stream', { x: 500, y: 300 })
  assert.equal(framesDuring(env, flight, 3000), 0)
  assert.equal(env.ticks(), ticks)
  assert.equal(flight.inspect().bolts, 0, 'no effects spawned while hidden')
  env.setHidden(false)
  assert.ok(framesDuring(env, flight, 500) > 5)
  flight.dispose()
  assertClean(env, flight)
})

test('reduced motion: no particles or flight paths, frames only on change', () => {
  const { env, flight, art } = setup({ reduced: true })
  flight.cue('typing', { x: 300, y: 700 })
  let s = flight.inspect()
  assert.equal(s.reduced, true)
  assert.equal(s.flying, false, 'jumps instead of flying')
  env.advance(50)
  const placed = { x: flight.inspect().x, y: flight.inspect().y }
  flight.cue('send', { x: 640, y: 720 })
  env.advance(100)
  for (let i = 0; i < 100; i++) { flight.cue('stream', { x: 400, y: 300 }); env.advance(10) }
  s = flight.inspect()
  assert.equal(s.particles + s.bolts + s.rings, 0)
  assert.equal(s.patrolling, false)
  const n = framesDuring(env, flight, 2000)
  assert.ok(n <= 2, `reduced frames in 2s: ${n}`)
  assert.ok(art.draws.some(d => d.pose === 'stream'), 'state still signalled by pose')
  assert.ok(placed.y < 700)
  // Live switch back to full motion.
  env.setReduced(false)
  flight.cue('send', { x: 640, y: 720 })
  assert.equal(flight.inspect().bolts, 1)
  env.setReduced(true)
  assert.equal(flight.inspect().bolts, 0)
  flight.dispose()
  assertClean(env, flight, art)
})

test('surface is bounded: DPR capped at 2, backing store under 4M pixels', () => {
  const a = setup({ width: 1200, height: 800, dpr: 3 })
  const c = a.layer.children[0]
  assert.equal(a.flight.inspect().scale, 2)
  assert.equal(c.width, 2400)
  a.flight.dispose()
  const b = setup({ width: 6000, height: 3400, dpr: 3 })
  const cb = b.layer.children[0]
  assert.ok(cb.width * cb.height <= 4000000 * 1.001, `${cb.width}x${cb.height}`)
  b.flight.dispose()
})

test('clears only dirty regions, never the whole canvas on every frame', () => {
  const { env, flight, layer } = setup({ width: 1600, height: 1000, dpr: 1 })
  flight.cue('send', { x: 800, y: 900 })
  env.advance(1000)
  const clears = layer.children[0].ctx.__clears
  assert.ok(clears.length > 10)
  const full = clears.filter(([, , w, h]) => w * h >= 1600 * 1000 * 0.9).length
  assert.equal(full, 0)
  flight.dispose()
})

test('responsive: resize reclamps the flyer and narrow viewports shrink it', () => {
  const { env, flight, layer } = setup({ width: 1400, height: 900, dpr: 1 })
  flight.cue('typing', { x: 1300, y: 850 })
  env.advance(1500)
  const wide = flight.inspect().size
  env.resize(420, 700)
  env.advance(100)
  const s = flight.inspect()
  assert.deepEqual(s.viewport, { w: 420, h: 700 })
  assert.equal(layer.children[0].width, 420)
  assert.ok(s.size < wide, 'narrow shrinks sprite')
  assert.ok(s.x >= 0 && s.x <= 420 && s.y >= 0 && s.y <= 700, `in view ${s.x},${s.y}`)
  flight.cue('thinking', { x: 200, y: 600 })
  env.advance(3000)
  const p = flight.inspect()
  assert.ok(p.x - s.size * 0.5 >= 0 && p.x + s.size * 0.5 <= 420, `patrol stays inside narrow view ${p.x}`)
  flight.dispose()
})

test('frame budget: slow frames lower quality (DPR and particle cap)', () => {
  const { env, flight, layer } = setup({ dpr: 2 }, { activity: 'cinematic' })
  const cap0 = flight.inspect().particleCap
  globalThis.__flyerSlowMs = 14
  flight.cue('thinking', { x: 600, y: 600 })
  env.advance(3000)
  globalThis.__flyerSlowMs = 0
  const s = flight.inspect()
  assert.ok(s.quality < 2, `quality ${s.quality}`)
  assert.ok(s.particleCap < cap0)
  assert.ok(s.scale < 2)
  assert.ok(layer.children[0].width < 1280 * 2)
  flight.dispose()
})

test('sound: off by default, lazy and quiet when on, closed on dispose', () => {
  const off = setup({ audio: true })
  off.flight.cue('send', { x: 300, y: 300 })
  off.flight.cue('complete', null)
  assert.equal(off.env.audio.created.length, 0)
  off.flight.dispose()

  const on = setup({ audio: true }, { sound: true })
  assert.equal(on.env.audio.created.length, 0, 'no AudioContext before an effect')
  on.flight.cue('send', { x: 300, y: 300 })
  const ac = on.env.audio.created[0]
  assert.ok(ac)
  for (let i = 0; i < 50; i++) { on.flight.cue('stream', { x: 300, y: 200 }); on.env.advance(20) }
  assert.ok(ac.oscs.length <= 1 + 3, `stream ticks throttled: ${ac.oscs.length} oscillators`)
  on.flight.dispose()
  assert.equal(ac.closed, true)
  assert.ok(ac.oscs.every(o => o.stopped))

  const none = setup({}, { sound: true }) // no AudioContext available
  assert.doesNotThrow(() => { none.flight.cue('send', { x: 1, y: 1 }); none.flight.cue('error', null) })
  none.flight.dispose()
})

test('dispose: immediate, complete and idempotent, even mid-effect', () => {
  const { env, flight, art, layer } = setup({ audio: true }, { sound: true, activity: 'cinematic' })
  flight.cue('send', { x: 640, y: 700 })
  env.advance(300)
  flight.cue('stream', { x: 500, y: 300 })
  env.advance(50)
  assert.ok(flight.inspect().particles + flight.inspect().bolts > 0)
  assert.ok(env.listenerCount() >= 3)
  flight.dispose()
  assertClean(env, flight, art)
  assert.equal(layer.parentNode, null)
  assert.equal(layer.children[0].width, 0, 'backing store released')
  assert.equal(env.audio.created[0].closed, true)
  const draws = art.draws.length
  flight.cue('send', { x: 1, y: 1 })
  flight.dispose()
  env.advance(2000)
  env.resize(500, 500)
  env.setHidden(true); env.setHidden(false)
  env.setReduced(true)
  assert.equal(art.draws.length, draws, 'nothing draws after dispose')
  assertClean(env, flight, art)
})

test('recreate cycles leave nothing behind', () => {
  const env = makeEnv({ audio: true })
  globalThis.__flyerStub = []
  for (const [i, character] of ['kestrel', 'aurora', 'kestrel', 'aurora'].entries()) {
    const f = createFlight(env.doc, { character, sound: true, size: ['small', 'medium', 'large'][i % 3] })
    f.cue('send', { x: 400, y: 400 })
    env.advance(200)
    assert.equal(env.body.children.length, 1)
    f.dispose()
  }
  assert.equal(env.body.children.length, 0)
  assert.deepEqual(env.pending(), { timers: 0, rafs: 0 })
  assert.equal(env.listenerCount(), 0)
  assert.ok(globalThis.__flyerStub.every(r => r.disposed))
  assert.ok(env.audio.created.every(a => a.closed))
})

// ── clearance: the resting flyer keeps off the newest reply and the composer ──
const boxOf = (s, k = 1) => ({ l: s.x - s.size * 0.46 * k, r: s.x + s.size * 0.46 * k, t: s.y - s.size * 0.48 * k, b: s.y + s.size * 0.48 * k })
const hits = (a, r) => Math.min(a.r, r.right) > Math.max(a.l, r.left) && Math.min(a.b, r.bottom) > Math.max(a.t, r.top)

test('clearance: perches beside the reply and above the composer, never on them', () => {
  const { env, flight } = setup({ width: 1280, height: 800 })
  const reply = { left: 340, top: 380, right: 980, bottom: 640 }
  const composer = { left: 340, top: 680, right: 1258, bottom: 780 }
  flight.avoid([reply, composer])
  flight.cue('typing', { x: 1060, y: 694 })
  env.advance(1600)
  let s = flight.inspect()
  assert.equal(s.keepOut, 2)
  assert.equal(s.covered, 0, 'typing perch is clear')
  assert.ok(!hits(boxOf(s), reply) && !hits(boxOf(s), composer), `typing perch ${s.x},${s.y}`)
  assert.ok(Math.hypot(s.x - 1060, s.y - 694) < 200, 'still near the composer')
  flight.cue('stream', { x: 700, y: 636 })
  env.advance(1600)
  s = flight.inspect()
  assert.equal(s.covered, 0, 'stream perch is clear')
  assert.ok(s.x - s.size * 0.46 >= reply.right, `beside the reply ${s.x}`)
  flight.cue('complete', { x: 700, y: 636 })
  env.advance(4000)
  s = flight.inspect()
  assert.equal(s.pose, 'idle')
  assert.equal(s.covered, 0, 'idle home is clear')
  flight.dispose()
})

test('clearance: a reply growing under the resting flyer moves it; the same boxes again do nothing', () => {
  const { env, flight } = setup({ width: 1280, height: 800 })
  env.advance(8000)
  let s = flight.inspect()
  assert.equal(s.rest, true)
  const under = { left: s.x - 200, top: s.y - 120, right: s.x + 30, bottom: s.y + 120 }
  flight.avoid([under])
  assert.equal(flight.inspect().flying, true, 'moves off the new box')
  env.advance(1500)
  s = flight.inspect()
  assert.equal(s.covered, 0)
  assert.ok(!hits(boxOf(s), under))
  env.advance(8000)
  const frames = flight.inspect().frames
  flight.avoid([{ ...under }])
  env.advance(1000)
  assert.equal(flight.inspect().frames, frames, 'unchanged boxes cost no frames')
  assert.equal(flight.inspect().flying, false)
  flight.avoid([])
  assert.equal(flight.inspect().keepOut, 0)
  flight.avoid('junk')
  flight.avoid([null, { left: NaN, top: 0, right: 1, bottom: 1 }, { left: 5, top: 5, width: 0, height: 4 }])
  assert.equal(flight.inspect().keepOut, 0, 'invalid boxes are ignored')
  flight.dispose()
  assert.doesNotThrow(() => flight.avoid([under]))
})

test('clearance: narrow view filled by the reply retreats to the right edge', () => {
  const { env, flight } = setup({ width: 420, height: 760 })
  const reply = { left: 36, top: 40, right: 384, bottom: 650 }
  const composer = { left: 22, top: 668, right: 398, bottom: 740 }
  flight.avoid([reply, composer])
  flight.cue('stream', { x: 245, y: 640 })
  env.advance(1600)
  const s = flight.inspect()
  assert.ok(s.x > 420 - s.size * 0.3, `tucked at the right edge ${s.x}`)
  const box = boxOf(s)
  // Most of the figure stays on screen, and it covers at most a sliver of the reply text.
  assert.ok(420 - box.l > s.size * 0.5, 'still visible')
  const over = Math.max(0, Math.min(box.r, reply.right) - Math.max(box.l, reply.left))
  assert.ok(over <= 4, `covers ${over}px of the reply width`)
  flight.dispose()
})

test('clearance: thinking patrol sweeps clear of the keep-out boxes, or hovers clear', () => {
  for (const [w, h] of [[1280, 800], [420, 760]]) {
    const { env, flight } = setup({ width: w, height: h })
    const reply = { left: w * 0.1, top: h * 0.3, right: w * 0.7, bottom: h * 0.8 }
    flight.avoid([reply])
    flight.cue('thinking', { x: w * 0.4, y: h * 0.78 })
    env.advance(1500)
    for (let i = 0; i < 40; i++) {
      env.advance(130)
      const s = flight.inspect()
      assert.ok(!hits(boxOf(s), reply), `${w}: patrol at ${Math.round(s.x)},${Math.round(s.y)} covers the reply`)
    }
    flight.dispose()
  }
})

test('effects: the send bolt stays visible for several frames, then lands and fades; the roll leaves afterimages', () => {
  const { env, flight, art } = setup()
  flight.cue('send', { x: 640, y: 720 })
  env.advance(180)
  assert.equal(flight.inspect().bolts, 1, 'still travelling after 180 ms')
  env.advance(600)
  assert.equal(flight.inspect().bolts, 0)
  env.advance(2000)
  flight.cue('complete', null)
  assert.equal(flight.inspect().maneuver, 'roll')
  const before = art.draws.length
  const frames = framesDuring(env, flight, 900)
  const ghosts = art.draws.slice(before).filter(d => d.alpha > 0 && d.alpha < 1)
  assert.ok(ghosts.length >= frames, `afterimages ${ghosts.length} over ${frames} frames`)
  env.advance(600)
  const after = art.draws.length
  env.advance(500)
  assert.ok(art.draws.slice(after).every(d => d.alpha === undefined), 'no afterimages outside the maneuver')
  flight.dispose()
})

test('effects leave nothing behind: each frame clears everything the previous frame drew', () => {
  const { env, flight, layer } = setup({}, { activity: 'cinematic' })
  const ctx = layer.children[0].getContext('2d')
  flight.cue('typing', { x: 900, y: 720 })
  env.advance(900)
  flight.cue('send', { x: 900, y: 720 })
  env.advance(300)
  for (let i = 0; i < 40; i++) { flight.cue('stream', { x: 300 + i * 9, y: 300 + (i % 5) * 30 }); env.advance(70) }
  flight.cue('complete', { x: 660, y: 440 })
  env.advance(1600)
  flight.cue('error', { x: 660, y: 440 })
  env.advance(4000)
  assert.ok(ctx.__clears.length > 50, 'dirty-rect clears happened')
  assert.deepEqual(ctx.__stale, [], 'points drawn outside the next clear')
  flight.dispose()
})

test('effects fade on schedule even when the renderer runs slowly', () => {
  const { env, flight } = setup()
  flight.cue('send', { x: 640, y: 720 })
  // A renderer managing ~8 frames/s: every frame takes 120 ms.
  globalThis.__flyerSlowMs = 120
  env.advance(600)
  assert.ok(flight.inspect().particles > 0, 'impact sparks')
  const landed = env.now
  env.advance(1000)
  assert.ok(flight.inspect().frames < 40, 'frames really were slow')
  assert.equal(flight.inspect().particles, 0, `sparks gone within their real lifetime (${env.now - landed} ms after landing)`)
  assert.equal(flight.inspect().bolts, 0)
  globalThis.__flyerSlowMs = 0
  flight.dispose()
})

test('send: the shot happens in place, facing the target; the following patrol keeps clear of the new prompt', () => {
  const { env, flight } = setup({ width: 1280, height: 800 })
  flight.cue('typing', { x: 1060, y: 694 })
  env.advance(1600)
  const perch = flight.inspect()
  // Sending puts the new prompt right under the perch (it lands above the composer).
  const prompt = { left: perch.x - 120, top: perch.y - 30, right: 1236, bottom: perch.y + 40 }
  flight.cue('send', { x: 1060, y: 694 })
  flight.avoid([prompt]) // the adapter measures after a send cue
  const sign = Math.sign(flight.inspect().face)
  for (let i = 0; i < 12; i++) {
    env.advance(50)
    const s = flight.inspect()
    assert.equal(s.flying, false, 'no relocation during the shot')
    assert.equal(Math.sign(s.face), sign, 'never turns away mid-shot')
  }
  env.advance(2500)
  const s = flight.inspect()
  assert.equal(s.pose, 'thinking')
  for (let i = 0; i < 30; i++) {
    env.advance(150)
    assert.ok(!hits(boxOf(flight.inspect()), prompt), 'patrol keeps clear of the prompt')
  }
  flight.dispose()
})
