// Browser smoke for the redesign navigation: the BUILT desktop/plugin.js on demo/nav.html, a stand-in
// for the redesigned shell whose left-menu foot copies the app's own rows (Notifications bell, Update,
// Settings). Run by scripts/smoke-flight.mjs (`--only nav` runs just this part). Real CDP mouse and
// keyboard input; synthetic host state. FIXTURE: not the Hermes loader, not the real app.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export async function runNav({ connect, chrome, base, out, sleep }) {
  const dir = join(out, 'nav')
  mkdirSync(join(dir, 'shots'), { recursive: true })
  const cdp = await connect(chrome.ws)
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' })
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true })
  const send = (m, p) => cdp.send(m, p, sessionId)
  const exceptions = []
  const external = []
  const consoleErrors = []
  cdp.on(msg => {
    if (msg.sessionId !== sessionId) return
    if (msg.method === 'Runtime.exceptionThrown') exceptions.push(msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text)
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') consoleErrors.push(msg.params.args.map(a => a.value ?? a.description).join(' '))
    if (msg.method === 'Network.requestWillBeSent' && !msg.params.request.url.startsWith(base) && !/^(data|blob|about):/.test(msg.params.request.url)) external.push(msg.params.request.url)
  })
  for (const d of ['Page', 'Runtime', 'Network']) await send(`${d}.enable`)
  const evaluate = async expression => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw new Error(`evaluate failed: ${expression.slice(0, 80)} → ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`)
    return r.result.value
  }
  const viewport = (width, height) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: false })
  const shots = []
  const shot = async name => {
    const { data } = await send('Page.captureScreenshot', { format: 'png' })
    const file = join(dir, 'shots', `${String(shots.length + 1).padStart(2, '0')}-${name}.png`)
    writeFileSync(file, Buffer.from(data, 'base64'))
    shots.push(file)
    return file
  }
  const checks = []
  const check = (name, ok, detail) => {
    checks.push({ name, ok: Boolean(ok), detail })
    console.log(`${ok ? 'PASS' : 'FAIL'}  nav: ${name}${detail !== undefined ? `  ${JSON.stringify(detail)}` : ''}`)
  }
  const mouse = async (x, y) => {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
  }
  const rectOf = finder => evaluate(`(() => { const el = ${finder}; if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height), right: Math.round(r.right), bottom: Math.round(r.bottom) } })()`)
  const click = async (finder, wait = 160) => {
    const r = await rectOf(finder)
    if (!r) throw new Error(`nothing to click: ${finder}`)
    await mouse(r.x, r.y)
    await sleep(wait)
    return r
  }
  const key = async (key, code, vk, shift = false) => {
    const modifiers = shift ? 8 : 0
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, modifiers })
    if (key === 'Enter') await send('Input.dispatchKeyEvent', { type: 'char', key, code, text: '\r', windowsVirtualKeyCode: vk, modifiers })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers })
    await sleep(120)
  }
  const TAB = () => key('Tab', 'Tab', 9)
  const ENTER = () => key('Enter', 'Enter', 13)
  const ESC = () => key('Escape', 'Escape', 27)
  const waitFor = async (expr, ms = 4000) => {
    const t0 = Date.now()
    while (Date.now() - t0 < ms) {
      if (await evaluate(`Boolean(${expr})`).catch(() => false)) return true
      await sleep(80)
    }
    return false
  }
  const S = () => evaluate('__nav.state()')
  const ROW = `document.querySelector('.hgt-chatsonly .hgt-searchrow')`
  const BELL = `document.querySelector('[data-hgt-notifications]')`
  const REPORTS = `document.querySelector('[data-hgt-reports]')`
  const GOTO = `document.querySelector('.hgt-chatsonly .hgt-goto:not(.hgt-apps)')`
  const MARK = `${ROW}?.querySelector('button[title="Mark all read"]')`
  const NEW = `${ROW}?.querySelector('button[aria-label="New chat"]')`
  const HOSTBELL = `document.querySelector('#foot [data-nav-spot=notifications]')`
  const HOSTSET = `document.querySelector('#foot [data-slot=global-nav-settings]')`
  const order = () => evaluate(`[...(${ROW})?.querySelectorAll(':scope > label input, :scope button') || []].map(n => n.tagName === 'INPUT' ? 'input:' + n.placeholder : (n.getAttribute('aria-label') || n.title))`)
  const badge = () => evaluate(`(${BELL})?.querySelector('.hgt-badge')?.textContent ?? null`)
  const gotoItems = () => evaluate(`[...document.querySelectorAll('.hgt-chatsonly [role=menu] [role=menuitem]')].map(b => b.textContent.trim())`)
  const openGoto = async () => {
    if (!(await evaluate(`Boolean(document.querySelector('.hgt-chatsonly [role=menu]'))`))) await click(GOTO)
    return gotoItems()
  }
  const closeGoto = async () => {
    if (await evaluate(`Boolean(document.querySelector('.hgt-chatsonly [role=menu]'))`)) await ESC()
  }
  const calls = () => evaluate('__nav.calls.map(c => c.join(" "))')
  const near = (a, b, px = 1) => a && b && Math.abs(a.left - b.left) <= px && Math.abs(a.top - b.top) <= px && Math.abs(a.width - b.width) <= px && Math.abs(a.height - b.height) <= px
  const fits = () =>
    evaluate(`(() => { const row = ${ROW}; if (!row) return null; const rr = row.getBoundingClientRect(); const input = row.querySelector('input').getBoundingClientRect(); const btns = [...row.querySelectorAll(':scope button')].map(b => b.getBoundingClientRect()); let overlap = 0; for (let i = 1; i < btns.length; i++) if (btns[i].left < btns[i - 1].right - 0.5) overlap++; return { row: Math.round(rr.width), input: Math.round(input.width), buttons: btns.length, inside: btns.every(b => b.left >= rr.left - 0.5 && b.right <= rr.right + 0.5) && input.left >= rr.left - 0.5, overlap, rowOverflow: row.scrollWidth > row.clientWidth + 1 } })()`)
  // Where the app's bell should lie: Agent Deck's bell, stretched to its pane's right edge (measured here).
  const anchorBox = () => evaluate(`(() => { const b = (${BELL})?.getBoundingClientRect(); const p = (${BELL})?.closest('.hgt-root')?.getBoundingClientRect(); if (!b || !p) return null; return { left: Math.round(b.left), top: Math.round(b.top), width: Math.round(Math.max(b.right, p.right) - b.left), height: Math.round(b.height), paneRight: Math.round(p.right) } })()`)
  const activeLabel = () => evaluate(`document.activeElement?.getAttribute?.('aria-label') || document.activeElement?.placeholder || document.activeElement?.tagName || null`)

  let code = 1
  try {
    await viewport(1280, 800)
    await send('Page.navigate', { url: `${base}/demo/nav.html#/` })
    check('fixture loaded the built plugin', await waitFor('window.__navReady', 10000))
    check('agent list moved into the left menu (rail mode)', await waitFor('__nav.state().railList', 4000))
    // Pick an agent from the left menu: its chats column shows the Search chats row.
    await click(`[...document.querySelectorAll('[data-slot=global-nav] .hgt-rail .hgt-agent')].find(b => /coder/i.test(b.textContent))`, 400)
    check('chats column with Search chats', await waitFor(`${ROW}?.querySelector('input[placeholder="Search chats"]')`))
    await waitFor(`/Scheduled reports, [1-9]/.test((${REPORTS})?.getAttribute('aria-label') || '')`, 7000)
    await sleep(300)

    // ── order and counts ──
    let o = await order()
    check('beside Search chats, in order: Mark all read, Notifications, Scheduled reports, New chat', o.length === 5 && o[0] === 'input:Search chats' && /^Mark all read/.test(o[1]) && /^Notifications/.test(o[2]) && /^Scheduled reports/.test(o[3]) && o[4] === 'New chat', o)
    check('Notifications shows the app’s live unread count (2)', (await badge()) === '2' && /Notifications, 2 new/.test(o[2]), { badge: await badge(), label: o[2] })
    const reportsLabel = await evaluate(`(${REPORTS}).getAttribute('aria-label')`)
    const reportsBadge = await evaluate(`(${REPORTS}).querySelector('.hgt-badge')?.textContent ?? null`)
    const reportsIcon = await evaluate(`(${REPORTS}).querySelector('svg circle') ? 'page+clock' : 'other'`)
    check('Scheduled reports: own count and the document-clock icon', reportsLabel === 'Scheduled reports, 2 unread' && reportsBadge === '2' && reportsIcon === 'page+clock', { reportsLabel, reportsBadge, reportsIcon })
    let s = await S()
    const proxyRect = await rectOf(BELL)
    let ab = await anchorBox()
    check('foot: Notifications and Settings rows hidden, nothing else', s.tokens === 'bell settings' && s.settings.display === 'none' && s.signIn.display !== 'none' && s.signIn.visibility === 'visible' && s.update === null, { tokens: s.tokens, settings: s.settings, signIn: s.signIn })
    check('foot: the app’s bell is invisible, click-through and laid over Agent Deck’s (out to the pane edge)', s.bell.visibility === 'hidden' && s.bell.pointerEvents === 'none' && s.bell.position === 'fixed' && near(s.bell, ab), { host: s.bell, want: ab, standIn: proxyRect })
    // The app's rows carry their tooltip's data-state; only aria-haspopup says a row opens a menu.
    check('native attributes: Settings carries its tooltip’s data-state="closed", no aria-haspopup, and still hides', s.settings.dataState === 'closed' && s.settings.haspopup === null && s.settings.display === 'none' && s.bell.dataState === 'closed' && s.bell.haspopup === 'dialog', { settings: s.settings, bell: { dataState: s.bell.dataState, haspopup: s.bell.haspopup } })
    await evaluate('__nav.setTip("settings", "delayed-open")')
    await sleep(200)
    s = await S()
    check('Settings tooltip showing (data-state="delayed-open"): still hidden, Go-To’s Settings is the one', s.settings.dataState === 'delayed-open' && s.tokens === 'bell settings' && s.settings.display === 'none', { tokens: s.tokens, settings: s.settings })
    await evaluate('__nav.setTip("settings", "closed")')
    await sleep(200)
    let items = await openGoto()
    check('Go-To: exactly one Settings, no Update while none is offered', items.filter(t => t === 'Settings').length === 1 && !items.some(t => /update/i.test(t)), items)
    await shot('wide-goto-menu')
    await closeGoto()
    await shot('wide-search-row')
    await click(`document.querySelector('.hgt-chatsonly .hgt-apps')`)
    const deckItems = `[...document.querySelectorAll('.hgt-appspop [role=menuitem]')].filter(b => b.textContent.trim() === 'Agent Deck')`
    check('Apps lists Agent Deck exactly once', await evaluate(`${deckItems}.length === 1`))
    await shot('apps-agent-deck')
    await click(`${deckItems}[0]`)
    check('Agent Deck opens its view settings including the companion', await evaluate(`!!document.querySelector('.hgt-filterpop')?.textContent.includes('Animated companion')`))
    await shot('apps-deck-settings')
    await ESC()
    await sleep(180)
    check('Escape closes Agent Deck settings', await evaluate(`!document.querySelector('.hgt-filterpop')`))

    // ── Notifications: real clicks, 2 → 0 → positive ──
    let c0 = (await calls()).length
    await click(BELL, 260)
    s = await S()
    let tray = s.tray
    check('click: the app’s tray opens (one press of its bell)', s.open && s.trayOpens === 1 && s.clicks.bell === 1, { open: s.open, trayOpens: s.trayOpens, clicks: s.clicks })
    check('tray opens from Agent Deck’s bell, beside the pane (clear of the row’s buttons), inside the window', tray && near(tray.anchor, ab) && tray.left >= ab.paneRight - 1 && tray.left + tray.width <= 1280 && tray.top >= 0 && tray.top + tray.height <= 800, { tray, want: ab })
    check('2 → 0: opening marks them seen; the count goes', s.unseen === 0 && (await badge()) === null && (await evaluate(`(${BELL}).getAttribute('aria-label')`)) === 'Notifications', { unseen: s.unseen, badge: await badge() })
    check('aria-expanded follows the app’s tray', (await evaluate(`(${BELL}).getAttribute('aria-expanded')`)) === 'true')
    check('tray open, the app’s bell still carries its tooltip’s data-state="closed" (open read from aria-expanded)', s.bell.dataState === 'closed' && s.bell.expanded === 'true', { dataState: s.bell.dataState, expanded: s.bell.expanded })
    check('independent: Scheduled reports stayed closed, no host calls', !(await evaluate(`Boolean(document.querySelector('.hgt-reportspop'))`)) && (await calls()).length === c0)
    await shot('tray-open')
    await click(BELL, 300)
    s = await S()
    check('click again: the tray closes and does not reopen', !s.open && s.trayOpens === 1, { open: s.open, trayOpens: s.trayOpens })
    await evaluate('__nav.notify("Build finished")')
    await sleep(150)
    check('0 → positive: a new notification shows 1', (await badge()) === '1' && (await evaluate(`(${BELL}).getAttribute('aria-label')`)) === 'Notifications, 1 new')
    await evaluate('__nav.notify("Routine failed")')
    await evaluate('__nav.notify("Report delivered")')
    await sleep(150)
    check('positive count stays live (3)', (await badge()) === '3')

    // ── keyboard ──
    await evaluate(`(${ROW}).querySelector('input').focus()`)
    const seq = []
    for (let i = 0; i < 4; i++) {
      await TAB()
      seq.push(await activeLabel())
    }
    check('Tab from Search chats: Mark all read → Notifications → Scheduled reports → New chat', /^Mark all read/.test(seq[0]) && /^Notifications/.test(seq[1]) && /^Scheduled reports/.test(seq[2]) && seq[3] === 'New chat', seq)
    await key('Tab', 'Tab', 9, true)
    await key('Tab', 'Tab', 9, true)
    check('Shift+Tab back to Notifications', /^Notifications/.test(await activeLabel()))
    await ENTER()
    s = await S()
    check('Enter opens the app’s tray and focus moves into it', s.open && s.active === 'tray', { open: s.open, active: s.active })
    await ESC()
    await sleep(500)
    s = await S()
    check('Esc closes it and focus returns to Agent Deck’s bell', !s.open && /^Notifications/.test(await activeLabel()), { open: s.open, active: await activeLabel() })
    check('the app’s hidden bell is never focused', s.active !== 'Notifications' || (await evaluate(`document.activeElement === ${BELL}`)))
    // Esc straight after the click that opened the tray (inside the 400 ms press window).
    const t0 = Date.now()
    await click(BELL, 100)
    const opened = (await S()).open
    await ESC()
    const escMs = Date.now() - t0
    await sleep(600)
    s = await S()
    check('rapid Esc (click, then Esc within 400 ms): tray closes, focus back on Agent Deck’s bell', opened && !s.open && escMs < 400 && /^Notifications/.test(await activeLabel()) && !(await evaluate(`document.activeElement === ${HOSTBELL}`)), { opened, open: s.open, escMs, active: await activeLabel() })
    await click(BELL, 100)
    const opened2 = (await S()).open
    await click(`(${ROW}).querySelector('input')`, 100)
    await sleep(600)
    s = await S()
    check('click, then a quick click elsewhere: tray closes, focus stays where that click put it', opened2 && !s.open && (await evaluate(`document.activeElement === (${ROW}).querySelector('input')`)), { opened: opened2, open: s.open, active: await activeLabel() })

    // ── independent clicks ──
    await click(REPORTS, 250)
    check('Scheduled reports opens its own list (Mark all read, Open Inbox), not the app’s tray', (await evaluate(`Boolean(document.querySelector('.hgt-reportspop[aria-label="Scheduled reports"]'))`)) && (await evaluate(`[...document.querySelectorAll('.hgt-reportspop button')].some(b => b.textContent === 'Mark all read') && [...document.querySelectorAll('.hgt-reportspop button')].some(b => /Open Inbox/.test(b.textContent))`)) && !(await S()).open)
    await shot('reports-open')
    await click(BELL, 260)
    s = await S()
    check('Notifications while Scheduled reports is open: reports close, tray opens', s.open && !(await evaluate(`Boolean(document.querySelector('.hgt-reportspop'))`)), { open: s.open })
    await click(REPORTS, 260)
    s = await S()
    check('Scheduled reports while the tray is open: tray closes, reports open', !s.open && (await evaluate(`Boolean(document.querySelector('.hgt-reportspop'))`)), { open: s.open })
    await ESC()
    c0 = (await calls()).length
    const opens0 = s.trayOpens
    await click(MARK, 200)
    check('Mark all read: no popover, no tray, no host call', !(await evaluate(`Boolean(document.querySelector('.hgt-pop'))`)) && (await S()).trayOpens === opens0 && (await calls()).length === c0)
    await click(NEW, 200)
    const cl = (await calls()).slice(c0)
    check('New chat: one new chat, nothing else opens', cl.length === 1 && /^newChat/.test(cl[0]) && !(await S()).open && !(await evaluate(`Boolean(document.querySelector('.hgt-pop'))`)), cl)

    // ── Update: offered, changes, gone ──
    await evaluate('__nav.setUpdate("available")')
    await sleep(200)
    s = await S()
    check('update offered: its foot row hides; Go-To shows a dot', s.tokens === 'bell update settings' && s.update.display === 'none' && (await evaluate(`Boolean((${GOTO}).querySelector('.hgt-gotodot'))`)) && /Update available/.test(await evaluate(`(${GOTO}).getAttribute('aria-label')`)), { tokens: s.tokens, update: s.update })
    items = await openGoto()
    check('Go-To: Update available just above the one Settings', items.filter(t => t === 'Settings').length === 1 && items.indexOf('Update available') === items.indexOf('Settings') - 1, items)
    await shot('goto-update-available')
    await click(`[...document.querySelectorAll('.hgt-chatsonly [role=menuitem]')].find(b => b.textContent.trim() === 'Update available')`, 250)
    s = await S()
    check('Update available: presses the app’s row once (its Updates window), menu closes', s.clicks.update === 1 && s.updatesOpen && !(await evaluate(`Boolean(document.querySelector('.hgt-chatsonly [role=menu]'))`)), { clicks: s.clicks, updatesOpen: s.updatesOpen })
    await shot('updates-window')
    await evaluate('__nav.closeUpdates()')
    await evaluate('__nav.setUpdate("installing")')
    await sleep(150)
    items = await openGoto()
    const installing = items.includes('Downloading update…')
    await closeGoto()
    await evaluate('__nav.setUpdate("ready")')
    await sleep(150)
    items = await openGoto()
    const ready = items.includes('Restart to update')
    await closeGoto()
    check('Go-To follows the app’s update label (installing, ready)', installing && ready, { installing, ready })
    await evaluate('__nav.setUpdate(null)')
    await sleep(200)
    items = await openGoto()
    s = await S()
    check('update gone: no Go-To item, no dot, row not hidden', !items.some(t => /update/i.test(t)) && s.tokens === 'bell settings' && !(await evaluate(`Boolean((${GOTO}).querySelector('.hgt-gotodot'))`)), { items, tokens: s.tokens })
    await closeGoto()

    // ── re-renders ──
    await evaluate('__nav.notify("Sync done"); __nav.notify("Backup done")')
    await evaluate('__nav.remount()')
    await sleep(200)
    s = await S()
    let pr = await anchorBox()
    check('app re-render (foot remounted): rows stay hidden, bell over Agent Deck’s, count live (2)', s.tokens === 'bell settings' && s.settings.display === 'none' && s.bell.visibility === 'hidden' && near(s.bell, pr) && (await badge()) === '2', { tokens: s.tokens, bell: s.bell, want: pr, badge: await badge() })
    await click(`(${ROW}).querySelector('input')`, 100)
    for (const ch of 'fix') {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch, unmodifiedText: ch })
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch })
    }
    await sleep(200)
    s = await S()
    check('Agent Deck re-renders (typing in Search chats): same state', s.tokens === 'bell settings' && (await badge()) === '2' && (await order()).length === 5, { tokens: s.tokens, badge: await badge() })
    await evaluate(`(() => { const i = (${ROW}).querySelector('input'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, ''); i.dispatchEvent(new Event('input', { bubbles: true })) })()`)
    await click(BELL, 260)
    s = await S()
    pr = await anchorBox()
    check('after the remount the tray still opens from Agent Deck’s bell', s.open && near(s.tray?.anchor, pr), { tray: s.tray, want: pr })
    await ESC()
    await sleep(300)

    // ── a Settings row with a menu of its own stays ──
    await evaluate('__nav.setSettingsMenu(true)')
    await sleep(200)
    s = await S()
    check('Settings row that opens a menu (aria-haspopup="menu", tooltip data-state): kept (its actions stay reachable)', s.tokens === 'bell' && s.settings.haspopup === 'menu' && s.settings.dataState === 'closed' && s.settings.display !== 'none' && s.settings.visibility === 'visible', { tokens: s.tokens, settings: s.settings })
    await click(HOSTSET, 200)
    const unique = await evaluate(`[...document.querySelectorAll('[data-fixture-settings-menu] [role=menuitem]')].map(b => b.textContent)`)
    check('its unique actions open from the menu', unique.includes('Search settings') && unique.includes('Command Center'), unique)
    s = await S()
    check('menu open under the pointer (tooltip "delayed-open", aria-expanded true): still kept', s.tokens === 'bell' && s.settings.dataState === 'delayed-open' && s.settings.expanded === 'true' && s.settings.display !== 'none', { tokens: s.tokens, settings: s.settings })
    await ESC()
    items = await openGoto()
    check('Go-To still lists exactly one Settings', items.filter(t => t === 'Settings').length === 1, items)
    await closeGoto()
    await evaluate('__nav.setSettingsMenu(false)')
    await sleep(200)
    check('plain Settings row again: hidden again', (await S()).tokens === 'bell settings')

    // ── Go-To Settings, then a page route: originals come back ──
    c0 = (await calls()).length
    await openGoto()
    await click(`[...document.querySelectorAll('.hgt-chatsonly [role=menuitem]')].find(b => b.textContent.trim() === 'Settings')`, 400)
    s = await S()
    const nav = (await calls()).slice(c0)
    check('Go-To Settings works: opens /settings once', s.route === '/settings' && nav.length === 1 && nav[0] === 'navigate /settings', { route: s.route, calls: nav })
    check('page route hides the chats column: every foot row shows again', s.tokens === null && s.bell.visibility === 'visible' && s.bell.position !== 'fixed' && s.bell.inFoot && s.settings.display !== 'none' && s.vars['--hgt-bell-l'] === '', { tokens: s.tokens, bell: s.bell, settings: s.settings, vars: s.vars })
    await shot('page-route-foot-restored')
    await click(HOSTBELL, 260)
    s = await S()
    const hb = await rectOf(HOSTBELL)
    check('there the app’s own bell works natively (tray off its row)', s.open && near(s.tray?.anchor, hb), { tray: s.tray, row: hb })
    await ESC()
    await sleep(300)
    await evaluate(`location.hash = '/'`)
    await sleep(500)
    check('back on the chats: rows hidden again', (await S()).tokens === 'bell settings')

    // ── agents in their own column (opt-out of the left menu): the tools head Agent Deck's pane ──
    const SWITCH = `[...document.querySelectorAll('.hgt-filterpop button[role=switch]')].find(b => b.textContent.trim() === 'Agents in the left menu')`
    await click(`document.querySelector('[data-slot=global-nav] .hgt-rail button[aria-label="Filter and view options"]')`, 200)
    await click(SWITCH, 600)
    if (await evaluate(`Boolean(document.querySelector('.hgt-filterpop'))`)) await ESC()
    await sleep(400)
    const TOP = `document.querySelector('#side .hgt-root:not(.hgt-chatsonly) .hgt-top')`
    const topOrder = await evaluate(`[...((${TOP})?.querySelectorAll(':scope > div > button, :scope > button') || [])].map(b => b.getAttribute('aria-label') || b.textContent.trim())`)
    s = await S()
    check('agents in their own column: header reads Go-To, Apps, Notifications, Scheduled reports, New chat; same rows hidden', topOrder.length === 5 && /^Go-To/.test(topOrder[0]) && topOrder[1] === 'Apps' && /^Notifications/.test(topOrder[2]) && /^Scheduled reports/.test(topOrder[3]) && topOrder[4] === 'New chat' && s.tokens === 'bell settings' && !s.railList, { topOrder, tokens: s.tokens })
    await click(BELL, 260)
    s = await S()
    const ab2 = await anchorBox()
    check('there the tray opens from that bell, beside the pane', s.open && near(s.tray?.anchor, ab2) && s.tray.left >= ab2.paneRight - 1, { tray: s.tray, want: ab2 })
    await shot('own-column-tray')
    await ESC()
    await sleep(300)
    await click(`document.querySelector('#side button[aria-label="Filter and view options"]')`, 200)
    await click(SWITCH, 600)
    if (await evaluate(`Boolean(document.querySelector('.hgt-filterpop'))`)) await ESC()
    check('back in the left menu', await waitFor(`__nav.state().railList && ${ROW}`, 4000))
    if (!(await evaluate(`Boolean(${BELL})`))) await click(`[...document.querySelectorAll('[data-slot=global-nav] .hgt-rail .hgt-agent')].find(b => /coder/i.test(b.textContent))`, 500)
    await sleep(300)

    // ── folded rail, medium, compact ──
    await evaluate('__nav.notify("Folded check")')
    await evaluate('__nav.setCollapsed(true)')
    await sleep(1200)
    s = await S()
    check('folded left menu: same replacements', s.tokens === 'bell settings' && (await badge()) === '1', { tokens: s.tokens, badge: await badge() })
    await shot('wide-folded-rail')
    await evaluate('__nav.setCollapsed(false)')
    await viewport(900, 700)
    await evaluate(`__nav.setLayout('medium')`)
    await sleep(600)
    s = await S()
    let f = await fits()
    check('medium 900×700: replacements in place, the row fits (input ≥ 96 px, no overlap)', s.tokens === 'bell settings' && f && f.inside && !f.overlap && !f.rowOverflow && f.input >= 96, { tokens: s.tokens, fit: f })
    await shot('medium-900')
    await viewport(420, 760)
    await evaluate(`__nav.setLayout('compact', { nav: true, sessions: false })`)
    await sleep(600)
    s = await S()
    check('compact 420×760, chats sheet closed: the app’s rows show (no stand-in on screen)', s.tokens === null && s.bell.visibility === 'visible' && s.settings.display !== 'none', { tokens: s.tokens, bell: s.bell, settings: s.settings })
    await shot('compact-nav-sheet')
    await evaluate(`__nav.setLayout('compact', { sessions: true })`)
    await sleep(600)
    s = await S()
    f = await fits()
    check('compact 420×760, chats sheet open: rows hidden, the row fits', s.tokens === 'bell settings' && f && f.inside && !f.overlap && !f.rowOverflow && f.input >= 96, { tokens: s.tokens, fit: f })
    await click(BELL, 260)
    s = await S()
    pr = await anchorBox()
    check('compact: the tray opens from Agent Deck’s bell, inside the window', s.open && near(s.tray?.anchor, pr) && s.tray.left >= 0 && s.tray.left + s.tray.width <= 420 && s.tray.top >= 0 && s.tray.top + s.tray.height <= 760, { tray: s.tray, want: pr })
    await shot('compact-tray')
    await ESC()
    await sleep(300)
    await viewport(1280, 800)
    await evaluate(`__nav.setLayout('wide')`)
    await sleep(600)

    // ── fallback: the app's foot changes shape ──
    await evaluate('__nav.setUpdate("available")')
    await evaluate('__nav.setContract(false)')
    await sleep(400)
    s = await S()
    items = await openGoto()
    check('contract gone: no stand-in bell, no Update item, every row shows', !(await evaluate(`Boolean(${BELL})`)) && s.tokens === null && s.bell.visibility === 'visible' && s.settings.display !== 'none' && s.update.display !== 'none' && !items.some(t => /update/i.test(t)) && items.filter(t => t === 'Settings').length === 1, { tokens: s.tokens, items })
    await closeGoto()
    await shot('fallback-contract-changed')
    await evaluate('__nav.setContract(true)')
    await sleep(400)
    s = await S()
    check('contract back: replacements return', (await evaluate(`Boolean(${BELL})`)) && s.tokens === 'bell update settings')
    await evaluate('__nav.setUpdate(null)')
    await sleep(200)

    // ── unload, reload ──
    await evaluate('__nav.unload()')
    await sleep(300)
    s = await S()
    const left = await evaluate(`document.querySelectorAll('.hgt-root').length`)
    check('unload: attribute, variables and style gone; every row back in the foot', s.tokens === null && Object.values(s.vars).every(v => v === '') && s.styles === 0 && left === 0 && s.bell.visibility === 'visible' && s.bell.position !== 'fixed' && s.bell.inFoot && s.settings.display !== 'none', { s, left })
    await click(HOSTBELL, 260)
    s = await S()
    const hb2 = await rectOf(HOSTBELL)
    check('after unload the app’s bell works natively', s.open && near(s.tray?.anchor, hb2), { tray: s.tray, row: hb2 })
    await ESC()
    await sleep(300)
    await shot('unloaded')
    await evaluate('__nav.notify("After reload")')
    await evaluate('__nav.load()')
    await waitFor('__nav.state().railList', 4000)
    await sleep(400)
    if (!(await evaluate(`Boolean(${BELL})`))) {
      s = await S()
      check('reload, no agent picked yet: Go-To is on screen, so only Settings hides', s.tokens === 'settings', { tokens: s.tokens })
      await click(`[...document.querySelectorAll('[data-slot=global-nav] .hgt-rail .hgt-agent')].find(b => /coder/i.test(b.textContent))`, 500)
      await waitFor(BELL)
      await sleep(200)
    }
    s = await S()
    check('reload: bell and Settings hide again, count live', s.tokens === 'bell settings' && (await badge()) === String(s.unseen) && s.unseen > 0, { tokens: s.tokens, badge: await badge(), unseen: s.unseen })
    await evaluate('__nav.unload()')
    await sleep(300)
    s = await S()
    check('final unload: nothing left', s.tokens === null && s.styles === 0 && (await evaluate(`document.querySelectorAll('.hgt-root').length`)) === 0)

    const errors = await evaluate('__probe.errors')
    check('no page errors or exceptions', errors.length === 0 && exceptions.length === 0 && consoleErrors.length === 0, { errors, exceptions, consoleErrors })
    check('no network beyond 127.0.0.1', external.length === 0, external)
    code = checks.every(c => c.ok) ? 0 : 1
  } catch (e) {
    check('navigation smoke ran to the end', false, String(e?.stack || e))
    code = 1
  }
  const failed = checks.filter(c => !c.ok)
  const results = {
    kind: 'FIXTURE: built desktop/plugin.js on demo/nav.html (a stand-in for the redesigned shell and its left-menu foot) in isolated headless Chrome; not the Hermes loader or the real app',
    when: new Date().toISOString(),
    browser: chrome.version,
    checks,
    passed: checks.length - failed.length,
    failed: failed.length,
    shots
  }
  writeFileSync(join(dir, 'results.json'), JSON.stringify(results, null, 2))
  console.log(`\nnav: ${results.passed}/${checks.length} checks passed · evidence: ${dir}`)
  cdp.close()
  return code
}
