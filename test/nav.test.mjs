// Redesign navigation: the left-menu foot's Notifications bell, Update and Settings, shown by Agent
// Deck beside Search chats and in Go-To. Pure rules (src/core.mjs) and the foot bridge (createFoot in
// src/app.mjs) through the plugin's own register(ctx), in Node with in-memory stand-ins for the SDK,
// React and the DOM. The DOM shapes copy the app's rows; this is not the real renderer.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { redirect } from './redirect.mjs'
import * as C from '../src/core.mjs'

// ── core ─────────────────────────────────────────────────────────────────────

test('unread count: digits only, else 0; badge text hides 0 and caps at 99+', () => {
  assert.equal(C.unreadCount('3'), 3)
  assert.equal(C.unreadCount(' 12 '), 12)
  assert.equal(C.unreadCount('99+'), 99)
  for (const junk of ['', null, undefined, 'new', '-2', '1.5', '3 new']) assert.equal(C.unreadCount(junk), 0, String(junk))
  assert.equal(C.badgeText(0), '')
  assert.equal(C.badgeText(-1), '')
  assert.equal(C.badgeText(NaN), '')
  assert.equal(C.badgeText(2), '2')
  assert.equal(C.badgeText(99), '99')
  assert.equal(C.badgeText(100), '99+')
})

test('a row with a menu of its own (aria-haspopup) is not a plain row; a tooltip state is not a menu', () => {
  assert.equal(C.opensMenu({}), false)
  assert.equal(C.opensMenu({ haspopup: null, state: null }), false)
  assert.equal(C.opensMenu({ haspopup: 'false' }), false)
  assert.equal(C.opensMenu({ haspopup: 'menu' }), true)
  assert.equal(C.opensMenu({ haspopup: 'dialog' }), true)
  // The app wraps every foot row in a tooltip; its trigger always carries data-state.
  for (const state of ['closed', 'delayed-open', 'instant-open']) assert.equal(C.opensMenu({ state }), false, state)
  assert.equal(C.opensMenu({ haspopup: 'menu', state: 'closed' }), true)
  assert.equal(C.opensMenu({ haspopup: '' }), false)
  assert.equal(C.opensMenu(null), false)
})

test('foot rows hide only while their stand-in is on screen; a menu Settings row stays', () => {
  const foot = { bell: { open: false }, update: { label: 'Update available' }, settings: { menu: false } }
  assert.deepEqual(C.footTuck(foot, { bell: true, goto: true }), { bell: true, update: true, settings: true })
  assert.deepEqual(C.footTuck(foot, { bell: false, goto: true }), { bell: false, update: true, settings: true })
  assert.deepEqual(C.footTuck(foot, { bell: true, goto: false }), { bell: true, update: false, settings: false })
  assert.deepEqual(C.footTuck(foot, {}), { bell: false, update: false, settings: false })
  assert.deepEqual(C.footTuck({ ...foot, settings: { menu: true } }, { bell: true, goto: true }).settings, false)
  assert.deepEqual(C.footTuck({ bell: null, update: null, settings: null }, { bell: true, goto: true }), { bell: false, update: false, settings: false })
  assert.deepEqual(C.footTuck(null, { bell: true, goto: true }), { bell: false, update: false, settings: false })
  // An open tray keeps its bell where it was until it closes, even when the stand-in goes.
  const open = { ...foot, bell: { open: true } }
  assert.equal(C.footTuck(open, { bell: false }, { bell: true }).bell, true)
  assert.equal(C.footTuck(open, { bell: false }, { bell: false }).bell, false, 'never newly hidden without a stand-in')
  assert.equal(C.footTuck(foot, { bell: false }, { bell: true }).bell, false, 'closed: back in the foot')
  assert.equal(C.footTokens({ bell: true, update: true, settings: true }), 'bell update settings')
  assert.equal(C.footTokens({ settings: true, bell: true }), 'bell settings')
  assert.equal(C.footTokens({}), '')
})

test('anchoring: the shift corrects for a containing block; the anchor runs to the pane edge', () => {
  // Asked for 100,50 and landed at 110,55 (a transformed ancestor): ask 10,5 less.
  assert.deepEqual(C.anchorShift({ left: 100, top: 50 }, { left: 100, top: 50 }, { left: 110, top: 55 }), { left: 90, top: 45 })
  assert.deepEqual(C.anchorShift({ left: 100, top: 50 }, { left: 90, top: 45 }, { left: 100, top: 50 }), { left: 90, top: 45 }, 'stable once right')
  assert.deepEqual(C.anchorShift(null, null, null), { left: 0, top: 0 })
  assert.deepEqual(C.trayAnchor({ left: 424, top: 63, width: 32, height: 32 }, { right: 532 }), { left: 424, top: 63, width: 108, height: 32 })
  assert.deepEqual(C.trayAnchor({ left: 424.4, top: 63.2, width: 32, height: 32 }, null), { left: 424, top: 63, width: 32, height: 32 }, 'no pane: the bell itself')
  assert.deepEqual(C.trayAnchor({ left: 424, top: 63, width: 32, height: 32 }, { right: 400 }).width, 32, 'never narrower than the bell')
})

// ── the foot bridge, through register(ctx) ───────────────────────────────────

const js = src => 'data:text/javascript,' + encodeURIComponent(src)
redirect([
  { specifier: './flight.mjs', parent: '/src/app.mjs', url: js('export function createFlight() { return { cue() {}, avoid() {}, dispose() {} } }') },
  { specifier: '@hermes/plugin-sdk', url: js('export const host = new Proxy({}, { get: (_, k) => globalThis.__navTest?.host?.[k] }); export const usePortalShell = () => Boolean(globalThis.__navTest?.portal)') },
  { specifier: 'react', url: js('const no = () => {}; export const useEffect = no, useLayoutEffect = no; export const useCallback = f => f; export const useRef = v => ({ current: v ?? null }); export const useState = v => [v, no]; export const useSyncExternalStore = (sub, get) => get()') },
  { specifier: 'react/jsx-runtime', url: js("export const jsx = (type, props) => ({ type, props }); export const jsxs = jsx; export const Fragment = Symbol('Fragment')") }
])

const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top })
const FOOT = '[data-slot=global-nav] .portal-rail-foot'

function el(attrs = {}, extra = {}) {
  const node = {
    attrs: { ...attrs },
    clicks: 0,
    focused: 0,
    isConnected: true,
    getAttribute: k => (k in node.attrs ? node.attrs[k] : null),
    click() {
      node.clicks++
      node.onClick?.()
    },
    focus() {
      node.focused++
      world.active = node
    },
    closest: sel => node.closestMap?.[sel] ?? null,
    querySelector: sel => node.children?.[sel] ?? null,
    getBoundingClientRect: () => node.box,
    box: rect(0, 0, 0, 0),
    ...extra
  }
  return node
}

let world = null
function setup({ portal = true, foot = true } = {}) {
  const w = (world = { portal, observers: [], ios: [], styles: [], active: null, listeners: [] })
  const vars = new Map()
  const html = {
    dataset: {},
    style: {
      setProperty: (k, v) => vars.set(k, v),
      removeProperty: k => vars.delete(k),
      getPropertyValue: k => vars.get(k) ?? ''
    }
  }
  w.vars = vars
  w.html = html
  // The app's rows, with the attributes it really renders: each row sits in a tooltip, whose trigger
  // data-state ("closed" at rest) wins over the popover's, so the bell's tray shows only in aria-expanded.
  // The bell is a popover trigger with a count; offset = the bell's containing block.
  w.offset = { left: 0, top: 0 }
  const count = { textContent: '2' }
  const bell = el({ 'aria-label': 'Notifications', 'data-nav-spot': 'notifications', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'data-state': 'closed' })
  bell.children = { '[data-slot=nav-unread-count]': count }
  // Laid out by the page style while hidden (tokens + variables), else in the foot.
  bell.getBoundingClientRect = () => {
    if (!(html.dataset.hgtFoot || '').split(' ').includes('bell')) return rect(6, 686, 219, 34)
    const px = k => parseFloat(vars.get(k) || '0')
    return rect(px('--hgt-bell-l') + w.offset.left, px('--hgt-bell-t') + w.offset.top, px('--hgt-bell-w'), px('--hgt-bell-h'))
  }
  const update = el({ 'aria-label': 'Update available', 'data-slot': 'global-nav-update', 'data-phase': 'available' })
  const settings = el({ 'aria-label': 'Settings', 'data-slot': 'global-nav-settings', 'data-state': 'closed' })
  w.rows = { bell, update, settings, count }
  w.present = { bell: true, update: false, settings: true }
  const footNode = el({}, {
    querySelector: sel =>
      sel === '[data-nav-spot=notifications]' ? (w.present.bell ? bell : null) : sel === '[data-slot=global-nav-update]' ? (w.present.update ? update : null) : sel === '[data-slot=global-nav-settings]' ? (w.present.settings ? settings : null) : null,
    closest: () => null
  })
  w.footNode = foot ? footNode : null
  const body = { tag: 'body' }
  w.body = body
  globalThis.window = { location: { hash: '#/' }, innerWidth: 1280, innerHeight: 800, addEventListener() {}, removeEventListener() {} }
  globalThis.document = {
    documentElement: html,
    body,
    get activeElement() {
      return w.active ?? body
    },
    head: { appendChild: s => w.styles.push(s) },
    createElement: () => {
      const s = { dataset: {}, textContent: '', removed: false, remove() { s.removed = true } }
      return s
    },
    querySelector: sel => (sel === FOOT ? w.footNode : null),
    querySelectorAll: () => [],
    addEventListener: (type, fn, cap) => w.listeners.push({ type, fn, cap }),
    removeEventListener: (type, fn) => {
      const i = w.listeners.findIndex(l => l.type === type && l.fn === fn)
      if (i >= 0) w.listeners.splice(i, 1)
    }
  }
  globalThis.MutationObserver = class {
    constructor(fn) {
      this.fn = fn
      this.on = false
      w.observers.push(this)
    }
    observe() {
      this.on = true
    }
    disconnect() {
      this.on = false
    }
  }
  globalThis.IntersectionObserver = class {
    constructor(fn) {
      this.fn = fn
      this.nodes = new Set()
      w.ios.push(this)
    }
    observe(n) {
      this.nodes.add(n)
    }
    unobserve(n) {
      this.nodes.delete(n)
    }
    disconnect() {
      this.nodes.clear()
    }
  }
  // The app changed something in the foot: what its MutationObserver would report.
  w.mutate = () => {
    for (const o of w.observers) if (o.on) o.fn([])
  }
  w.host = {
    state: {},
    profileRoutes: async () => [],
    requestProfile: async () => { throw new Error('offline') },
    request: async () => { throw new Error('offline') },
    notify() {},
    navigate: path => (w.navigated = path),
    newChat() {}
  }
  globalThis.__navTest = w
  const store = new Map()
  const disposers = []
  const regs = []
  const ctx = {
    storage: { get: (k, d) => (store.has(k) ? structuredClone(store.get(k)) : d), set: (k, v) => store.set(k, structuredClone(v)) },
    register(reg) {
      regs.push(reg)
      return () => {}
    },
    onDispose: fn => disposers.push(fn),
    onEvent: () => () => {}
  }
  w.unload = () => {
    for (const fn of disposers.splice(0).reverse()) fn()
  }
  w.ctx = ctx
  w.regs = regs
  return w
}

const { default: plugin } = await import('../src/app.mjs')

function start(t, opts) {
  const w = setup(opts)
  plugin.register(w.ctx)
  t.after(() => w.unload())
  w.render = () => w.regs.find(r => r.id === 'agents').render()
  w.model = w.render().props.m
  w.foot = w.model.foot
  return w
}
// A stand-in on screen at `box` inside a pane whose right edge is `paneRight`.
function standIn(w, box, paneRight = 532) {
  const n = el({}, { box, focus() { n.focused++; world.active = n } })
  n.closestMap = { '.hgt-root': { getBoundingClientRect: () => rect(232, 0, paneRight - 232, 800) } }
  return n
}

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
const footStyles = w => w.styles.filter(s => s.dataset.hgt === 'foot')
const buttons = w => renderTree(w.render()).filter(n => n.type === 'button')

test('outside the redesign (no left-menu foot): nothing hidden, no stand-in bell, Go-To unchanged', t => {
  const w = start(t, { portal: false, foot: false })
  w.foot.sync()
  assert.equal(w.html.dataset.hgtFoot, undefined)
  assert.equal(footStyles(w).length, 0)
  assert.deepEqual(w.model.foot.getSnapshot(), { bell: null, update: null, settings: null })
  assert.ok(!buttons(w).some(b => 'data-hgt-notifications' in b.props), 'no Notifications stand-in')
  w.model.setMenu('goto')
  const items = buttons(w).filter(b => b.props.role === 'menuitem').map(textOf)
  assert.equal(items.filter(x => x === 'Settings').length, 1)
  assert.ok(!items.some(x => /update/i.test(x)))
})

test('header tools: Notifications (live count only when positive), Scheduled reports, New chat', t => {
  const w = start(t)
  w.model.foot.sync()
  const row = () => buttons(w).filter(b => ['data-hgt-notifications', 'data-hgt-reports'].some(k => k in b.props) || b.props['aria-label'] === 'New chat')
  let r = row()
  assert.deepEqual(r.map(b => b.props['aria-label']), ['Notifications, 2 new', 'Scheduled reports, 0 unread', 'New chat'])
  const badge = b => renderTree(b).find(n => n.props?.className === 'hgt-badge')
  assert.equal(textOf(badge(r[0])), '2')
  assert.equal(badge(r[1]), undefined, 'no reports badge at 0')
  assert.ok(renderTree(r[1]).some(n => n.type === 'circle'), 'document-clock icon')
  w.rows.count.textContent = '0'
  w.mutate()
  r = row()
  assert.equal(r[0].props['aria-label'], 'Notifications')
  assert.equal(badge(r[0]), undefined, '0: no badge')
  w.rows.bell.children = {}
  w.mutate()
  assert.equal(badge(row()[0]), undefined, 'no count element: no badge')
  w.rows.bell.children = { '[data-slot=nav-unread-count]': w.rows.count }
  w.rows.count.textContent = '5'
  w.mutate()
  assert.equal(textOf(badge(row()[0])), '5', 'positive again')
  // A click passes on to the app's bell and closes Agent Deck's menus.
  w.model.setMenu('reports')
  row()[0].props.onClick({ currentTarget: standIn(w, rect(424, 63, 32, 32)) })
  assert.equal(w.rows.bell.clicks, 1)
  assert.equal(w.model.getSnapshot().menu, null)
})

test('the app’s rows hide only while their stand-ins are on screen, and come back when they go', t => {
  const w = start(t)
  const bellBox = rect(424, 63, 32, 32)
  const sb = standIn(w, bellBox)
  const sg = standIn(w, rect(240, 10, 140, 36))
  const offBell = w.foot.claim('bell', sb)
  assert.equal(w.html.dataset.hgtFoot, 'bell')
  assert.equal(footStyles(w).length, 1)
  assert.match(footStyles(w)[0].textContent, /data-hgt-foot~=bell/)
  assert.deepEqual(w.rows.bell.getBoundingClientRect(), rect(424, 63, 108, 32), 'laid over the stand-in, out to the pane edge')
  const offGoto = w.foot.claim('goto', sg)
  assert.equal(w.html.dataset.hgtFoot, 'bell settings')
  w.present.update = true
  w.mutate()
  assert.equal(w.html.dataset.hgtFoot, 'bell update settings')
  // Its tooltip's state (data-state="closed", then "delayed-open" on hover) is not a menu: still hidden.
  assert.equal(w.rows.settings.getAttribute('data-state'), 'closed')
  w.rows.settings.attrs['data-state'] = 'delayed-open'
  w.mutate()
  assert.equal(w.html.dataset.hgtFoot, 'bell update settings', 'a tooltip state does not keep Settings')
  w.rows.settings.attrs['data-state'] = 'closed'
  // A Settings row with a menu of its own stays, whatever its data-state says.
  w.rows.settings.attrs['aria-haspopup'] = 'menu'
  w.mutate()
  assert.equal(w.html.dataset.hgtFoot, 'bell update')
  assert.equal(w.foot.getSnapshot().settings.menu, true)
  delete w.rows.settings.attrs['aria-haspopup']
  w.mutate()
  assert.equal(w.html.dataset.hgtFoot, 'bell update settings', 'menu gone: hidden again')
  // Off screen: zero size, inert, aria-hidden, past the viewport, or the IntersectionObserver says so.
  for (const hide of [n => (n.box = rect(0, 0, 0, 0)), n => (n.closest = () => ({})), n => (n.box = rect(1400, 10, 140, 36))]) {
    const keep = { box: sg.box, closest: sg.closest }
    hide(sg)
    w.foot.sync()
    assert.equal(w.html.dataset.hgtFoot, 'bell', 'Go-To off screen: Update and Settings come back')
    Object.assign(sg, keep)
    w.foot.sync()
    assert.equal(w.html.dataset.hgtFoot, 'bell update settings')
  }
  w.ios[0].fn([{ target: sb, isIntersecting: false }])
  assert.equal(w.html.dataset.hgtFoot, 'update settings', 'bell stand-in clipped away')
  assert.equal(w.vars.size, 0, 'its variables go with it')
  w.ios[0].fn([{ target: sb, isIntersecting: true }])
  assert.equal(w.html.dataset.hgtFoot, 'bell update settings')
  // The contract changes (rows renamed): everything shows; the stand-in bell disappears.
  w.present = { bell: false, update: false, settings: false }
  w.mutate()
  assert.equal(w.html.dataset.hgtFoot, undefined)
  assert.deepEqual(w.foot.getSnapshot(), { bell: null, update: null, settings: null })
  w.present = { bell: true, update: false, settings: true }
  w.mutate()
  offBell()
  offGoto()
  assert.equal(w.html.dataset.hgtFoot, undefined, 'stand-ins unmounted: nothing hidden')
})

test('the bell is laid exactly over its stand-in even inside a transformed menu', t => {
  const w = start(t)
  w.offset = { left: 12, top: -4 }
  w.foot.claim('bell', standIn(w, rect(424, 63, 32, 32)))
  const r = w.rows.bell.getBoundingClientRect()
  assert.deepEqual([r.left, r.top, r.width, r.height], [424, 63, 108, 32])
  assert.equal(w.vars.get('--hgt-bell-l'), '412px')
})

test('an open tray keeps the bell in place; it returns to the foot once closed', t => {
  const w = start(t)
  const sb = standIn(w, rect(424, 63, 32, 32))
  w.foot.claim('bell', sb)
  w.rows.bell.attrs['aria-expanded'] = 'true'
  w.mutate()
  sb.box = rect(0, 0, 0, 0)
  w.foot.sync()
  assert.equal(w.html.dataset.hgtFoot, 'bell', 'stays while open')
  assert.equal(w.vars.get('--hgt-bell-l'), '424px', 'where it was')
  w.rows.bell.attrs['aria-expanded'] = 'false'
  w.mutate()
  assert.equal(w.html.dataset.hgtFoot, undefined)
  // The bell's own data-state is its tooltip's, never the tray's: it stays "closed" throughout.
  assert.equal(w.rows.bell.getAttribute('data-state'), 'closed')
  // A build without the tooltip: the popover's own data-state="open" also counts as open.
  sb.box = rect(424, 63, 32, 32)
  w.foot.sync()
  w.rows.bell.attrs['data-state'] = 'open'
  w.mutate()
  assert.equal(w.foot.getSnapshot().bell.open, true)
  w.rows.bell.attrs['data-state'] = 'closed'
  w.mutate()
  assert.equal(w.foot.getSnapshot().bell.open, false)
})

test('clicks: one press of the app’s bell; a click that closed it is not a reopen; Update passes on', t => {
  const w = start(t)
  const sb = standIn(w, rect(424, 63, 32, 32))
  w.foot.claim('bell', sb)
  assert.equal(w.foot.openBell(sb, false), true)
  assert.equal(w.rows.bell.clicks, 1)
  // The tray was open at pointerdown and the app closed it on that press outside.
  assert.equal(w.foot.openBell(sb, true), true)
  assert.equal(w.rows.bell.clicks, 1, 'not reopened')
  // Still open (the app did not close it): the click toggles it.
  w.rows.bell.attrs['aria-expanded'] = 'true'
  w.foot.openBell(sb, true)
  assert.equal(w.rows.bell.clicks, 2)
  assert.equal(w.foot.openUpdate(), false, 'no update offered')
  w.present.update = true
  assert.equal(w.foot.openUpdate(), true)
  assert.equal(w.rows.update.clicks, 1)
  w.present.bell = false
  assert.equal(w.foot.openBell(sb), false)
})

test('Esc: focus comes back to the stand-in; after a click elsewhere it stays put', async t => {
  const w = start(t)
  const sb = standIn(w, rect(424, 63, 32, 32))
  w.foot.claim('bell', sb)
  w.foot.openBell(sb)
  w.rows.bell.attrs['aria-expanded'] = 'true'
  w.mutate()
  w.active = null
  w.rows.bell.attrs['aria-expanded'] = 'false'
  w.mutate()
  await new Promise(r => setTimeout(r, 20))
  assert.equal(sb.focused, 1)
  w.foot.openBell(sb)
  w.rows.bell.attrs['aria-expanded'] = 'true'
  w.mutate()
  w.listeners.find(l => l.type === 'pointerdown').fn({})
  w.active = null
  w.rows.bell.attrs['aria-expanded'] = 'false'
  w.mutate()
  await new Promise(r => setTimeout(r, 20))
  assert.equal(sb.focused, 1, 'closed by a press elsewhere: focus untouched')
  // Esc right after the click on the stand-in that opened it (well inside 400 ms): focus still comes
  // back, whether the press hit the button or its icon.
  const icon = { tag: 'svg' }
  sb.contains = n => n === sb || n === icon
  for (const target of [sb, icon]) {
    const before = sb.focused
    w.listeners.find(l => l.type === 'pointerdown').fn({ target })
    w.foot.openBell(sb)
    w.rows.bell.attrs['aria-expanded'] = 'true'
    w.mutate()
    w.active = null
    w.rows.bell.attrs['aria-expanded'] = 'false'
    w.mutate()
    await new Promise(r => setTimeout(r, 20))
    assert.equal(sb.focused, before + 1, `rapid Esc after a press on the ${target.tag || 'stand-in'}`)
  }
  // Opened by a click on the stand-in, then closed by a press elsewhere: that later press wins.
  w.listeners.find(l => l.type === 'pointerdown').fn({ target: sb })
  w.foot.openBell(sb)
  w.rows.bell.attrs['aria-expanded'] = 'true'
  w.mutate()
  w.listeners.find(l => l.type === 'pointerdown').fn({ target: w.body })
  w.active = null
  w.rows.bell.attrs['aria-expanded'] = 'false'
  w.mutate()
  await new Promise(r => setTimeout(r, 20))
  assert.equal(sb.focused, 3, 'a press elsewhere after the opening click: focus untouched')
})

test('Go-To: Update just above the one Settings, only while offered, with the app’s label', t => {
  const w = start(t)
  w.foot.claim('goto', standIn(w, rect(240, 10, 140, 36)))
  const items = () => {
    w.model.setMenu(null)
    w.model.setMenu('goto')
    return buttons(w).filter(b => b.props.role === 'menuitem').map(textOf)
  }
  let list = items()
  assert.equal(list.filter(x => x === 'Settings').length, 1)
  assert.ok(!list.some(x => /update/i.test(x)))
  w.present.update = true
  w.mutate()
  list = items()
  assert.equal(list[list.indexOf('Settings') - 1], 'Update available')
  assert.equal(list.filter(x => x === 'Settings').length, 1)
  const goto = buttons(w).find(b => b.props.className === 'hgt-goto')
  assert.equal(goto.props['aria-label'], 'Go-To, Update available')
  w.rows.update.attrs['aria-label'] = 'Restart to update'
  w.rows.update.attrs['data-phase'] = 'ready'
  w.mutate()
  list = items()
  assert.ok(list.includes('Restart to update') && !list.includes('Update available'))
  buttons(w).find(b => textOf(b) === 'Restart to update').props.onClick()
  assert.equal(w.rows.update.clicks, 1)
  assert.equal(w.model.getSnapshot().menu, null, 'menu closes')
  w.model.setMenu('goto')
  buttons(w).find(b => b.props.role === 'menuitem' && textOf(b) === 'Settings').props.onClick()
  assert.equal(w.navigated, '/settings', 'Go-To Settings opens /settings')
  w.present.update = false
  w.mutate()
  assert.ok(!items().some(x => /update/i.test(x)))
})

test('unload puts every row back: no attribute, variables, style, observers or timer', async t => {
  const w = start(t)
  w.foot.claim('bell', standIn(w, rect(424, 63, 32, 32)))
  w.foot.claim('goto', standIn(w, rect(240, 10, 140, 36)))
  assert.equal(w.html.dataset.hgtFoot, 'bell settings')
  w.unload()
  assert.equal(w.html.dataset.hgtFoot, undefined)
  assert.equal(w.vars.size, 0)
  assert.equal(footStyles(w)[0].removed, true)
  assert.ok(w.observers.every(o => !o.on))
  assert.equal(w.listeners.length, 0, 'pointer listener removed')
  w.mutate()
  w.foot.sync()
  await new Promise(r => setTimeout(r, 1100))
  assert.equal(w.html.dataset.hgtFoot, undefined, 'nothing comes back afterwards')
  assert.deepEqual(w.foot.getSnapshot(), { bell: null, update: null, settings: null })
  assert.ok(w.foot.claim('bell', standIn(w, rect(424, 63, 32, 32))) instanceof Function)
  assert.equal(w.html.dataset.hgtFoot, undefined)
})
