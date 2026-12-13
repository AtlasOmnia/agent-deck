// Browser smoke for the animated companion: runs the BUILT desktop/plugin.js in an isolated headless
// Chrome (temporary profile, network limited to 127.0.0.1) on the fixture page demo/flight.html, drives it
// with real input (CDP mouse/keyboard) plus synthetic SDK chat events, and writes screenshots, motion
// sheets and results.json. FIXTURE: not the Hermes loader, not a live chat. Dependency-free.
//
//   npm run smoke:flight                     # full run, evidence under $TMPDIR/agent-deck-flight-smoke-*
//   node scripts/smoke-flight.mjs --out DIR  # choose the evidence folder
//   node scripts/smoke-flight.mjs --serve    # only serve the fixture page for a manual look
//   node scripts/smoke-flight.mjs --only nav # just the redesign navigation part (scripts/smoke-nav.mjs,
//                                            # demo/nav.html); --only flight skips it
// Options: --chrome PATH (or CHROME_PATH), --react-from DIR (or AGENT_DECK_REACT_FROM): a folder from
// which `react` and `react-dom` resolve; React's production CJS is wrapped as ESM locally (no network).
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, extname, join, normalize, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { runNav } from './smoke-nav.mjs'

process.env.NODE_ENV = 'production'
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const opt = name => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : undefined
}
const serveOnly = args.includes('--serve')
const only = opt('only')
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const out = resolve(opt('out') || join(process.env.TMPDIR || tmpdir(), `agent-deck-flight-smoke-${stamp}`))
const sleep = ms => new Promise(r => setTimeout(r, ms))

// ── React from a local install, wrapped as ESM ──────────────────────────────
function findReact() {
  const candidates = [opt('react-from'), process.env.AGENT_DECK_REACT_FROM, root, join(homedir(), '.hermes/hermes-agent/apps/desktop')].filter(Boolean)
  for (const dir of candidates) {
    try {
      const req = createRequire(join(resolve(dir), 'package.json'))
      req.resolve('react')
      req.resolve('react-dom/client')
      return { dir: resolve(dir), req }
    } catch {}
  }
  throw new Error(`React not found locally. Pass --react-from DIR (a folder where react and react-dom resolve). Tried: ${candidates.join(', ')}`)
}
function vendorReact() {
  const { dir, req } = findReact()
  const mods = new Map()
  const visit = file => {
    file = realpathSync(file)
    if (mods.has(file)) return mods.get(file).id
    const rec = { id: mods.size, deps: {}, src: '' }
    mods.set(file, rec)
    const src = readFileSync(file, 'utf8')
    const r = createRequire(file)
    for (const m of src.matchAll(/require\((['"])([^'"]+)\1\)/g)) {
      if (/\.(development|profiling)\.js$/.test(m[2])) continue
      rec.deps[m[2]] = visit(r.resolve(m[2]))
    }
    rec.src = src
    return rec.id
  }
  const entries = { react: 'react', 'react-jsx-runtime': 'react/jsx-runtime', 'react-dom-client': 'react-dom/client' }
  const ids = Object.fromEntries(Object.entries(entries).map(([k, spec]) => [k, visit(req.resolve(spec))]))
  const list = [...mods.values()]
  const bundle = [
    `// React production CJS from ${dir}, wrapped for the smoke fixture.`,
    `const process = { env: { NODE_ENV: 'production' } }`,
    `const defs = [\n${list.map(m => `function (module, exports, require) {\n${m.src}\n}`).join(',\n')}\n]`,
    `const deps = ${JSON.stringify(list.map(m => m.deps))}`,
    `const cache = []`,
    `function load(id) {\n  if (cache[id]) return cache[id].exports\n  const module = (cache[id] = { exports: {} })\n  defs[id].call(module.exports, module, module.exports, spec => {\n    if (!(spec in deps[id])) throw new Error('vendor: unresolved ' + spec)\n    return load(deps[id][spec])\n  })\n  return module.exports\n}`,
    ...Object.entries(ids).map(([k, id]) => `export const ${k.replace(/-/g, '_')} = load(${id})`)
  ].join('\n')
  const files = { 'bundle.mjs': bundle }
  for (const [k, spec] of Object.entries(entries)) {
    const names = Object.keys(req(spec)).filter(n => /^[A-Za-z_$][\w$]*$/.test(n) && n !== 'default')
    files[`${k}.mjs`] = `import { ${k.replace(/-/g, '_')} as m } from './bundle.mjs'\nexport default m\nexport const { ${names.join(', ')} } = m\n`
  }
  const version = JSON.parse(readFileSync(req.resolve('react/package.json'), 'utf8')).version
  return { files, dir, version }
}

// ── static server: repo root + /__vendor/ ───────────────────────────────────
function serve(vendor) {
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.png': 'image/png', '.json': 'application/json' }
  const server = createServer(async (req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname)
    if (path.startsWith('/__vendor/')) {
      const body = vendor.files[path.slice('/__vendor/'.length)]
      if (!body) return res.writeHead(404).end('not found')
      res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' })
      return res.end(body)
    }
    const file = normalize(join(root, path === '/' ? 'demo/flight.html' : path))
    if (!file.startsWith(root + sep)) return res.writeHead(403).end('forbidden')
    try {
      const body = await readFile(file)
      res.writeHead(200, { 'content-type': types[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' })
      res.end(body)
    } catch {
      res.writeHead(404).end('not found')
    }
  })
  return new Promise(r => server.listen(Number(opt('port') || 0), '127.0.0.1', () => r(server)))
}

// ── Chrome + CDP ────────────────────────────────────────────────────────────
function chromePath() {
  const list = [opt('chrome'), process.env.CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].filter(Boolean)
  const hit = list.find(p => existsSync(p))
  if (!hit) throw new Error('Chrome not found: pass --chrome PATH or set CHROME_PATH')
  return hit
}
async function launch(profile) {
  const bin = chromePath()
  const proc = spawn(bin, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-sync', '--disable-background-networking', '--disable-component-update', '--disable-default-apps',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
    '--mute-audio', '--autoplay-policy=no-user-gesture-required', '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1',
    '--window-size=1280,800', 'about:blank'
  ], { stdio: 'ignore' })
  const portFile = join(profile, 'DevToolsActivePort')
  for (let i = 0; i < 100 && !existsSync(portFile); i++) await sleep(100)
  if (!existsSync(portFile)) throw new Error('Chrome did not start (no DevToolsActivePort)')
  const [port, path] = readFileSync(portFile, 'utf8').trim().split('\n')
  const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()
  return { proc, ws: `ws://127.0.0.1:${port}${path}`, bin, version: version.Browser }
}
function connect(url) {
  const ws = new WebSocket(url)
  let next = 0
  const pending = new Map()
  const listeners = []
  ws.onmessage = e => {
    const msg = JSON.parse(e.data)
    if (msg.id && pending.has(msg.id)) {
      const { ok, fail, method } = pending.get(msg.id)
      pending.delete(msg.id)
      msg.error ? fail(new Error(`${method}: ${msg.error.message}`)) : ok(msg.result)
    } else if (msg.method) for (const fn of listeners) fn(msg)
  }
  const api = {
    send: (method, params = {}, sessionId) =>
      new Promise((ok, fail) => {
        const id = ++next
        pending.set(id, { ok, fail, method })
        ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
      }),
    on: fn => listeners.push(fn),
    close: () => ws.close()
  }
  return new Promise((ok, fail) => {
    ws.onopen = () => ok(api)
    ws.onerror = () => fail(new Error('CDP connect failed'))
  })
}

// ── run ─────────────────────────────────────────────────────────────────────
const vendor = vendorReact()
const server = await serve(vendor)
const base = `http://127.0.0.1:${server.address().port}`
if (serveOnly) {
  console.log(`Fixtures: ${base}/demo/flight.html#/  and  ${base}/demo/nav.html#/   (React ${vendor.version} from ${vendor.dir}; Ctrl-C to stop)`)
} else {
  mkdirSync(join(out, 'shots'), { recursive: true })
  const profile = join(out, 'chrome-profile')
  let chrome = null
  let code = 1
  try {
    chrome = await launch(profile)
    code = only === 'nav' ? 0 : await run(chrome)
    // The redesign navigation (Notifications, Scheduled reports, Update, Settings) on its own page.
    if (only !== 'flight') code = (await runNav({ connect, chrome, base, out, sleep })) || code
  } catch (e) {
    console.error('SMOKE ERROR', e?.stack || e)
  } finally {
    try {
      chrome?.proc.kill('SIGTERM')
    } catch {}
    await sleep(500)
    try {
      rmSync(profile, { recursive: true, force: true })
    } catch {}
    server.close()
  }
  process.exit(code)
}

async function run(chrome) {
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
  for (const d of ['Page', 'Runtime', 'Network', 'Performance']) await send(`${d}.enable`)
  const evaluate = async (expression, awaitPromise = true) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true })
    if (r.exceptionDetails) throw new Error(`evaluate failed: ${expression.slice(0, 80)} → ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`)
    return r.result.value
  }
  const viewport = async (width, height, dpr = 2) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: dpr, mobile: false })
  const shots = []
  const shot = async name => {
    const { data } = await send('Page.captureScreenshot', { format: 'png' })
    const file = join(out, 'shots', `${String(shots.length + 1).padStart(2, '0')}-${name}.png`)
    writeFileSync(file, Buffer.from(data, 'base64'))
    shots.push(file)
    return file
  }
  const sheet = async (name, promise) => {
    const url = await promise
    if (!url) return null
    const file = join(out, 'shots', `${String(shots.length + 1).padStart(2, '0')}-${name}.png`)
    writeFileSync(file, Buffer.from(url.split(',')[1], 'base64'))
    shots.push(file)
    return file
  }
  const mouse = async (x, y) => {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
  }
  const rectOf = finder => evaluate(`(() => { const el = ${finder}; if (!el) return null; el.scrollIntoView({ block: 'nearest' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`)
  const click = async finder => {
    const r = await rectOf(finder)
    if (!r) throw new Error(`nothing to click: ${finder}`)
    await mouse(r.x, r.y)
    await sleep(120)
  }
  const keyChar = async c => {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: c, text: c, unmodifiedText: c })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: c })
  }
  const keyNamed = async (key, code, vk, text) => {
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: vk })
    if (text) await send('Input.dispatchKeyEvent', { type: 'char', key, code, text, windowsVirtualKeyCode: vk })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk })
  }
  const metrics = async () => Object.fromEntries((await send('Performance.getMetrics')).metrics.map(m => [m.name, m.value]))
  const rafOver = async ms => {
    const a = await evaluate('__probe.raf')
    await sleep(ms)
    return (await evaluate('__probe.raf')) - a
  }
  const layer = () => evaluate('__fx.layer()')
  const box = () => evaluate('__fx.flyerBox()')
  const checks = []
  const check = (name, ok, detail) => {
    checks.push({ name, ok: Boolean(ok), detail })
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? `  ${JSON.stringify(detail)}` : ''}`)
  }
  const SWITCH = label => `[...document.querySelectorAll('button[role=switch]')].find(b => b.textContent.trim() === ${JSON.stringify(label)})`
  const FILTER = `document.querySelector('button[aria-label="Filter and view options"]')`
  const openFilter = async () => {
    if (!(await evaluate(`Boolean(document.querySelector('.hgt-filterpop'))`))) await click(FILTER)
  }
  const closeFilter = async () => {
    if (await evaluate(`Boolean(document.querySelector('.hgt-filterpop'))`)) await click(`document.querySelector('#main header')`)
  }
  const switchOn = label => evaluate(`(${SWITCH(label)})?.getAttribute('aria-checked') ?? null`)
  const setCompanion = async on => {
    await openFilter()
    if ((await switchOn('Animated companion')) !== String(on)) await click(SWITCH('Animated companion'))
    await closeFilter()
    await sleep(300)
  }
  const center = b => (b?.painted ? { x: (b.left + b.right) / 2, y: (b.top + b.bottom) / 2 } : null)
  const dist = (a, b) => (a && b ? Math.round(Math.hypot(a.x - b.x, a.y - b.y)) : null)
  // Overlap (CSS px²) between the painted flyer (every pixel above alpha 24: figure, rim, plumes, glows) and a box.
  const inter = (f, b) => (f?.painted && b ? Math.max(0, Math.min(f.right, b.right) - Math.max(f.left, b.left)) * Math.max(0, Math.min(f.bottom, b.bottom) - Math.max(f.top, b.top)) : 0)
  const gapTo = (f, b) => (f?.painted && b ? Math.round(Math.hypot(Math.max(0, b.left - f.right, f.left - b.right), Math.max(0, b.top - f.bottom, f.top - b.bottom))) : null)
  async function clearance() {
    const f = await box()
    const k = await evaluate('__fx.keepBoxes()')
    return { flyer: f, reply: inter(f, k.reply), prompt: inter(f, k.prompt), composer: inter(f, k.composer), gapToReply: gapTo(f, k.reply), boxes: k }
  }
  const clipShot = async (name, region) => {
    const { data } = await send('Page.captureScreenshot', { format: 'png', clip: { ...region, scale: 1 } })
    const file = join(out, 'shots', `${String(shots.length + 1).padStart(2, '0')}-${name}.png`)
    writeFileSync(file, Buffer.from(data, 'base64'))
    shots.push(file)
    return file
  }

  // Same load for every mode: real keys into the composer, wheel scrolls over the thread, a reply stream.
  async function loadRun(name, ms = 4000) {
    await evaluate('__fx.resetThread(); __fx.clearComposer()')
    await click(`document.querySelector('[data-slot="composer-rich-input"]')`)
    await send('HeapProfiler.collectGarbage').catch(() => {})
    const m0 = await metrics()
    await evaluate('__fx.send()')
    await sleep(200)
    await evaluate('__fx.start()')
    await evaluate('__fx.startMeter()')
    const t0 = Date.now()
    let i = 0
    while (Date.now() - t0 < ms) {
      i++
      await keyChar('abcdefghijklmnopqrstuvwxyz '[i % 27])
      if (i % 2 === 0) await evaluate(`__fx.delta(' word${i}')`)
      if (i % 5 === 0) await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 700, y: 300, deltaX: 0, deltaY: i % 10 ? -90 : 90 })
      await sleep(40)
    }
    const meter = await evaluate('__fx.stopMeter()')
    await evaluate(`__fx.complete()`)
    const m1 = await metrics()
    await send('HeapProfiler.collectGarbage').catch(() => {})
    await sleep(300)
    const m2 = await metrics()
    const wall = (Date.now() - t0) / 1000
    const result = {
      name,
      ...meter,
      mainThreadBusyPct: Math.round(((m1.TaskDuration - m0.TaskDuration) / wall) * 1000) / 10,
      scriptMsPerSec: Math.round(((m1.ScriptDuration - m0.ScriptDuration) / wall) * 10000) / 10,
      layoutMsPerSec: Math.round(((m1.LayoutDuration - m0.LayoutDuration) / wall) * 10000) / 10,
      heapMBAfterGC: Math.round((m2.JSHeapUsedSize / 1048576) * 10) / 10,
      domNodes: m2.Nodes
    }
    console.log('LOAD', JSON.stringify(result))
    return result
  }

  // ── open the fixture ──
  await viewport(1280, 800)
  await send('Page.navigate', { url: `${base}/demo/flight.html#/` })
  for (let i = 0; i < 100 && !(await evaluate('Boolean(window.__fxReady)').catch(() => false)); i++) await sleep(100)
  check('fixture loaded the built plugin', await evaluate('Boolean(window.__fxReady)'))
  await sleep(1500)
  const bundleSha = createHash('sha256').update(readFileSync(join(root, 'desktop/plugin.js'))).digest('hex')
  // The renderer's own frame pacing with an empty loop: headless pacing caps every fps figure below.
  const rendererFps = await evaluate(`new Promise(r => { let n = 0; const t0 = performance.now(); const f = () => { n++; if (performance.now() - t0 < 1000) __probe.orig.raf(f); else r(n) }; __probe.orig.raf(f) })`)
  console.log(`renderer baseline: ${rendererFps} frames/s with an empty rAF loop`)

  // S1: off by default, zero work
  check('companion off by default: no layer', (await layer()).count === 0)
  check('off: no gateway/event listeners registered', (await evaluate('__fx.listeners()')) === 0)
  await openFilter()
  check('settings: "Animated companion" switch present and off', (await switchOn('Animated companion')) === 'false')
  check('settings: no companion options while off', !(await evaluate(`Boolean(document.querySelector('[aria-label="Animated companion options"]'))`)))
  await shot('settings-off')
  await closeFilter()
  const quietOff = await rafOver(1500)
  check('off: no animation frames while idle (1.5 s)', quietOff === 0, { raf: quietOff })
  const loadOffBefore = await loadRun('off-before')

  // S2: enable from the keyboard
  await evaluate('__fx.resetThread(); __fx.clearComposer()')
  await openFilter()
  await evaluate(`(${SWITCH('Animated companion')}).focus()`)
  await keyNamed('Enter', 'Enter', 13, '\r')
  await sleep(300)
  check('keyboard: Enter on the focused switch turns the companion on', (await switchOn('Animated companion')) === 'true')
  const defaults = await evaluate(`(() => {
    const g = label => [...document.querySelectorAll('[role=radiogroup][aria-label="' + label + '"] [role=radio]')].find(b => b.getAttribute('aria-checked') === 'true')?.textContent.trim()
    return { character: g('Companion character'), size: g('Companion size'), activity: g('Companion activity'), sound: (${SWITCH('Companion sound')})?.getAttribute('aria-checked') }
  })()`)
  check('settings: options shown with defaults Kestrel/Medium/Normal/sound off', defaults.character === 'Kestrel' && defaults.size === 'Medium' && defaults.activity === 'Normal' && defaults.sound === 'false', defaults)
  const pop = await evaluate(`(() => { const p = document.querySelector('.hgt-filterpop'); const cs = getComputedStyle(p); const r = p.getBoundingClientRect(); return { overflowY: cs.overflowY, maxHeight: cs.maxHeight, scrollH: p.scrollHeight, clientH: p.clientHeight, bottom: Math.round(r.bottom), vh: innerHeight } })()`)
  check('settings: popover scrolls and fits the viewport', pop.overflowY === 'auto' && pop.bottom <= pop.vh, pop)
  await shot('settings-on')
  await closeFilter()
  await sleep(700)
  const L = await layer()
  check('on: exactly one overlay layer with one canvas', L.count === 1 && L.canvases === 1, L)
  check('layer: click-through, aria-hidden, inert, no focusable children, no text', L.pointerEvents === 'none' && L.ariaHidden === 'true' && L.inert && L.tabbable === 0 && L.text === 0 && L.position === 'fixed', L)
  check('on: event listeners registered for the focused chat', (await evaluate('__fx.listeners()')) > 0)
  const idleBox = await box()
  check('idle: flyer painted inside the viewport', idleBox?.painted > 0 && idleBox.left >= 0 && idleBox.right <= 1280 && idleBox.bottom <= 800, idleBox)
  await shot('idle')

  // S3: typing → send → thinking → stream → complete, then error
  await click(`document.querySelector('[data-slot="composer-rich-input"]')`)
  for (const c of 'hello flyer') {
    await keyChar(c)
    await sleep(70)
  }
  await sleep(1100)
  const anchors = await evaluate('__fx.anchors()')
  const typingBox = await box()
  const composerPoint = { x: anchors.composer.left + (anchors.composer.right - anchors.composer.left) * 0.8, y: anchors.composer.top }
  check('typing: flyer approaches the composer', dist(center(typingBox), composerPoint) < 220, { flyer: center(typingBox), aim: composerPoint, distance: dist(center(typingBox), composerPoint) })
  await shot('typing')
  check('typing: composer keeps focus and the typed text', await evaluate(`document.activeElement === document.querySelector('[data-slot="composer-rich-input"]') && document.querySelector('[data-slot="composer-rich-input"]').textContent === 'hello flyer'`))
  // The bolt in real frames: sample the painted canvas on every frame for 900 ms after send (in the page),
  // while taking three clipped screenshots of the flyer and the composer.
  const bodyBox = await box()
  const reachOf = b => (bodyBox?.painted && b?.painted ? Math.max(bodyBox.left - b.left, b.right - bodyBox.right, bodyBox.top - b.top, b.bottom - bodyBox.bottom) : 0)
  const blastRegion = bodyBox?.painted ? { x: Math.max(0, Math.min(bodyBox.left - 140, 1280 - 320)), y: Math.max(0, Math.min(bodyBox.top - 90, 800 - 280)), width: 320, height: 280 } : { x: 0, y: 0, width: 400, height: 400 }
  await evaluate('__fx.send()')
  const blastSamples = evaluate('__fx.sampleBoxes(900)')
  const blastSheet = evaluate(`__fx.regionSheet(${JSON.stringify(blastRegion)}, 15, 60)`)
  await sleep(120)
  for (const k of 'abc') await clipShot(`send-blast-${k}`, blastRegion)
  await sheet('send-blast-sheet', blastSheet)
  const blast = { frames: 0, framesWithBolt: 0, maxReach: 0, firstMs: null, lastMs: null }
  for (const b of await blastSamples) {
    blast.frames++
    const r = reachOf(b)
    blast.maxReach = Math.max(blast.maxReach, r)
    if (r >= 24) {
      blast.framesWithBolt++
      blast.firstMs ??= b.t
      blast.lastMs = b.t
    }
  }
  check('send: the bolt and its impact are visible in real frames (painted area ≥ 24 px past the figure in ≥ 3 frames)', blast.framesWithBolt >= 3, { ...blast, body: bodyBox })
  await sleep(150)
  await shot('send-patrol')
  await evaluate('__fx.start()')
  await sleep(500)
  const streamSheet = evaluate('__fx.motionSheet(12, 90)')
  for (let i = 0; i < 30; i++) {
    await evaluate(`__fx.delta(' token${i}')`)
    await sleep(45)
  }
  await sheet('motion-stream', streamSheet)
  await sleep(2000) // let the trailing burst land and its sparks fade, so the box below is the figure alone
  const streamClear = await clearance()
  const streamBox = streamClear.flyer
  check('stream: flyer perches beside the streaming reply (≤ 160 px away) without covering it or the composer', streamClear.gapToReply != null && streamClear.gapToReply <= 160 && streamClear.reply === 0 && streamClear.composer === 0, { gap: streamClear.gapToReply, overlap: { reply: streamClear.reply, composer: streamClear.composer }, flyer: streamBox, reply: streamClear.boxes.reply })
  await shot('stream')
  const fp = center(streamBox)
  const under = fp ? await evaluate(`(() => { const el = document.elementFromPoint(${fp.x}, ${fp.y}); return el ? (el.closest('[data-agent-deck-flight]') ? 'LAYER' : el.tagName + (el.dataset.slot ? '[' + el.dataset.slot + ']' : '')) : null })()`) : null
  check('click-through: element under the flyer is the page, not the layer', under && under !== 'LAYER', { under })
  // The completion roll in real frames: sample for 1.1 s; screenshots of the first three samples.
  const restBox = await box()
  const area = b => (b?.painted ? (b.right - b.left) * (b.bottom - b.top) : 0)
  const rollRegion = restBox?.painted ? { x: Math.max(0, Math.min(restBox.left - 100, 1280 - 280)), y: Math.max(0, restBox.top - 130), width: 280, height: 280 } : { x: 0, y: 0, width: 400, height: 400 }
  await evaluate(`__fx.complete()`)
  const rollSamples = evaluate('__fx.sampleBoxes(1100)')
  for (const k of 'abc') await clipShot(`roll-frame-${k}`, rollRegion)
  const roll = { maxAreaRatio: 0, maxLiftPx: 0, samples: 0 }
  for (const b of await rollSamples) {
    roll.samples++
    if (b?.painted && restBox?.painted) {
      roll.maxAreaRatio = Math.max(roll.maxAreaRatio, Math.round((area(b) / area(restBox)) * 100) / 100)
      roll.maxLiftPx = Math.max(roll.maxLiftPx, restBox.top - b.top)
    }
  }
  check('complete: the roll is visible in real frames (lifted ≥ 12 px with afterimages: painted area ≥ 1.3× at rest)', roll.maxAreaRatio >= 1.3 && roll.maxLiftPx >= 12, { ...roll, rest: restBox })
  await sleep(600)
  await evaluate('__fx.send()')
  await sleep(250)
  await evaluate('__fx.start()')
  for (let i = 0; i < 6; i++) await evaluate(`__fx.delta(' again${i}')`)
  await sleep(300)
  const completeSheet = evaluate('__fx.motionSheet(12, 90)')
  await evaluate(`__fx.complete()`)
  await sheet('motion-complete', completeSheet)
  await sleep(1400)
  await shot('complete-end')
  await evaluate('__fx.send()')
  await sleep(300)
  await evaluate('__fx.start()')
  for (let i = 0; i < 4; i++) await evaluate(`__fx.delta(' e${i}')`)
  await sleep(200)
  await evaluate(`__fx.complete('error')`)
  await sleep(350)
  await shot('error')
  check('focus: composer still focused after the whole sequence', await evaluate(`document.activeElement === document.querySelector('[data-slot="composer-rich-input"]')`))

  // S4: guards in the real renderer: once at rest, rejected events cause no frames
  await sleep(7500)
  const rest = await rafOver(1000)
  check('rest: no frames once the flyer is idle and settled', rest <= 1, { raf: rest })
  const hash0 = await evaluate('__fx.textHash()')
  const bad = await evaluate(`(() => {
    let n = 0
    for (let i = 0; i < 20; i++) n += __fx.emit('message.delta', { turn_id: 'x' }, { session_id: 'rt-other' })
    for (let i = 0; i < 20; i++) n += __fx.emit('message.delta', { turn_id: 'x' }, { replayed: true })
    for (let i = 0; i < 20; i++) n += __fx.emit('message.start', { turn_id: 'y' }, { session_id: undefined })
    for (let i = 0; i < 10; i++) n += __fx.emit('message.delta', { turn_id: 'z' }, { connectionId: 'remote-2' })
    return n
  })()`)
  const badRaf = await rafOver(1000)
  check('guards: foreign, replayed, session-less and other-connection events make no frames', bad > 0 && badRaf <= 1, { delivered: bad, raf: badRaf })
  await evaluate(`__fx.emit('message.start', { turn_id: 'ok-1' })`)
  const goodRaf = await rafOver(600)
  check('guards (positive control): a focused-chat event wakes the flyer', goodRaf > 0, { raf: goodRaf })
  await evaluate(`__fx.emit('message.complete', { turn_id: 'ok-1', status: 'interrupted' })`)
  check('privacy: plugin changed no thread or composer text', (await evaluate('__fx.textHash()')) === hash0)

  // S5: same load with the companion on
  const loadOn = await loadRun('on')

  // S6: a really hidden page (another tab in front) draws nothing; the flyer resumes when shown
  const { targetId: cover } = await cdp.send('Target.createTarget', { url: 'about:blank' })
  await cdp.send('Target.activateTarget', { targetId: cover })
  await sleep(300)
  const hiddenState = await evaluate('document.visibilityState')
  const hidden0 = await evaluate('({ hash: __fx.canvasHash(), raf: __probe.raf, timeouts: __probe.timeouts })')
  await evaluate('__fx.send(); __fx.start()')
  for (let i = 0; i < 20; i++) {
    await evaluate(`__fx.delta(' h${i}')`)
    await sleep(50)
  }
  await sleep(300)
  const hidden1 = await evaluate('({ hash: __fx.canvasHash(), raf: __probe.raf, timeouts: __probe.timeouts })')
  check('hidden tab: canvas unchanged while a reply streams', hiddenState === 'hidden' && hidden0.hash === hidden1.hash, { visibility: hiddenState, frameRequests: hidden1.raf - hidden0.raf, timeouts: hidden1.timeouts - hidden0.timeouts })
  await cdp.send('Target.activateTarget', { targetId })
  await cdp.send('Target.closeTarget', { targetId: cover })
  await sleep(300)
  await evaluate(`__fx.delta(' back')`)
  const backRaf = await rafOver(600)
  check('visible again: flyer resumes', (await evaluate('document.visibilityState')) === 'visible' && backRaf > 0, { raf: backRaf })
  await evaluate(`__fx.complete()`)

  // S7: reduced motion
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await sleep(300)
  const reduced = await (async () => {
    const a = await evaluate('__probe.raf')
    await evaluate('__fx.send()')
    await sleep(300)
    await evaluate('__fx.start()')
    for (let i = 0; i < 30; i++) {
      await evaluate(`__fx.delta(' r${i}')`)
      await sleep(50)
    }
    return (await evaluate('__probe.raf')) - a
  })()
  await shot('reduced-motion')
  await evaluate(`__fx.complete()`)
  check('reduced motion: few frames under a full stream (≤ 30 in ~2.4 s)', reduced <= 30, { raf: reduced })
  check('reduced motion: flyer still shown', (await box())?.painted > 0)
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] })

  // S8: narrow viewport
  await evaluate(`document.body.classList.add('narrow')`)
  await viewport(420, 760)
  await sleep(500)
  await click(`document.querySelector('[data-slot="composer-rich-input"]')`)
  for (const c of 'narrow') {
    await keyChar(c)
    await sleep(70)
  }
  await sleep(1000)
  const nl = await layer()
  const nb = await box()
  check('narrow: layer canvas follows the viewport', nl.canvas?.cssW === 420 && nl.canvas?.cssH === 760, nl.canvas)
  check('narrow: flyer stays inside the viewport', nb?.painted > 0 && nb.left >= 0 && nb.right <= 420 && nb.top >= 0 && nb.bottom <= 760, nb)
  await shot('narrow')
  await evaluate(`document.body.classList.remove('narrow'); __fx.clearComposer()`)
  await viewport(1280, 800)
  await sleep(400)

  // S8b: clearance matrix: at desktop, mid and narrow sizes the perched and idle flyer keeps off the newest
  // reply, the newest prompt and the composer; when the reply fills a narrow view it retreats to the edge.
  const clearRuns = []
  const none = c => c.reply === 0 && c.prompt === 0 && c.composer === 0
  for (const [w, h] of [[1280, 800], [900, 700], [420, 760]]) {
    const tag = `${w}x${h}`
    await evaluate(`document.body.classList.toggle('narrow', ${w < 560}); __fx.resetThread(); __fx.clearComposer()`)
    await viewport(w, h)
    await sleep(600)
    await click(`document.querySelector('[data-slot="composer-rich-input"]')`)
    for (const c of 'clear') {
      await keyChar(c)
      await sleep(70)
    }
    await sleep(1500)
    const typing = await clearance()
    check(`clearance ${tag}: typing perch keeps off the composer and the newest messages`, none(typing), { reply: typing.reply, prompt: typing.prompt, composer: typing.composer, flyer: typing.flyer })
    await evaluate('__fx.send()')
    await sleep(300)
    await evaluate('__fx.start()')
    for (let i = 0; i < 24; i++) {
      await evaluate(`__fx.delta(' clear${i}')`)
      await sleep(60)
    }
    await sleep(2000)
    const stream = await clearance()
    check(`clearance ${tag}: stream perch keeps off the reply, prompt and composer`, none(stream), { reply: stream.reply, prompt: stream.prompt, composer: stream.composer, gap: stream.gapToReply, flyer: stream.flyer })
    await shot(`clear-${tag}-stream`)
    await evaluate('__fx.complete()')
    await sleep(3200)
    const idle = await clearance()
    check(`clearance ${tag}: idle after completion keeps off the reply, prompt and composer`, none(idle), { reply: idle.reply, prompt: idle.prompt, composer: idle.composer, flyer: idle.flyer })
    await shot(`clear-${tag}-idle`)
    // Scroll the thread so the newest reply slides to where the flyer rests: it moves off once scrolling settles.
    const fc = center(idle.flyer)
    await evaluate(`(() => { const t = document.querySelector('[data-slot="thread"]'); t.scrollTop = Math.max(0, t.scrollTop - 220) })()`)
    await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: Math.round(w / 2), y: Math.round(h / 2), deltaX: 0, deltaY: -60 })
    await sleep(1800)
    const scrolled = await clearance()
    check(`clearance ${tag}: after scrolling the resting flyer still keeps off the newest messages and composer`, none(scrolled), { reply: scrolled.reply, prompt: scrolled.prompt, composer: scrolled.composer, flyer: scrolled.flyer, before: fc })
    clearRuns.push({ size: tag, typing, stream, idle, scrolled })
  }
  // Narrow and filled: a reply taller than the view leaves no clear spot, so the flyer retreats to the right edge.
  await evaluate(`__fx.resetThread(); __fx.clearComposer()`)
  await evaluate('__fx.send()')
  await sleep(300)
  await evaluate('__fx.start()')
  for (let i = 0; i < 70; i++) await evaluate(`__fx.delta(' a long streamed reply that fills the narrow view${i}')`)
  await evaluate(`(() => { const t = document.querySelector('[data-slot="thread"]'); t.scrollTop = t.scrollHeight })()`)
  await evaluate(`__fx.delta(' end')`)
  await sleep(2200)
  const filled = await clearance()
  const fk = filled.boxes
  const fullH = fk.reply ? fk.reply.bottom - fk.reply.top : 0
  const overW = filled.flyer?.painted && fk.reply ? Math.max(0, Math.min(filled.flyer.right, fk.reply.right) - Math.max(filled.flyer.left, fk.reply.left)) : null
  check('clearance 420x760 filled: edge retreat (right edge, ≤ 6 px into the reply text box, off the composer)', filled.flyer?.painted > 0 && filled.flyer.right >= 418 && overW != null && overW <= 6 && filled.composer === 0, { replyVisibleHeight: fullH, overlapWidthPx: overW, overlapArea: filled.reply, flyer: filled.flyer, reply: fk.reply })
  await shot('clear-420x760-filled-edge')
  await evaluate('__fx.complete()')
  await sleep(600)
  await evaluate(`document.body.classList.remove('narrow'); __fx.resetThread(); __fx.clearComposer()`)
  await viewport(1280, 800)
  await sleep(400)

  // S9: missing and ambiguous anchors
  await evaluate('__fx.removeThread()')
  await evaluate('__fx.send()')
  await sleep(200)
  await evaluate('__fx.start()')
  for (let i = 0; i < 10; i++) await evaluate(`__fx.delta(' m${i}')`)
  await sleep(600)
  const mb = await box()
  check('missing thread anchor: flyer keeps flying inside the viewport', mb?.painted > 0 && mb.left >= 0 && mb.right <= 1280, mb)
  await evaluate(`__fx.complete(); __fx.restoreThread()`)
  await evaluate(`(() => { const c = document.querySelector('[data-slot="composer-root"]').cloneNode(true); c.id = 'dup'; document.getElementById('main').append(c) })()`)
  await click(`document.querySelector('[data-slot="composer-rich-input"]')`)
  for (const c of 'two') await keyChar(c)
  await sleep(400)
  await evaluate(`document.getElementById('dup').remove(); __fx.clearComposer()`)
  check('missing/ambiguous anchors: no page errors so far', (await evaluate('__probe.errors.length')) === 0 && exceptions.length === 0, { errors: await evaluate('__probe.errors'), exceptions })

  // S10: navigation
  await evaluate(`location.hash = '#/settings'`)
  await sleep(400)
  check('navigation to a page route removes the flyer', (await layer()).count === 0)
  await evaluate(`location.hash = '#/'`)
  await sleep(400)
  check('back on a chat route the flyer returns', (await layer()).count === 1)

  // S11: off again (mouse), then the same load
  await setCompanion(false)
  check('disable: layer removed', (await layer()).count === 0)
  check('disable: event listeners removed', (await evaluate('__fx.listeners()')) === 0)
  const quietOff2 = await rafOver(1500)
  check('disable: no animation frames afterwards (1.5 s)', quietOff2 === 0, { raf: quietOff2 })
  const loadOffAfter = await loadRun('off-after')

  // S12: reset view turns it off
  await setCompanion(true)
  check('re-enable by mouse: layer back', (await layer()).count === 1)
  await openFilter()
  await click(`[...document.querySelectorAll('.hgt-filterpop button')].find(b => b.textContent.trim() === 'Reset view to defaults')`)
  await sleep(300)
  await openFilter()
  check('reset view: switch back to off', (await switchOn('Animated companion')) === 'false')
  await closeFilter()
  check('reset view: layer removed and listeners gone', (await layer()).count === 0 && (await evaluate('__fx.listeners()')) === 0)

  // S13: sound is opt-in and closed on disable
  const audio0 = await evaluate('({ made: __probe.audioMade, closed: __probe.audioClosed })')
  check('sound off by default: no AudioContext created so far', audio0.made === 0, audio0)
  await setCompanion(true)
  await openFilter()
  await click(SWITCH('Companion sound'))
  await closeFilter()
  await sleep(300)
  await evaluate('__fx.send()')
  await sleep(500)
  await evaluate('__fx.start(); __fx.delta(); __fx.complete()')
  await sleep(1200)
  const audio1 = await evaluate('({ made: __probe.audioMade, closed: __probe.audioClosed })')
  await setCompanion(false)
  await sleep(200)
  const audio2 = await evaluate('({ made: __probe.audioMade, closed: __probe.audioClosed })')
  check('sound on: an AudioContext is created lazily and closed on disable', audio1.made >= 1 && audio2.closed >= audio2.made, { during: audio1, after: audio2 })

  // S14: unload and reload with the companion on
  await setCompanion(true)
  await evaluate('__fx.unload()')
  await sleep(200)
  const afterUnload = { layer: (await layer()).count, listeners: await evaluate('__fx.listeners()'), styles: await evaluate(`document.querySelectorAll('style[data-hgt]').length`) }
  const unloadRaf = await rafOver(1500)
  check('unload: zero layers, listeners, page styles and frames', afterUnload.layer === 0 && afterUnload.listeners === 0 && afterUnload.styles === 0 && unloadRaf === 0, { ...afterUnload, raf: unloadRaf })
  await evaluate('__fx.load()')
  await sleep(1200)
  check('reload: setting persisted, flyer back', (await layer()).count === 1)
  await evaluate('__fx.unload()')
  await sleep(200)
  check('final unload: nothing left', (await layer()).count === 0 && (await rafOver(1000)) === 0)

  // Totals
  const errors = await evaluate('__probe.errors')
  check('no page errors or exceptions', errors.length === 0 && exceptions.length === 0 && consoleErrors.length === 0, { errors, exceptions, consoleErrors })
  check('no network beyond 127.0.0.1', external.length === 0, external)
  const slack = (on, off, k, add) => on <= Math.max(off * k, off + add)
  const offWorst = (a, b) => Math.max(a ?? 0, b ?? 0)
  check('responsiveness: frame gap p95 on ≈ off', slack(loadOn.frameGapP95, offWorst(loadOffBefore.frameGapP95, loadOffAfter.frameGapP95), 1.5, 8), { on: loadOn.frameGapP95, off: [loadOffBefore.frameGapP95, loadOffAfter.frameGapP95] })
  check('responsiveness: input-to-frame p95 on ≈ off', slack(loadOn.inputLagP95, offWorst(loadOffBefore.inputLagP95, loadOffAfter.inputLagP95), 1.5, 16), { on: loadOn.inputLagP95, off: [loadOffBefore.inputLagP95, loadOffAfter.inputLagP95] })
  check('responsiveness: no frames over 50 ms beyond off', loadOn.framesOver50ms <= offWorst(loadOffBefore.framesOver50ms, loadOffAfter.framesOver50ms) + 2, { on: loadOn.framesOver50ms, off: [loadOffBefore.framesOver50ms, loadOffAfter.framesOver50ms] })
  check('flyer frame rate bounded (page rAF ≤ 36/s under load)', loadOn.pageRafPerSec <= 36, { pageRafPerSec: loadOn.pageRafPerSec })

  const failed = checks.filter(c => !c.ok)
  const results = {
    kind: 'FIXTURE: built desktop/plugin.js in isolated headless Chrome with synthetic SDK events (not the Hermes loader, not a live chat)',
    when: new Date().toISOString(),
    bundle: { file: 'desktop/plugin.js', sha256: bundleSha },
    browser: chrome.version,
    react: { version: vendor.version, from: vendor.dir },
    viewport: '1280x800 @2x (narrow 420x760 @2x)',
    rendererBaselineFps: rendererFps,
    load: { offBefore: loadOffBefore, on: loadOn, offAfter: loadOffAfter },
    clearance: clearRuns.map(r => Object.fromEntries(['size', 'typing', 'stream', 'idle', 'scrolled'].map(k => [k, k === 'size' ? r[k] : { flyer: r[k].flyer, overlap: { reply: r[k].reply, prompt: r[k].prompt, composer: r[k].composer }, gapToReply: r[k].gapToReply, boxes: r[k].boxes }]))),
    checks,
    passed: checks.length - failed.length,
    failed: failed.length,
    shots
  }
  writeFileSync(join(out, 'results.json'), JSON.stringify(results, null, 2))
  console.log(`\n${results.passed}/${checks.length} checks passed · evidence: ${out}`)
  cdp.close()
  return failed.length ? 1 : 0
}
