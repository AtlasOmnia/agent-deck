// Animated companion: preferences, pure event guards (src/core.mjs) and the app adapter
// (createCompanion in src/app.mjs) driven through the plugin's own register(ctx).
// The app half runs in Node with in-memory stand-ins for the SDK, React, the DOM and ./flight.mjs
// (module hooks below), so these tests cover the adapter's wiring, not the real Hermes renderer.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { redirect } from './redirect.mjs'
import * as C from '../src/core.mjs'

// ── core: preferences ────────────────────────────────────────────────────────

const DEFAULTS = { enabled: false, character: 'kestrel', size: 'medium', activity: 'normal', sound: false }

test('companion defaults: off, kestrel, medium, normal, no sound', () => {
  assert.deepEqual(C.defaultPrefs(0).companion, DEFAULTS)
  assert.deepEqual(C.defaultCompanion(), DEFAULTS)
  assert.equal(C.companionOptions(C.defaultPrefs(0)), null)
  // Saved prefs from before the companion existed stay off.
  const old = { ...C.defaultPrefs(3) }
  delete old.companion
  assert.deepEqual(C.normalizePrefs(old, 3).companion, DEFAULTS)
  assert.deepEqual(C.normalizePrefs(null, 3).companion, DEFAULTS)
})

test('companion prefs: junk falls back, only true enables, round-trips through storage', () => {
  const junk = C.normalizePrefs({ ...C.defaultPrefs(0), companion: { enabled: 'yes', character: 'falcon', size: 'huge', activity: 2, sound: 1 } }, 0)
  assert.deepEqual(junk.companion, DEFAULTS)
  let p = C.setCompanion(C.defaultPrefs(0), { enabled: true, character: 'aurora', size: 'large', activity: 'cinematic', sound: true })
  const back = C.normalizePrefs(JSON.stringify(p), 0)
  assert.deepEqual(back.companion, { enabled: true, character: 'aurora', size: 'large', activity: 'cinematic', sound: true })
  assert.deepEqual(C.companionOptions(back), { character: 'aurora', size: 'large', activity: 'cinematic', sound: true })
  assert.equal(C.setCompanion(p, { size: 'large' }), p, 'no change keeps the same object')
  assert.equal(C.setCompanion(p, { size: 'giant' }), p, 'an invalid value is ignored')
  const smaller = C.setCompanion(p, { size: 'small' })
  assert.notEqual(C.companionKey(C.companionOptions(smaller)), C.companionKey(C.companionOptions(p)))
  assert.equal(C.companionKey(null), '')
  p = C.setCompanion(p, { enabled: false })
  assert.equal(C.companionOptions(p), null)
  assert.equal(p.companion.character, 'aurora', 'turning off keeps the chosen options')
})

// ── core: event guards ───────────────────────────────────────────────────────

const T = { sessionId: 'rt-1', storedSessionId: 'st-1', connectionId: 'conn-a', profile: 'default', path: '/' }
const ev = (type, extra = {}, payload = {}) => ({ type, session_id: 'rt-1', connectionId: 'conn-a', profile: 'default', payload, ...extra })

test('guards reject malformed, unknown, replayed and session-less events', () => {
  const g = C.flightGuard(T)
  assert.equal(C.flightEvent(null, ev('message.start')).reason, 'inactive')
  assert.equal(C.flightEvent(g, null).reason, 'malformed')
  assert.equal(C.flightEvent(g, { session_id: 'rt-1' }).reason, 'malformed')
  assert.equal(C.flightEvent(g, ev('session.usage')).reason, 'ignored')
  assert.equal(C.flightEvent(g, ev('message.start', { replayed: true })).reason, 'replayed')
  assert.equal(C.flightEvent(g, ev('message.start', { session_id: undefined })).reason, 'no-session')
  assert.equal(C.flightEvent(g, ev('message.start', { session_id: '  ' })).reason, 'no-session')
})

test('guards reject other sessions, routes and non-chat pages', () => {
  const g = C.flightGuard(T)
  assert.equal(C.flightEvent(g, ev('message.delta', { session_id: 'rt-2' })).reason, 'wrong-session')
  assert.equal(C.flightEvent(g, ev('message.delta', { session_id: 'st-1' })).reason, 'wrong-session', 'the stored id is not the runtime id')
  assert.equal(C.flightEvent(g, ev('message.delta', { connectionId: 'conn-b' })).reason, 'wrong-route')
  assert.equal(C.flightEvent(g, ev('message.delta', { profile: 'ops' })).reason, 'wrong-route')
  assert.equal(C.flightEvent(C.flightGuard({ ...T, sessionId: '' }), ev('message.delta')).reason, 'no-target')
  assert.equal(C.flightEvent(C.flightGuard({ ...T, path: '/settings' }), ev('message.delta')).reason, 'no-target')
  // Older hosts send no connection or profile on the envelope: the session match still decides.
  assert.equal(C.flightEvent(g, ev('message.delta', { connectionId: undefined, profile: undefined })).action, 'cue')
})

test('guards drop duplicate or older seq, and turns already finished', () => {
  let g = C.flightGuard(T)
  let r = C.flightEvent(g, ev('message.start', { seq: 10 }, { turn_id: 'a' }), 0)
  assert.equal(r.pose, 'thinking')
  g = r.state
  assert.equal(C.flightEvent(g, ev('message.delta', { seq: 10 }, { turn_id: 'a' }), 1).reason, 'replayed')
  assert.equal(C.flightEvent(g, ev('message.delta', { seq: 9 }, { turn_id: 'a' }), 1).reason, 'replayed')
  r = C.flightEvent(g, ev('message.complete', { seq: 11 }, { turn_id: 'a', status: 'complete' }), 2)
  assert.equal(r.pose, 'complete')
  g = r.state
  assert.equal(C.flightEvent(g, ev('message.delta', { seq: 12 }, { turn_id: 'a' }), 3).reason, 'stale-turn', 'a straggler after completion')
  assert.equal(C.flightEvent(g, ev('message.start', { seq: 1 }, { turn_id: 'a' }), 3).reason, 'stale-turn')
  // After a reconnect the socket may count from 1 again: a new turn's start is accepted.
  r = C.flightEvent(g, ev('message.start', { seq: 1 }, { turn_id: 'b' }), 4)
  assert.equal(r.action, 'cue')
  assert.equal(r.state.lastSeq, 1)
  // A newer turn retires the one in flight, so its late deltas are stale.
  g = C.flightEvent(C.flightGuard(T), ev('message.start', {}, { turn_id: 'x' })).state
  g = C.flightEvent(g, ev('message.delta', {}, { turn_id: 'y' }), 0).state
  assert.equal(C.flightEvent(g, ev('message.delta', {}, { turn_id: 'x' }), 500).reason, 'stale-turn')
})

test('completion statuses and session errors map to poses', () => {
  const g = C.flightEvent(C.flightGuard(T), ev('message.start', {}, { turn_id: 't' })).state
  assert.equal(C.flightEvent(g, ev('message.complete', {}, { turn_id: 't', status: 'error' })).pose, 'error')
  assert.equal(C.flightEvent(g, ev('message.complete', {}, { turn_id: 't', status: 'interrupted' })).pose, 'idle')
  assert.equal(C.flightEvent(g, ev('message.complete', {}, { turn_id: 't' })).pose, 'complete')
  assert.equal(C.flightEvent(g, ev('error', {}, { message: 'x' })).pose, 'error')
  assert.equal(C.flightEvent(g, ev('error')).state.turn, '')
})

test('stream deltas coalesce into one cue per window plus one trailing cue', () => {
  let g = C.flightGuard(T)
  let r = C.flightEvent(g, ev('message.delta', {}, { turn_id: 't' }), 1000, 240)
  assert.equal(r.action, 'cue')
  g = r.state
  const deferred = []
  for (const at of [1010, 1050, 1100, 1200]) {
    r = C.flightEvent(g, ev('message.delta', {}, { turn_id: 't' }), at, 240)
    deferred.push(r.action)
    g = r.state
  }
  assert.deepEqual(deferred, ['defer', 'defer', 'defer', 'defer'])
  assert.equal(r.wait, 40)
  r = C.flightFlush(g, 1240)
  assert.equal(r.pose, 'stream')
  assert.equal(C.flightFlush(r.state, 1300).action, 'drop', 'one trailing cue only')
  // Reasoning during a stream stays a stream; a tool call shows thinking.
  assert.equal(C.flightEvent(r.state, ev('reasoning.delta', {}, { turn_id: 't' }), 1300).reason, 'coalesced')
  assert.equal(C.flightEvent(r.state, ev('tool.start', {}, { turn_id: 't' }), 1300).pose, 'thinking')
  // A stream that ended before the trailing cue fires: nothing.
  g = C.flightEvent(g, ev('message.complete', {}, { turn_id: 't' }), 1230).state
  assert.equal(C.flightFlush(g, 1240).action, 'drop')
})

test('thinking cues once per phase', () => {
  let g = C.flightEvent(C.flightGuard(T), ev('message.start', {}, { turn_id: 't' })).state
  const r = C.flightEvent(g, ev('reasoning.delta', {}, { turn_id: 't' }))
  assert.equal(r.reason, 'coalesced')
  assert.equal(r.state.turn, 't')
})

test('guards never read message text', () => {
  const touched = new Set()
  const payload = new Proxy({ turn_id: 't', text: 'secret', rendered: '<p>secret</p>', status: 'complete' }, { get(o, k) { touched.add(k); return o[k] } })
  for (const type of ['message.start', 'message.delta', 'message.complete', 'reasoning.delta']) C.flightEvent(C.flightGuard(T), ev(type, {}, payload), 0)
  assert.ok(!touched.has('text') && !touched.has('rendered'), `read: ${[...touched].join(',')}`)
})

test('retargeting keeps the guard for the same chat and starts over for another', () => {
  const g = C.flightEvent(C.flightGuard(T), ev('message.start', { seq: 4 }, { turn_id: 't' })).state
  assert.equal(C.retargetFlight(g, { ...T }), g)
  for (const change of [{ sessionId: 'rt-2' }, { storedSessionId: 'st-2' }, { connectionId: 'conn-b' }, { profile: 'ops' }, { path: '/session/abc' }]) {
    const n = C.retargetFlight(g, { ...T, ...change })
    assert.notEqual(n, g)
    assert.equal(n.epoch, g.epoch + 1)
    assert.equal(n.turn, '')
    assert.equal(n.lastSeq, null)
    assert.equal(n.phase, 'idle')
  }
  assert.equal(C.retargetFlight(null, T).epoch, 1)
})

test('typing needs a chat and exactly one composer, is throttled and waits for a reply to finish', () => {
  const g = C.flightGuard(T)
  assert.equal(C.flightTyping(g, { composers: 2 }).reason, 'ambiguous')
  assert.equal(C.flightTyping(g, { composers: 0 }).reason, 'no-anchor')
  assert.equal(C.flightTyping(C.flightGuard({ ...T, sessionId: '', storedSessionId: '' }), { composers: 1 }).reason, 'no-target')
  assert.equal(C.flightTyping(C.flightGuard({ ...T, path: '/profiles' }), { composers: 1 }).reason, 'no-target')
  let r = C.flightTyping(g, { composers: 1, now: 1000 })
  assert.equal(r.pose, 'typing')
  assert.equal(C.flightTyping(r.state, { composers: 1, now: 1100 }).reason, 'coalesced')
  assert.equal(C.flightTyping(r.state, { composers: 1, now: 1000 + C.FLIGHT_TYPING_MS }).action, 'cue')
  const streaming = C.flightEvent(g, ev('message.delta')).state
  assert.equal(C.flightTyping(streaming, { composers: 1, now: 5000 }).reason, 'busy')
})

test('send cues only on the false → true edge of the focused chat', () => {
  const g = C.flightGuard(T)
  assert.equal(C.flightSend(g, { before: false, after: true }).pose, 'send')
  assert.equal(C.flightSend(g, { before: true, after: true }).action, 'drop')
  assert.equal(C.flightSend(g, { before: true, after: false }).action, 'drop')
  assert.equal(C.flightSend(C.flightGuard({ ...T, path: '/settings' }), {}).reason, 'no-target')
})

test('aim: exactly one visible box, else none; clamped to the viewport', () => {
  const view = { width: 1000, height: 800 }
  const box = { left: 100, top: 600, width: 500, height: 80 }
  assert.deepEqual(C.flightPoint([box], 'typing', view), { x: 500, y: 600 })
  assert.deepEqual(C.flightPoint([box], 'stream', view), { x: 400, y: 676 })
  assert.equal(C.flightPoint([], 'stream', view), null, 'missing')
  assert.equal(C.flightPoint([box, box], 'stream', view), null, 'ambiguous')
  assert.equal(C.flightPoint([null], 'stream', view), null)
  assert.equal(C.flightPoint([{ ...box, top: 900 }], 'stream', view), null, 'scrolled away')
  assert.equal(C.flightPoint([{ ...box, width: 0 }], 'stream', view), null, 'collapsed')
  assert.equal(C.flightPoint([box], 'idle', view), null)
  assert.equal(C.flightPoint([box], 'stream', { width: 0, height: 0 }), null)
  assert.deepEqual(C.flightPoint([{ left: 900, top: 790, width: 400, height: 40 }], 'stream', view), { x: 1000, y: 800 })
})

test('keep-out: finite boxes cut to the viewport and the clip, empty ones dropped, at most six', () => {
  const view = { width: 1000, height: 800 }
  assert.deepEqual(C.flightKeepOut([{ left: 10.4, top: 20.6, right: 300, bottom: 400 }], view), [{ left: 10, top: 21, right: 300, bottom: 400 }])
  assert.deepEqual(C.flightKeepOut([{ left: 900, top: 700, width: 300, height: 300 }], view), [{ left: 900, top: 700, right: 1000, bottom: 800 }], 'width/height boxes, cut to the viewport')
  // Messages are cut to the thread's visible area: a reply scrolled half under the composer keeps only its visible part.
  assert.deepEqual(C.flightKeepOut([{ left: 100, top: 500, right: 700, bottom: 1200 }], view, { left: 80, top: 60, right: 980, bottom: 660 }), [{ left: 100, top: 500, right: 700, bottom: 660 }])
  assert.deepEqual(C.flightKeepOut([{ left: 100, top: 700, right: 700, bottom: 900 }], view, { left: 80, top: 60, right: 980, bottom: 660 }), [], 'scrolled out of view')
  assert.deepEqual(C.flightKeepOut([null, {}, { left: NaN, top: 0, right: 5, bottom: 5 }, { left: 5, top: 5, right: 5, bottom: 9 }, 'x'], view), [])
  assert.deepEqual(C.flightKeepOut([{ left: 0, top: 0, right: 10, bottom: 10 }], { width: 0, height: 10 }), [])
  assert.equal(C.flightKeepOut(Array.from({ length: 9 }, (_, i) => ({ left: i, top: i, right: i + 50, bottom: i + 50 })), view).length, 6)
  assert.deepEqual(C.flightKeepOut('nope', view), [])
})

// ── app adapter: register(ctx) with stand-ins ────────────────────────────────

const COMPOSER = '[data-slot="composer-rich-input"]'
const THREAD = '[data-slot="thread"]'
const MARKER = '[data-slot="aui_message-streaming-marker"][data-message-streaming="true"]'
const ROOT = '[data-slot="aui_assistant-message-root"]'
const CONTENT = '[data-slot="aui_assistant-message-content"]'

const js = src => 'data:text/javascript,' + encodeURIComponent(src)
const STUBS = {
  // Read at use time: each test installs its own host.
  '@hermes/plugin-sdk': js('export const host = new Proxy({}, { get: (_, k) => globalThis.__deckTest?.host?.[k] })'),
  // Just enough React to call a component once and read the elements it returns (no effects run).
  react: js('const no = () => {}; export const useEffect = no, useLayoutEffect = no; export const useCallback = f => f; export const useRef = v => ({ current: v ?? null }); export const useState = v => [v, no]; export const useSyncExternalStore = (sub, get) => get()'),
  'react/jsx-runtime': js("export const jsx = (type, props) => ({ type, props }); export const jsxs = jsx; export const Fragment = Symbol('Fragment')"),
  flight: js('export function createFlight(doc, options) { return globalThis.__deckTest.createFlight(doc, options) }')
}
redirect([
  { specifier: './flight.mjs', parent: '/src/app.mjs', url: STUBS.flight },
  ...['@hermes/plugin-sdk', 'react', 'react/jsx-runtime'].map(specifier => ({ specifier, url: STUBS[specifier] }))
])

function atom(value) {
  const subs = new Set()
  return { subs, get: () => value, set(v) { value = v; for (const f of [...subs]) f(v) }, listen(f) { subs.add(f); return () => subs.delete(f) } }
}
function listenerTarget(extra = {}) {
  const listeners = []
  return {
    ...extra,
    listeners,
    addEventListener(type, fn, capture) { listeners.push({ type, fn, capture: Boolean(capture) }) },
    removeEventListener(type, fn, capture) {
      const i = listeners.findIndex(l => l.type === type && l.fn === fn && l.capture === Boolean(capture))
      if (i >= 0) listeners.splice(i, 1)
    },
    dispatch(type, event) { for (const l of [...listeners]) if (l.type === type) l.fn(event) },
    count: type => listeners.filter(l => l.type === type).length
  }
}
const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top })

// A text-bearing node: reading its text is recorded (and must never happen).
function textNode(world, extra) {
  return {
    isConnected: true,
    get textContent() { world.textReads++; return 'private' },
    get innerText() { world.textReads++; return 'private' },
    ...extra
  }
}
function composerNode(world, r) {
  const node = textNode(world, { getBoundingClientRect: () => r })
  node.closest = sel => (sel === COMPOSER ? node : null)
  return node
}
function threadNode(world, { streaming = true, box = rect(80, 200, 600, 300) } = {}) {
  const block = textNode(world, { getBoundingClientRect: () => box })
  const content = textNode(world, { lastElementChild: block, getBoundingClientRect: () => box })
  const root = textNode(world, { querySelector: sel => (sel === CONTENT ? content : null), getBoundingClientRect: () => box })
  const marker = { closest: sel => (sel === ROOT ? root : null) }
  return { querySelectorAll: sel => (sel === MARKER ? (streaming ? [marker] : []) : sel === ROOT ? [root] : []) }
}

function setup() {
  const world = { textReads: 0, flights: [], frames: new Map(), frameSeq: 0, createThrows: false, composers: [], threads: [] }
  const host = {
    state: {
      focusedSessionId: atom('rt-1'),
      focusedStoredSessionId: atom('st-1'),
      connectionId: atom('conn-a'),
      profile: atom('default'),
      awaitingResponse: atom(false),
      gateway: atom('open')
    },
    profileRoutes: async () => [],
    requestProfile: async () => { throw new Error('offline') },
    request: async () => { throw new Error('offline') },
    notify() {}
  }
  world.host = host
  globalThis.window = listenerTarget({ location: { hash: '#/' }, innerWidth: 1200, innerHeight: 800 })
  globalThis.document = listenerTarget({
    documentElement: { dataset: {} },
    head: { appendChild() {} },
    createElement: () => ({ dataset: {}, textContent: '', remove() {} }),
    querySelector: () => null,
    querySelectorAll: sel => (sel === COMPOSER ? world.composers : sel === THREAD ? world.threads : [])
  })
  globalThis.requestAnimationFrame = fn => {
    const id = ++world.frameSeq
    world.frames.set(id, fn)
    return id
  }
  globalThis.cancelAnimationFrame = id => world.frames.delete(id)
  world.flush = () => {
    const due = [...world.frames.values()]
    world.frames.clear()
    for (const fn of due) fn(0)
  }
  world.createFlight = (doc, options) => {
    if (world.createThrows) throw new Error('no canvas')
    assert.equal(doc, globalThis.document)
    const f = { options, cues: [], avoids: [], log: [], disposed: false, cueAfterDispose: 0 }
    f.api = {
      cue(pose, point) { if (f.disposed) f.cueAfterDispose++; f.cues.push([pose, point]); f.log.push('cue') },
      avoid(rects) { f.avoids.push(rects); f.log.push('avoid') },
      dispose() { f.disposed = true }
    }
    world.flights.push(f)
    return f.api
  }
  globalThis.__deckTest = world

  const store = new Map()
  const handlers = new Map()
  const disposers = []
  const regs = []
  const ctx = {
    storage: { get: (k, d) => (store.has(k) ? structuredClone(store.get(k)) : d), set: (k, v) => store.set(k, structuredClone(v)) },
    register(reg) { regs.push(reg); return () => {} },
    onDispose(fn) { disposers.push(fn) },
    onEvent(type, fn) {
      if (!handlers.has(type)) handlers.set(type, new Set())
      handlers.get(type).add(fn)
      return () => handlers.get(type).delete(fn)
    }
  }
  world.store = store
  world.emit = event => { for (const fn of [...(handlers.get(event.type) || [])]) fn(event) }
  world.handlerCount = () => [...handlers.values()].reduce((n, s) => n + s.size, 0)
  world.atomSubs = () => Object.values(host.state).reduce((n, a) => n + a.subs.size, 0)
  world.unload = () => { for (const fn of disposers.splice(0)) fn() }
  world.ctx = ctx
  world.regs = regs
  return world
}

const { default: plugin } = await import('../src/app.mjs')
const sleep = ms => new Promise(r => setTimeout(r, ms))

function start(t, prefsPatch = null, before = null) {
  const w = setup()
  before?.(w)
  if (prefsPatch) w.store.set(C.PREFS_KEY, { ...C.defaultPrefs(0), ...prefsPatch })
  plugin.register(w.ctx)
  t.after(() => w.unload())
  w.model = w.regs.find(r => r.id === 'agents').render().props.m
  w.live = () => w.flights.filter(f => !f.disposed)
  return w
}
const sev = (type, extra = {}, payload = {}) => ({ type, session_id: 'rt-1', connectionId: 'conn-a', profile: 'default', payload, ...extra })

// Calls function components and returns every host element (button, div, ...) in order.
function renderTree(node, out = []) {
  if (node == null || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const n of node) renderTree(n, out)
    return out
  }
  if (typeof node.type === 'function') return renderTree(node.type(node.props || {}), out)
  if (typeof node.type === 'string') out.push(node)
  renderTree(node.props?.children, out)
  return out
}
const textOf = n => (typeof n === 'string' ? n : Array.isArray(n) ? n.map(textOf).join('') : n?.props ? textOf(n.props.children) : '')

test('settings: the view popover has an Animated companion switch, off, with options only while on', t => {
  const w = start(t)
  w.model.setMenu('filter')
  const tree = () => renderTree(w.regs.find(r => r.id === 'agents').render())
  const find = (nodes, fn) => nodes.find(n => fn(n.props || {}, n))
  let nodes = tree()
  const sw = find(nodes, (p, n) => p.role === 'switch' && textOf(n) === 'Animated companion')
  assert.ok(sw, 'switch present')
  assert.equal(sw.type, 'button')
  assert.equal(sw.props.type, 'button', 'a real button: Tab, Enter and Space work')
  assert.equal(sw.props['aria-checked'], false)
  assert.ok(!find(nodes, p => p['aria-label'] === 'Animated companion options'), 'no options while off')
  const popover = find(nodes, p => p['aria-label'] === 'Filter and view')
  assert.ok(renderTree(popover).some(n => n.props?.role === 'switch' && textOf(n) === 'Animated companion'), 'inside the view popover')
  const css = find(nodes, (p, n) => n.type === 'style' && String(p.children).includes('.hgt-filterpop{'))
  assert.match(String(css.props.children), /\.hgt-filterpop\{[^}]*max-height:[^}]*overflow-y:auto/, 'the popover scrolls')

  sw.props.onClick()
  nodes = tree()
  assert.equal(find(nodes, (p, n) => p.role === 'switch' && textOf(n) === 'Animated companion').props['aria-checked'], true)
  assert.ok(find(nodes, p => p.role === 'group' && p['aria-label'] === 'Animated companion options'))
  const checked = label => textOf(find(renderTree(find(nodes, p => p.role === 'radiogroup' && p['aria-label'] === label)), p => p['aria-checked'] === true))
  assert.equal(checked('Companion character'), 'Kestrel')
  assert.equal(checked('Companion size'), 'Medium')
  assert.equal(checked('Companion activity'), 'Normal')
  const sound = find(nodes, (p, n) => p.role === 'switch' && textOf(n) === 'Companion sound')
  assert.equal(sound.props['aria-checked'], false)
  assert.equal(w.flights.length, 1)

  find(nodes, (p, n) => p.role === 'radio' && textOf(n) === 'Aurora').props.onClick()
  sound.props.onClick()
  assert.deepEqual(w.live()[0].options, { character: 'aurora', size: 'medium', activity: 'normal', sound: true })
  assert.deepEqual(w.store.get(C.PREFS_KEY).companion, { enabled: true, character: 'aurora', size: 'medium', activity: 'normal', sound: true })

  find(tree(), p => p.className === 'hgt-link hgt-center').props.onClick()
  nodes = tree()
  assert.equal(find(nodes, (p, n) => p.role === 'switch' && textOf(n) === 'Animated companion').props['aria-checked'], false, 'Reset view turns it off')
  assert.equal(w.live().length, 0)
})

test('adapter: off by default does no animation work and persists off', t => {
  const w = start(t)
  const baseAtoms = w.atomSubs()
  assert.equal(w.store.get(C.PREFS_KEY).companion.enabled, false)
  assert.equal(w.flights.length, 0)
  assert.equal(w.handlerCount(), 0)
  assert.equal(document.count('input'), 0)
  w.emit(sev('message.start'))
  document.dispatch('input', { target: composerNode(w, rect(0, 0, 10, 10)) })
  assert.equal(w.frames.size, 0)
  assert.equal(w.atomSubs(), baseAtoms)
})

test('adapter: enabling creates one flight with the default options and scoped listeners', t => {
  const w = start(t)
  const baseAtoms = w.atomSubs()
  w.model.setCompanion({ enabled: true })
  assert.equal(w.store.get(C.PREFS_KEY).companion.enabled, true, 'persisted')
  assert.equal(w.flights.length, 1)
  assert.deepEqual(w.flights[0].options, { character: 'kestrel', size: 'medium', activity: 'normal', sound: false })
  assert.equal(w.handlerCount(), C.FLIGHT_EVENT_TYPES.length)
  assert.equal(document.count('input'), 1)
  assert.ok(w.atomSubs() > baseAtoms)
  assert.equal(w.flights[0].cues.length, 0, 'the flight enters idle on its own')
})

test('adapter: only the focused session drives the flyer; deltas coalesce; stragglers drop', async t => {
  const w = start(t, { companion: { ...DEFAULTS, enabled: true, activity: 'cinematic' } })
  w.threads = [threadNode(w)]
  const f = w.flights[0]
  w.emit(sev('message.start', { session_id: 'rt-2' }, { turn_id: 'x' }))
  w.emit(sev('message.start', { replayed: true }, { turn_id: 'x' }))
  w.emit(sev('message.start', { session_id: undefined }, { turn_id: 'x' }))
  w.emit(sev('message.start', { connectionId: 'conn-b' }, { turn_id: 'x' }))
  w.flush()
  assert.deepEqual(f.cues, [])
  w.emit(sev('message.start', { seq: 1 }, { turn_id: 'a', text: 'hello' }))
  w.flush()
  assert.deepEqual(f.cues.map(c => c[0]), ['thinking'])
  for (let i = 2; i < 12; i++) w.emit(sev('message.delta', { seq: i }, { turn_id: 'a', text: 'tok' }))
  w.flush()
  assert.deepEqual(f.cues.map(c => c[0]), ['thinking', 'stream'], 'ten deltas, one cue')
  assert.deepEqual(f.cues[1][1], { x: 440, y: 496 }, 'aimed at the streaming reply')
  await sleep(C.FLIGHT_STREAM_MS.cinematic + 40)
  w.flush()
  assert.deepEqual(f.cues.map(c => c[0]), ['thinking', 'stream', 'stream'], 'one trailing cue')
  w.emit(sev('message.complete', { seq: 12 }, { turn_id: 'a', status: 'complete' }))
  w.emit(sev('message.delta', { seq: 13 }, { turn_id: 'a' }))
  w.emit(sev('message.delta', { seq: 5 }, { turn_id: 'b' }))
  w.flush()
  assert.deepEqual(f.cues.map(c => c[0]), ['thinking', 'stream', 'stream', 'complete'])
  assert.equal(w.textReads, 0, 'no message or draft text was read')
})

test('adapter: option changes recreate the flight; unchanged options keep it', t => {
  const w = start(t, { companion: { ...DEFAULTS, enabled: true } })
  w.model.setCompanion({ size: 'large' })
  assert.equal(w.flights.length, 2)
  assert.equal(w.flights[0].disposed, true)
  assert.equal(w.flights[1].options.size, 'large')
  w.model.setCompanion({ size: 'large' })
  w.model.setPref('show', 'new')
  assert.equal(w.flights.length, 2, 'other prefs and no-op edits keep the flight')
  for (const patch of [{ character: 'aurora' }, { activity: 'subtle' }, { sound: true }]) w.model.setCompanion(patch)
  assert.equal(w.flights.length, 5)
  assert.equal(w.live().length, 1)
  assert.deepEqual(w.live()[0].options, { character: 'aurora', size: 'large', activity: 'subtle', sound: true })
})

async function assertNoWork(w, baseAtoms) {
  assert.equal(w.live().length, 0, 'no live flight')
  assert.equal(w.handlerCount(), 0, 'no gateway handlers')
  assert.equal(document.count('input'), 0, 'no input listener')
  assert.equal(w.atomSubs(), baseAtoms, 'no host-state listeners of its own')
  assert.equal(w.frames.size, 0, 'no frame pending')
  await sleep(C.FLIGHT_STREAM_MS.normal + 40)
  w.flush()
  assert.equal(w.flights.reduce((n, f) => n + f.cueAfterDispose, 0), 0, 'nothing reached a disposed flight')
}
function busy(w) {
  w.threads = [threadNode(w)]
  w.emit(sev('message.delta', {}, { turn_id: 'a' }))
  w.flush()
  w.emit(sev('message.delta', {}, { turn_id: 'a' }))
  w.emit(sev('message.complete', {}, { turn_id: 'z' }))
  assert.ok(w.frames.size > 0, 'a frame is pending')
}

test('adapter: disabling leaves zero animation work', async t => {
  const w = start(t)
  const baseAtoms = w.atomSubs()
  w.model.setCompanion({ enabled: true })
  busy(w)
  w.model.setCompanion({ enabled: false })
  await assertNoWork(w, baseAtoms)
})

test('adapter: Reset view turns the companion off and restores its defaults', async t => {
  const w = start(t)
  const baseAtoms = w.atomSubs()
  w.model.setCompanion({ enabled: true, character: 'aurora', size: 'small', sound: true })
  busy(w)
  w.model.resetView()
  assert.deepEqual(w.store.get(C.PREFS_KEY).companion, DEFAULTS)
  await assertNoWork(w, baseAtoms)
})

test('adapter: unload disposes the flight and every listener', async t => {
  const w = start(t, { companion: { ...DEFAULTS, enabled: true } })
  busy(w)
  w.unload()
  assert.equal(window.count('hashchange'), 0)
  await assertNoWork(w, 0)
})

test('adapter: navigation clears stale effects; pages outside chat have no flyer', t => {
  const w = start(t, { companion: { ...DEFAULTS, enabled: true } })
  w.threads = [threadNode(w)]
  const first = w.flights[0]
  w.emit(sev('message.start', {}, { turn_id: 'a' }))
  window.location.hash = '#/settings'
  window.dispatch('hashchange', {})
  assert.equal(first.disposed, true)
  assert.equal(w.frames.size, 0, 'the pending cue was cancelled')
  w.emit(sev('message.delta', {}, { turn_id: 'a' }))
  w.flush()
  assert.equal(first.cueAfterDispose, 0)
  window.location.hash = '#/'
  window.dispatch('hashchange', {})
  const second = w.flights[1]
  assert.ok(second && !second.disposed, 'back on the chat, a new flyer')
  // Another chat: queued work for the old one is dropped and the flyer settles to idle.
  w.emit(sev('message.delta', {}, { turn_id: 'a' }))
  w.host.state.focusedSessionId.set('rt-2')
  w.host.state.focusedStoredSessionId.set('st-2')
  w.flush()
  // One settle per host-state change (runtime id, then stored id); nothing from the old chat.
  assert.deepEqual(second.cues, [['idle', null], ['idle', null]])
  w.emit(sev('message.delta', {}, { turn_id: 'a' }))
  w.flush()
  assert.equal(second.cues.length, 2, 'the old chat no longer drives it')
  w.emit(sev('message.delta', { session_id: 'rt-2' }, { turn_id: 'n' }))
  w.flush()
  assert.deepEqual(second.cues.map(c => c[0]), ['idle', 'idle', 'stream'])
})

test('adapter: typing aims at the single composer and never reads the draft', t => {
  const w = start(t, { companion: { ...DEFAULTS, enabled: true } })
  const f = w.flights[0]
  const composer = composerNode(w, rect(300, 700, 500, 60))
  w.composers = [composer]
  document.dispatch('input', { target: composer })
  document.dispatch('input', { target: composer })
  document.dispatch('input', { target: { closest: () => null } })
  w.flush()
  assert.deepEqual(f.cues, [['typing', { x: 700, y: 700 }]])
  assert.equal(w.textReads, 0)
})

test('adapter: two composers (tiles) are ambiguous, so typing does not cue', t => {
  const w = start(t, { companion: { ...DEFAULTS, enabled: true } })
  const a = composerNode(w, rect(0, 700, 400, 60))
  w.composers = [a, composerNode(w, rect(600, 700, 400, 60))]
  document.dispatch('input', { target: a })
  w.flush()
  assert.deepEqual(w.flights[0].cues, [])
})

test('adapter: send cues on awaitingResponse false → true; missing or ambiguous anchors aim nowhere', t => {
  const w = start(t, { companion: { ...DEFAULTS, enabled: true } })
  const f = w.flights[0]
  w.host.state.awaitingResponse.set(true)
  w.flush()
  assert.deepEqual(f.cues, [['send', null]], 'no composer on screen: no aim')
  w.host.state.awaitingResponse.set(true)
  w.host.state.awaitingResponse.set(false)
  w.emit(sev('message.delta', {}, { turn_id: 't' }))
  w.flush()
  assert.deepEqual(f.cues[1], ['stream', null], 'no thread: no aim')
  w.threads = [threadNode(w), threadNode(w)]
  w.emit(sev('message.complete', {}, { turn_id: 't' }))
  w.flush()
  assert.deepEqual(f.cues[2], ['complete', null], 'two threads: no aim')
  assert.equal(f.cues.length, 3)
})

test('adapter: on hosts without state listeners the target is re-read for every event', t => {
  const w = start(t, { companion: { ...DEFAULTS, enabled: true } }, w => {
    delete w.host.state.focusedSessionId.listen
    delete w.host.state.focusedStoredSessionId.listen
  })
  const f = w.flights[0]
  w.host.state.focusedSessionId.set('rt-2')
  w.emit(sev('message.delta', {}, { turn_id: 'a' }))
  w.flush()
  assert.deepEqual(f.cues, [['idle', null]], 'the old chat is rejected once the focus moved')
  w.emit(sev('message.delta', { session_id: 'rt-2' }, { turn_id: 'b' }))
  w.flush()
  assert.deepEqual(f.cues.map(c => c[0]), ['idle', 'stream'])
})

test('adapter: a reconnect restarts the guard so a restarted seq is accepted', t => {
  const w = start(t, { companion: { ...DEFAULTS, enabled: true } })
  const f = w.flights[0]
  w.emit(sev('message.delta', { seq: 50 }, { turn_id: 'a' }))
  w.flush()
  w.emit(sev('message.delta', { seq: 2 }, { turn_id: 'a' }))
  w.flush()
  assert.equal(f.cues.length, 1)
  w.host.state.gateway.set('reconnecting')
  w.host.state.gateway.set('open')
  w.emit(sev('message.delta', { seq: 2 }, { turn_id: 'a' }))
  w.flush()
  assert.deepEqual(f.cues.map(c => c[0]), ['stream', 'idle', 'idle', 'stream'])
})

test('adapter: a flight that fails to start is not retried until the options change', t => {
  const w = setup()
  w.createThrows = true
  w.store.set(C.PREFS_KEY, { ...C.defaultPrefs(0), companion: { ...DEFAULTS, enabled: true } })
  plugin.register(w.ctx)
  t.after(() => w.unload())
  const m = w.regs.find(r => r.id === 'agents').render().props.m
  let calls = 0
  w.createFlight = () => { calls++; throw new Error('no canvas') }
  window.dispatch('hashchange', {})
  w.emit(sev('message.start'))
  assert.equal(calls, 0)
  w.createFlight = (doc, options) => ({ cue() {}, dispose() {}, options })
  m.setCompanion({ size: 'small' })
  w.emit(sev('message.start'))
  assert.equal(w.frames.size, 1, 'the new flight is cued')
})

test('adapter: before each cue the flight gets keep-out boxes for the composer and the newest messages', t => {
  const w = start(t, { companion: { ...DEFAULTS, enabled: true } })
  const f = w.flights[0]
  const composer = composerNode(w, rect(300, 700, 500, 60))
  w.composers = [composer]
  const older = textNode(w, { getBoundingClientRect: () => rect(80, 100, 600, 200) })
  const newestContent = textNode(w, { getBoundingClientRect: () => rect(80, 400, 600, 400) })
  const newest = textNode(w, { querySelector: sel => (sel === CONTENT ? newestContent : null), getBoundingClientRect: () => rect(70, 390, 620, 420) })
  const prompt = textNode(w, { getBoundingClientRect: () => rect(700, 320, 300, 40) })
  w.threads = [{
    getBoundingClientRect: () => rect(60, 50, 1100, 620),
    querySelectorAll: sel => (sel === ROOT ? [older, newest] : sel === '[data-slot="aui_user-message-root"]' ? [prompt] : [])
  }]
  document.dispatch('input', { target: composer })
  w.flush()
  assert.deepEqual(f.log, ['avoid', 'cue'], 'measured before the cue, in the same frame')
  assert.deepEqual(f.avoids[0], [
    { left: 300, top: 700, right: 800, bottom: 760 },
    { left: 80, top: 400, right: 680, bottom: 670 },
    { left: 700, top: 320, right: 1000, bottom: 360 }
  ], 'composer, newest reply text cut to the thread, newest prompt')
  assert.equal(w.textReads, 0, 'boxes only, never text')
  // A send fires in place: its boxes are measured after the cue.
  f.log.length = 0
  w.host.state.awaitingResponse.set(true)
  w.flush()
  assert.deepEqual(f.log, ['cue', 'avoid'])
})

test('adapter: scroll and resize re-measure once they settle; the listeners go with the flight', async t => {
  const w = start(t)
  const baseAtoms = w.atomSubs()
  assert.equal(document.count('scroll'), 0, 'off: no scroll listener')
  w.model.setCompanion({ enabled: true })
  const f = w.flights[0]
  assert.equal(document.count('scroll'), 1)
  assert.equal(window.count('resize'), 1)
  for (let i = 0; i < 12; i++) document.dispatch('scroll', {})
  window.dispatch('resize', {})
  assert.equal(f.avoids.length, 0, 'nothing measured while scrolling')
  await sleep(220)
  assert.equal(f.avoids.length, 1, 'one measurement after the scroll settles')
  for (let i = 0; i < 5; i++) document.dispatch('scroll', {})
  w.model.setCompanion({ enabled: false })
  await sleep(220)
  assert.equal(f.avoids.length, 1, 'a pending measurement is dropped on disable')
  assert.equal(document.count('scroll'), 0)
  assert.equal(window.count('resize'), 0)
  await assertNoWork(w, baseAtoms)
})
