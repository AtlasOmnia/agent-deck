// Agent Deck, by Atlas Omnia — desktop half: data adapter, React views, registration.
// Imports are limited to what the desktop plugin loader allows: the SDK, React and the JSX runtime.
// scripts/build.mjs inlines ./core.mjs and writes desktop/plugin.js (the file the app loads).
import * as SDK from '@hermes/plugin-sdk'
import { jsx, jsxs, Fragment } from 'react/jsx-runtime'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import * as C from './core.mjs'
import * as Flight from './flight.mjs'

const PLUGIN_ID = 'hermes-goto'
const PANE_ID = `${PLUGIN_ID}:agents`
const FRONTED_KEY = 'fronted.v1'
const LIST_TIMEOUT = 60000
const RPC_TIMEOUT = 20000
const TWO_COLUMN_MIN = 520
// Concept C: the chats column shows only while the conversation keeps this much room; below it the
// agent list and an agent's chats share one column (click an agent, then "All agents" to go back).
const MIN_CONVERSATION = 560
const DECK_PATH = '/agent-deck'
const CHATS_WIDTH = 300
const nowSec = () => Date.now() / 1000
const tz = () => new Date().getTimezoneOffset()

// ── data + state ─────────────────────────────────────────────────────────────

function createModel(ctx) {
  const host = SDK.host
  const listeners = new Set()
  const timers = new Set()
  let disposed = false
  let rosterSeq = 0
  let routes = []

  let raw = null
  try {
    raw = ctx.storage.get(C.PREFS_KEY, null)
  } catch {}
  const firstRun = raw == null
  let state = {
    prefs: C.normalizePrefs(raw, nowSec()),
    agents: [],
    roster: { status: 'idle', error: null },
    avatars: {},
    selected: null,
    view: 'list',
    sessions: {},
    live: {},
    sessionLive: {},
    inbox: { status: 'idle', items: [], unread: 0 },
    query: '',
    chatQuery: '',
    edit: false,
    menu: null,
    focused: host?.state?.focusedStoredSessionId?.get?.() ?? null,
    chatsPane: 0,
    hostPins: null,
    windowProfile: host?.state?.profile?.get?.() ?? '',
    chatsFit: true,
    // The agent list is showing inside the app's left menu (redesign), and whether that menu is folded.
    railMounted: false,
    railCollapsed: false,
    // Pane visibility from the host (true until it says otherwise, so older desktops behave as before).
    agentsOnScreen: true,
    coreListOnScreen: false
  }
  if (firstRun) persist(state.prefs)

  function emit() {
    for (const fn of [...listeners]) {
      try {
        fn()
      } catch {}
    }
  }
  function set(patch) {
    if (disposed) return
    state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) }
    emit()
  }
  function persist(prefs) {
    try {
      ctx.storage.set(C.PREFS_KEY, prefs)
    } catch {}
  }
  const storedPrefs = () => {
    try {
      return C.normalizePrefs(ctx.storage.get(C.PREFS_KEY, null), state.prefs.installedAt)
    } catch {
      return null
    }
  }
  function setPrefs(next) {
    if (next === state.prefs) return
    next = C.adoptNewerPinEdits(next, storedPrefs())
    persist(next)
    set({ prefs: next })
    if (next.tuckNav !== prevTuck) syncNavPrefs()
  }
  const notify = (kind, message) => {
    try {
      host.notify?.({ kind, message })
    } catch {}
  }
  const later = (fn, ms) => {
    const t = setTimeout(() => {
      timers.delete(t)
      if (!disposed) fn()
    }, ms)
    timers.add(t)
    return t
  }
  const every = (fn, ms) => {
    const t = setInterval(() => !disposed && fn(), ms)
    timers.add(t)
    return t
  }

  const windowConnection = () => host?.state?.connectionId?.get?.() ?? null
  function windowRoute() {
    const profile = host?.state?.profile?.get?.() || 'default'
    const conn = windowConnection()
    return (
      routes.find(r => r.profile === profile && r.targetProfile === profile && (!conn || r.connectionId === conn)) ||
      routes.find(r => r.profile === profile) ||
      routes[0] ||
      null
    )
  }
  const agentByKey = key => state.agents.find(a => a.key === key) || null
  const sameAsWindow = agent => agent && agent.profile === (host?.state?.profile?.get?.() || '') && (!windowConnection() || agent.connectionId === windowConnection())

  async function rpc(route, method, params, timeout = RPC_TIMEOUT, foreground = false) {
    if (!route) throw Error('No route')
    return host.requestProfile(route, method, params, timeout, foreground ? { spawnPriority: 'foreground' } : undefined)
  }

  // Roster: one profiles.list through the window's own route (never a per-agent backend).
  async function refreshRoster() {
    const seq = ++rosterSeq
    set(s => ({ roster: { status: s.agents.length ? 'ready' : 'loading', error: null } }))
    try {
      routes = (await host.profileRoutes()) || []
      const route = windowRoute()
      if (!route) throw Error('No connection route for this window')
      const reply = await rpc(route, 'profiles.list', { include_sessions: true }, LIST_TIMEOUT)
      if (disposed || seq !== rosterSeq) return
      const agents = C.buildAgents(reply, routes, route.connectionId)
      set({ agents, roster: { status: 'ready', error: null } })
      if (!state.selected && agents.length) {
        // Start with this window's own agent selected, so the chats column is never empty.
        const own = host?.state?.profile?.get?.() || 'default'
        const pick = agents.find(a => a.profile === own) || agents[0]
        set({ selected: pick.key })
        void loadSessions(pick.key)
      }
      void loadAvatars(agents, seq)
      void refreshPins()
      void refreshLive()
    } catch (error) {
      if (disposed || seq !== rosterSeq) return
      set(s => ({ roster: { status: s.agents.length ? 'ready' : 'error', error: error?.message || 'Could not load agents' } }))
    }
  }

  const avatarTried = new Set()
  async function loadAvatars(agents, seq) {
    const queue = agents.filter(a => a.hasAvatar && !avatarTried.has(a.key))
    let next = 0
    const worker = async () => {
      while (!disposed && seq === rosterSeq && next < queue.length) {
        const a = queue[next++]
        avatarTried.add(a.key)
        try {
          const reply = await host.request('profiles.get_asset', { name: a.profile, asset: 'avatar' })
          const data = C.safeAvatar(reply)
          if (data) set(s => ({ avatars: { ...s.avatars, [a.key]: data } }))
        } catch {}
      }
    }
    await Promise.all([worker(), worker(), worker()])
  }

  // Sessions of one agent (on open, then every 30 s while it stays selected).
  async function loadSessions(key) {
    const agent = agentByKey(key)
    if (!agent) return
    set(s => ({ sessions: { ...s.sessions, [key]: { ...(s.sessions[key] || { rows: [] }), status: s.sessions[key]?.rows?.length ? 'ready' : 'loading' } } }))
    try {
      // Read the agent's saved chats from its owning source without starting that agent's backend.
      const reply = typeof host.listPersistedSessions === 'function'
        ? await host.listPersistedSessions(agent.route, { profile: agent.profile, limit: 120 })
        : await rpc(agent.route, 'session.list', { limit: 80 }, RPC_TIMEOUT, true)
      const rows = C.chatRows(reply?.sessions, agent.canonicalId)
      set(s => ({ sessions: { ...s.sessions, [key]: { status: 'ready', rows, at: nowSec() } } }))
      setPrefs(C.refreshPinnedTitles(state.prefs, key, reply?.sessions))
    } catch (error) {
      set(s => ({ sessions: { ...s.sessions, [key]: { ...(s.sessions[key] || { rows: [] }), status: 'error', error: error?.message || 'Could not load chats' } } }))
    }
  }

  // Pinned chats you look at (or leave) stop being bold: only pins are tracked, to keep prefs small.
  function markPinsSeen(ids) {
    const pinned = (ids || []).filter(id => id && actions.isPinned(id))
    if (pinned.length) setPrefs(C.markChatsSeen(state.prefs, pinned, nowSec()))
  }

  // Pinned chats come from Hermes itself (the same pins the classic Chats list shows), read from
  // each agent's saved history without starting its backend.
  let pinsBusy = false
  async function refreshPins() {
    if (pinsBusy || disposed || !state.agents.length || typeof host.listPersistedSessions !== 'function') return
    pinsBusy = true
    try {
      const found = []
      const read = []
      const queue = [...state.agents]
      const worker = async () => {
        while (!disposed && queue.length) {
          const agent = queue.shift()
          try {
            const reply = await host.listPersistedSessions(agent.route, { profile: agent.profile, limit: 200 })
            for (const row of C.pinnedRows(reply?.sessions)) found.push({ ...row, agentKey: agent.key })
            read.push(agent.key)
          } catch {}
        }
      }
      await Promise.all([worker(), worker(), worker(), worker()])
      if (disposed) return
      set({ hostPins: found })
      // The chat on screen is being read: its new messages don't count as unread.
      markPinsSeen([state.focused])
      // Forget the pins/unpins Hermes has now caught up with; keep the rest.
      const base = C.adoptNewerPinEdits(state.prefs, storedPrefs())
      const settled = C.settlePinEdits(base.pinEdits, found, read, nowSec())
      if (settled !== base.pinEdits) setPrefs({ ...base, pinEdits: settled, pinEditsAt: nowSec() })
      else if (base !== state.prefs) set({ prefs: base })
    } finally {
      pinsBusy = false
    }
  }

  // Live state (working / needs you) for agents active in the last 12 h, pinned agents and the selection.
  let liveBusy = false
  async function refreshLive() {
    if (liveBusy || disposed) return
    liveBusy = true
    try {
      const cutoff = nowSec() - 12 * 3600
      const keys = new Set(state.prefs.pinnedAgents)
      if (state.selected) keys.add(state.selected)
      for (const a of state.agents) if ((a.lastActive ?? 0) > cutoff) keys.add(a.key)
      const targets = [...keys].map(agentByKey).filter(Boolean).slice(0, 12)
      const live = {}
      const sessionLive = {}
      for (const a of targets) {
        try {
          const reply = await rpc(a.route, 'session.active_list', {}, 15000)
          live[a.key] = C.liveState(reply?.sessions)
          sessionLive[a.key] = C.sessionStates(reply?.sessions)
        } catch {
          live[a.key] = state.live[a.key] ?? null
        }
      }
      set({ live, sessionLive })
    } finally {
      liveBusy = false
    }
  }

  // Scheduled-report inbox across agents (sequential, background priority).
  let inboxBusy = false
  async function refreshInbox() {
    if (inboxBusy || disposed || !state.agents.length) return
    inboxBusy = true
    set(s => ({ inbox: { ...s.inbox, status: s.inbox.items.length ? 'ready' : 'loading' } }))
    try {
      const per = []
      for (const agent of state.agents) {
        try {
          per.push({ agent, reply: await rpc(agent.route, 'inbox.list', {}, 15000) })
        } catch {}
      }
      const merged = C.mergeInbox(per)
      set({ inbox: { status: 'ready', ...merged } })
    } finally {
      inboxBusy = false
    }
  }

  // ── actions ────────────────────────────────────────────────────────────────

  // Pin or unpin: tell Hermes (which can only save it for this window's own agent), and remember the
  // choice so the next read of another agent's history doesn't undo it.
  function setPin(chat, pinned) {
    // Start from the newest saved edits too: the app can briefly run a second copy of this plugin
    // while a window changes agent, and that copy's older list must not wipe this one.
    const stored = storedPrefs()?.pinEdits
    let next = C.setPinEdit({ ...state.prefs, pinEdits: C.mergePinEdits(stored, state.prefs.pinEdits) }, chat, pinned, nowSec())
    const listed = next.pinnedChats.some(c => c.sessionId === chat.sessionId)
    if (pinned !== listed) next = C.togglePinChat(next, chat)
    setPrefs(next)
    try {
      host.sessions?.pin?.(chat.sessionId, pinned)
    } catch {}
  }

  async function openSession(agent, sessionId) {
    if (!agent || !sessionId) return
    try {
      if (sameAsWindow(agent)) await host.openSession(sessionId)
      else await host.openSession(sessionId, { route: agent.route })
    } catch (error) {
      if (error?.message !== 'Session open was superseded by a newer selection.') notify('error', `Could not open the chat: ${error?.message || 'unknown error'}`)
    }
  }

  const actions = {
    subscribe(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    getSnapshot: () => state,
    refreshRoster,
    setQuery: query => set({ query }),
    setChatsPane: w => w !== state.chatsPane && set({ chatsPane: w }),
    setRail: (mounted, collapsed = false) => (mounted !== state.railMounted || collapsed !== state.railCollapsed) && set({ railMounted: mounted, railCollapsed: collapsed }),
    setLayout(measure) {
      const fit = C.chatsColumnFits({ ...measure, chatsWidth: CHATS_WIDTH, minConversation: MIN_CONVERSATION }, state.chatsFit)
      if (fit !== state.chatsFit) set({ chatsFit: fit })
    },
    setChatQuery: chatQuery => set({ chatQuery }),
    setMenu: menu => set(s => ({ menu: s.menu === menu ? null : menu })),
    closeMenu: () => state.menu && set({ menu: null }),
    selectAgent(key, wide) {
      const agent = agentByKey(key)
      if (!agent) return
      set({ selected: key, view: wide ? 'list' : 'agent', chatQuery: '' })
      setPrefs(C.markSeen(state.prefs, [key], nowSec()))
      void loadSessions(key)
      // A blank chat with this agent, ready to type; its main chat is one click away on its card.
      void actions.newChat(key)
      // From the left menu: make sure the agent's chats are on screen.
      if (state.railMounted && !state.agentsOnScreen) {
        try {
          host.revealPane?.(PANE_ID)
        } catch {}
      }
    },
    back: () => set({ view: 'list', focusSelected: true }),
    focusDone: () => state.focusSelected && set({ focusSelected: false }),
    async openBot(key) {
      const agent = agentByKey(key)
      if (!agent) return
      if (agent.canonicalId) return openSession(agent, agent.canonicalId)
      // No main chat: its newest chat. Wait for the list the first time, rather than opening a blank chat.
      if (!state.sessions[key]?.rows?.length) await loadSessions(key)
      const latest = state.sessions[key]?.rows?.[0]
      if (latest) return openSession(agent, latest.id)
      return actions.newChat(key)
    },
    openChat(key, sessionId) {
      set({ selected: key })
      setPrefs(C.markSeen(state.prefs, [key], nowSec()))
      return openSession(agentByKey(key), sessionId)
    },
    openPinned(chat) {
      const agent = agentByKey(chat.agentKey)
      if (!agent) return notify('info', 'That agent is not available on this connection.')
      if (!state.sessions[chat.agentKey]) void loadSessions(chat.agentKey)
      set({ selected: chat.agentKey })
      return openSession(agent, chat.sessionId)
    },
    newChat(key) {
      const agent = agentByKey(key || state.selected) || agentByKey(C.agentKey(windowRoute()?.connectionId, host?.state?.profile?.get?.()))
      try {
        host.newChat(agent?.profile)
      } catch (error) {
        notify('error', error?.message || 'Could not start a new chat')
      }
    },
    agentSettings(key) {
      const agent = agentByKey(key)
      if (agent) host.navigate(`/settings?agentProfile=${encodeURIComponent(agent.profile)}`)
    },
    reloadChats: key => loadSessions(key),
    togglePinChat(key, row) {
      setPin({ sessionId: row.id, agentKey: key, title: row.title }, !actions.isPinned(row.id))
    },
    unpinChat(chat) {
      setPin(chat, false)
    },
    isPinned: id => actions.pinnedChats().some(c => c.sessionId === id),
    pinnedChats: () => C.mergePins(C.applyPinEdits(state.hostPins, state.prefs.pinEdits), state.prefs.pinnedChats),
    togglePinAgent: key => setPrefs(C.togglePinAgent(state.prefs, state.agents, key)),
    stepAgent: (key, d) => setPrefs(C.stepAgent(state.prefs, state.agents, key, d)),
    placeAgent: (key, section, before) => setPrefs(C.placeAgent(state.prefs, state.agents, key, section, before)),
    stepSection: (id, d) => setPrefs(C.stepSection(state.prefs, id, d)),
    placeSection: (id, before) => setPrefs(C.placeSection(state.prefs, id, before)),
    stepPinnedChat: (id, d) => setPrefs(C.stepPinnedChat({ ...state.prefs, pinnedChats: actions.pinnedChats() }, id, d)),
    placePinnedChat: (id, before) => setPrefs(C.placePinnedChat({ ...state.prefs, pinnedChats: actions.pinnedChats() }, id, before)),
    setDensity: density => setPrefs({ ...state.prefs, density, densityChosen: true }),
    setPref(name, value) {
      const next = C.normalizePrefs({ ...state.prefs, [name]: value }, state.prefs.installedAt)
      if (name === 'sort' && value !== 'manual') set({ edit: false })
      setPrefs(next)
    },
    // Reset also turns the animated companion off and restores its defaults.
    resetView: () => setPrefs({ ...state.prefs, show: 'all', sort: 'manual', density: 'comfortable', densityChosen: false, twoColumn: true, companion: C.defaultCompanion() }),
    setCompanion: patch => setPrefs(C.setCompanion(state.prefs, patch)),
    setEdit(edit) {
      if (edit && state.prefs.sort !== 'manual') setPrefs({ ...state.prefs, sort: 'manual' })
      set({ edit, menu: null })
    },
    markAllRead: () => setPrefs(C.markChatsSeen(C.markSeen(state.prefs, state.agents.map(a => a.key), nowSec()), actions.pinnedChats().map(c => c.sessionId), nowSec())),
    markAgentRead: key => setPrefs(C.markChatsSeen(C.markSeen(state.prefs, [key], nowSec()), actions.pinnedChats().filter(c => c.agentKey === key).map(c => c.sessionId), nowSec())),
    isChatUnread: (pin, focused) => pin.sessionId !== focused && C.isChatUnread(pin, state.prefs),
    go(path) {
      set({ menu: null })
      try {
        if (path === 'chats') toChatView()
        if (path === '/' || path === 'chats') host.revealPane?.('sessions')
        if (path !== 'chats') host.navigate(path)
      } catch {}
    },
    addCurrentPage() {
      let path = '/'
      try {
        path = window.location.hash.replace(/^#/, '') || '/'
      } catch {}
      if (!C.isPagePath(path)) return
      const label = C.labelFor(path, typeof document !== 'undefined' ? document.title : '')
      setPrefs(C.addApp(state.prefs, { path, label }))
      set({ menu: null })
    },
    removeApp: path => setPrefs(C.removeApp(state.prefs, path)),
    openRailPage(button) {
      set({ menu: null })
      try {
        button.click()
      } catch {}
    },
    // Group and bot-to-bot chats: the redesign keeps them in its own Chats list (a "Group chats"
    // section); classic keeps them on the Bots tab.
    groupChats() {
      set({ menu: null })
      try {
        if (document.documentElement.dataset.shell !== 'portal') return host.revealPane?.('hermes-bots:pane')
        toChatView()
        host.revealPane?.('sessions')
        let tries = 0
        const find = () => {
          const section = document.querySelector('[data-slot=group-chats-section]')
          if (!section) return ++tries < 12 && later(find, 120)
          section.querySelector('[aria-expanded=false]')?.click()
          section.scrollIntoView?.({ block: 'start' })
        }
        later(find, 60)
      } catch {}
    },
    openTab(id) {
      set({ menu: null })
      try {
        host.revealPane?.(id)
      } catch {}
    },
    showAgents() {
      set({ menu: null, view: state.selected ? state.view : 'list' })
      try {
        host.revealPane?.(PANE_ID)
      } catch {}
    },
    lastPath: () => lastPath,
    refreshInbox,
    async openInboxItem(item) {
      set({ menu: null })
      const agent = agentByKey(item.agentKey)
      await openSession(agent, item.sessionId)
      if (item.unread) {
        try {
          await rpc(agent.route, 'inbox.read', { session_id: item.sessionId, read: true })
        } catch {}
        void refreshInbox()
      }
    },
    async markInboxRead() {
      const unread = state.inbox.items.filter(i => i.unread)
      for (const item of unread) {
        const agent = agentByKey(item.agentKey)
        try {
          await rpc(agent.route, 'inbox.read', { session_id: item.sessionId, read: true })
        } catch {}
      }
      void refreshInbox()
    }
  }

  // Redesign: from another page (Market, Library, ...) back to the chats, the way the left menu's own
  // Chats button does it. That button may be tucked away (Go-To has its job), but it still works.
  // Pressed only when it is not the current page: on the chats it folds their list instead.
  function toChatView() {
    try {
      if (document.documentElement.dataset.shell !== 'portal') return
      const button = document.querySelector('[data-slot=global-nav] [data-slot=rail-core] button[data-nav-spot=chat]')
      if (button && button.getAttribute('aria-current') !== 'page') button.click()
    } catch {}
  }

  // The last place that is not the rail button's own page, so that page can send you back there.
  const hashPath = () => {
    try {
      return decodeURIComponent(window.location.hash.replace(/^#/, '')) || '/'
    } catch {
      return '/'
    }
  }
  let lastPath = hashPath().startsWith(DECK_PATH) ? '/' : hashPath()
  const onHash = () => {
    const p = hashPath()
    if (!p.startsWith(DECK_PATH)) lastPath = p
  }

  // Sidebar rail: tuck Connections / Library / Routines into the Go-To menu (opt-out in the filter menu).
  let navDispose = null
  let prevTuck = null
  function syncNavPrefs() {
    prevTuck = state.prefs.tuckNav
    try {
      navDispose?.()
    } catch {}
    navDispose = null
    if (!state.prefs.tuckNav) return
    try {
      navDispose = ctx.register({ id: 'nav-prefs', area: SDK.SIDEBAR_NAV_PREFS_AREA ?? 'sidebarNav.prefs', data: { hide: [...C.TUCKED_NAV_IDS] } })
    } catch {}
  }

  function listen(atom, fn) {
    if (typeof atom?.listen !== 'function') return
    const off = atom.listen(v => {
      if (!disposed) fn(v)
    })
    if (typeof off === 'function') ctx.onDispose?.(off)
  }

  function start() {
    syncNavPrefs()
    try {
      window.addEventListener('hashchange', onHash)
    } catch {}
    void refreshRoster()
    later(() => void refreshInbox(), 4000)
    every(() => void refreshRoster(), 120000)
    every(() => void refreshLive(), 20000)
    every(() => void refreshInbox(), 180000)
    every(() => void refreshPins(), 120000)
    every(() => state.selected && void loadSessions(state.selected), 30000)
    listen(host?.state?.focusedStoredSessionId, id => {
      const prev = state.focused
      set({ focused: id ?? null })
      markPinsSeen([prev, id])
    })
    listen(host?.state?.profile, p => {
      set({ windowProfile: p })
      void refreshRoster()
    })
    listen(host?.state?.connectionId, () => void refreshRoster())
    // Which list is on screen: Agent Deck, or the app's own Chats list (Go-To > All chats).
    if (typeof host?.paneVisibility === 'function') {
      const watch = (id, field) => {
        try {
          const atom = host.paneVisibility(id)
          set({ [field]: Boolean(atom?.get?.()) })
          listen(atom, v => set({ [field]: Boolean(v) }))
        } catch {}
      }
      watch(PANE_ID, 'agentsOnScreen')
      watch('sessions', 'coreListOnScreen')
    }
    if (firstRun) {
      // Show the agent list once, the first time the plugin is turned on. After that the user's
      // own choice of tab (agents or the classic Chats list) is left alone.
      later(() => {
        try {
          if (!ctx.storage.get(FRONTED_KEY, false)) {
            ctx.storage.set(FRONTED_KEY, true)
            host.revealPane?.(PANE_ID)
          }
        } catch {}
      }, 800)
    }
  }

  function dispose() {
    disposed = true
    for (const t of timers) {
      clearTimeout(t)
      clearInterval(t)
    }
    timers.clear()
    listeners.clear()
    try {
      window.removeEventListener('hashchange', onHash)
    } catch {}
    try {
      navDispose?.()
    } catch {}
  }

  return { ...actions, start, dispose }
}

// ── the redesign's left-menu foot: Notifications, Update, Settings ───────────
// The foot (simplified-global-nav.tsx, `.portal-rail-foot`) holds the app's Notifications bell
// (notification-tray.tsx: a popover trigger, `data-nav-spot=notifications`, its count in
// `[data-slot=nav-unread-count]` only while positive), the Update row (portal-update-row.tsx,
// `[data-slot=global-nav-update]`, only while an update waits, downloads or installs) and Settings
// (portal-settings-menu.tsx, `[data-slot=global-nav-settings]`). Agent Deck shows the bell beside
// Search chats and Update and Settings in Go-To. The bell and Update pass the click to the app's own
// buttons, so the app does the work. A foot row is hidden only while its stand-in is on screen, by a
// page style keyed on <html data-hgt-foot>: the app's nodes are never moved or edited, so its
// re-renders keep them hidden, and dropping the attribute (stand-in gone, contract changed, plugin
// off) puts them back. The bell is not removed but made invisible and laid over its stand-in (out to
// the pane's edge), so the app's tray opens beside Agent Deck's bell, clear of the buttons next to it.
// A Settings row that opens a menu of its own stays.

const NAV = '[data-slot=global-nav]'
const FOOT = `${NAV} .portal-rail-foot`
const FOOT_BELL = '[data-nav-spot=notifications]'
const FOOT_COUNT = '[data-slot=nav-unread-count]'
const FOOT_UPDATE = '[data-slot=global-nav-update]'
const FOOT_SETTINGS = '[data-slot=global-nav-settings]'
const FOOT_TRAY = '[data-slot=notification-tray]'
const FOOT_VARS = ['--hgt-bell-l', '--hgt-bell-t', '--hgt-bell-w', '--hgt-bell-h']
const FOOT_CSS = `html[data-hgt-foot~=update] ${FOOT} ${FOOT_UPDATE},html[data-hgt-foot~=settings] ${FOOT} ${FOOT_SETTINGS}{display:none!important}
html[data-hgt-foot~=bell] ${FOOT} ${FOOT_BELL}{position:fixed!important;left:var(--hgt-bell-l,0)!important;top:var(--hgt-bell-t,0)!important;width:var(--hgt-bell-w,28px)!important;height:var(--hgt-bell-h,28px)!important;min-width:0!important;min-height:0!important;max-width:none!important;max-height:none!important;margin:0!important;padding:0!important;border:0!important;transform:none!important;transition:none!important;visibility:hidden!important;pointer-events:none!important;overflow:hidden!important;opacity:0!important}`
const NO_FOOT = Object.freeze({ bell: null, update: null, settings: null })

function createFoot() {
  const subs = new Set()
  const claims = { bell: new Set(), goto: new Set() }
  const seen = new WeakMap() // stand-in → on screen, as the IntersectionObserver last said
  const later = new Set()
  let snap = NO_FOOT
  let tuck = { bell: false, update: false, settings: false }
  let footEl = null
  let footMo = null
  let navMo = null
  let io = null
  let style = null
  let shift = { left: 0, top: 0 } // the bell's containing block, when it is not the viewport
  let placed = ''
  let prefer = null
  let opener = null
  let lastPointer = 0
  let pointerAt = null // what that press landed on
  let disposed = false
  const doc = () => (typeof document !== 'undefined' ? document : null)
  const attr = (n, a) => n?.getAttribute?.(a) ?? null

  function query() {
    const foot = doc()?.querySelector?.(FOOT) ?? null
    const q = sel => foot?.querySelector?.(sel) ?? null
    return { foot, bell: q(FOOT_BELL), update: q(FOOT_UPDATE), settings: q(FOOT_SETTINGS) }
  }
  function readFoot(q) {
    const b = q.bell
    return {
      bell: b ? { label: (attr(b, 'aria-label') || 'Notifications').trim(), count: C.unreadCount(b.querySelector?.(FOOT_COUNT)?.textContent), open: attr(b, 'data-state') === 'open' || attr(b, 'aria-expanded') === 'true' } : null,
      update: q.update ? { label: (attr(q.update, 'aria-label') || 'Update available').trim(), phase: attr(q.update, 'data-phase') || 'available' } : null,
      // aria-haspopup only: the app's tooltip gives every row a data-state, menu or not.
      settings: q.settings ? { menu: C.opensMenu({ haspopup: attr(q.settings, 'aria-haspopup') }) } : null
    }
  }
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

  function onScreen(node) {
    try {
      if (!node?.isConnected || seen.get(node) === false) return false
      if (node.closest?.('[hidden],[inert],[aria-hidden="true"]')) return false
      if (typeof node.checkVisibility === 'function' && !node.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false
      const r = node.getBoundingClientRect()
      return r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < window.innerWidth && r.top < window.innerHeight
    } catch {
      return false
    }
  }
  const firstShown = kind => (prefer && claims[kind].has(prefer) && onScreen(prefer) ? prefer : [...claims[kind]].find(onScreen) || null)

  function watch(foot) {
    if (foot === footEl) return
    footEl = foot
    footMo?.disconnect()
    navMo?.disconnect()
    footMo = navMo = null
    if (!foot || typeof MutationObserver !== 'function') return
    try {
      footMo = new MutationObserver(sync)
      footMo.observe(foot, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['data-state', 'aria-expanded', 'aria-label', 'aria-haspopup', 'data-phase', 'data-slot', 'data-nav-spot'] })
      // A remounted foot is a new node: look again when the menu's children change.
      const nav = foot.closest?.(NAV)
      if (nav) {
        navMo = new MutationObserver(sync)
        navMo.observe(nav, { childList: true })
      }
    } catch {}
  }

  const setVar = (html, name, px) => html.style?.setProperty?.(name, `${px}px`)
  function place(html, bell, by) {
    const box = C.trayAnchor(by.getBoundingClientRect(), by.closest?.('.hgt-root')?.getBoundingClientRect())
    const target = { left: box.left, top: box.top }
    const size = { w: box.width, h: box.height }
    let ask = { left: target.left + shift.left, top: target.top + shift.top }
    const write = a => {
      const key = `${a.left},${a.top},${size.w},${size.h}`
      if (key === placed) return
      placed = key
      setVar(html, '--hgt-bell-l', a.left)
      setVar(html, '--hgt-bell-t', a.top)
      setVar(html, '--hgt-bell-w', size.w)
      setVar(html, '--hgt-bell-h', size.h)
    }
    write(ask)
    const got = bell.getBoundingClientRect()
    if (Math.abs(got.left - target.left) > 0.5 || Math.abs(got.top - target.top) > 0.5) {
      ask = C.anchorShift(target, ask, got)
      shift = { left: ask.left - target.left, top: ask.top - target.top }
      write(ask)
    }
  }
  function unplace(html) {
    if (!placed) return
    placed = ''
    for (const v of FOOT_VARS) html.style?.removeProperty?.(v)
  }

  function apply(t, q, by) {
    const d = doc()
    const html = d?.documentElement
    if (!html) return
    const tokens = C.footTokens(t)
    if (tokens && !style) {
      try {
        style = d.createElement('style')
        style.dataset.hgt = 'foot'
        style.textContent = FOOT_CSS
        d.head.appendChild(style)
      } catch {}
    }
    if ((html.dataset.hgtFoot || '') !== tokens) {
      if (tokens) html.dataset.hgtFoot = tokens
      else delete html.dataset.hgtFoot
    }
    // Hidden with its tray open and its stand-in gone: it stays where it was until the tray closes.
    if (t.bell && by && q.bell) place(html, q.bell, by)
    else if (!t.bell) unplace(html)
    tuck = t
  }

  // The app gives focus back to its own (now invisible) bell when the tray closes with Esc; give it to
  // the stand-in that opened the tray instead. A click elsewhere keeps focus where the click put it; the
  // press on the stand-in that opened the tray does not count as one (Esc right after it still hands back).
  function handBack(hostBell) {
    const by = opener
    opener = null
    if (!by) return
    const onBy = pointerAt === by || Boolean(pointerAt && by.contains?.(pointerAt))
    if (Date.now() - lastPointer < 400 && !onBy) return
    let tries = 0
    const check = () => {
      if (disposed) return
      const d = doc()
      const a = d?.activeElement
      if (a && a.isConnected && a.closest?.(FOOT_TRAY)) return ++tries < 6 && wait(check, 80)
      const lost = !a || a === d.body || a === d.documentElement || !a.isConnected || a === hostBell
      if (lost && by.isConnected && onScreen(by)) {
        try {
          by.focus({ preventScroll: true })
        } catch {}
      }
    }
    wait(check, 0)
  }
  function wait(fn, ms) {
    const t = setTimeout(() => {
      later.delete(t)
      fn()
    }, ms)
    later.add(t)
  }

  function sync() {
    if (disposed) return
    const q = query()
    watch(q.foot)
    const next = readFoot(q)
    const by = next.bell ? firstShown('bell') : null
    const t = C.footTuck(next, { bell: Boolean(by), goto: Boolean(firstShown('goto')) }, tuck)
    apply(t, q, by)
    if (snap.bell?.open && !next.bell?.open) handBack(q.bell)
    if (!same(next, snap)) {
      snap = next
      for (const fn of [...subs]) {
        try {
          fn()
        } catch {}
      }
    }
  }

  const onPointer = e => {
    lastPointer = Date.now()
    pointerAt = e?.target ?? null
  }
  try {
    doc()?.addEventListener?.('pointerdown', onPointer, true)
  } catch {}
  try {
    if (typeof IntersectionObserver === 'function') {
      io = new IntersectionObserver(entries => {
        for (const e of entries) seen.set(e.target, e.isIntersecting)
        sync()
      })
    }
  } catch {}
  const poll = setInterval(sync, 1000)

  return {
    subscribe(fn) {
      subs.add(fn)
      return () => subs.delete(fn)
    },
    getSnapshot: () => snap,
    sync,
    /** A stand-in (kind 'bell' or 'goto') is mounted: its foot rows may hide while it is on screen. */
    claim(kind, node) {
      if (disposed || !claims[kind] || !node) return () => {}
      claims[kind].add(node)
      try {
        io?.observe(node)
      } catch {}
      sync()
      return () => {
        claims[kind].delete(node)
        if (prefer === node) prefer = null
        if (opener === node) opener = null
        try {
          io?.unobserve(node)
        } catch {}
        seen.delete(node)
        sync()
      }
    },
    /** Agent Deck's bell was clicked: press the app's. `wasOpen` is whether the tray was open when the
     *  pointer went down (the app closes it on that press outside, so the click must not reopen it). */
    openBell(node, wasOpen = false) {
      const q = query()
      if (!q.bell || disposed) return false
      if (wasOpen && !readFoot(q).bell?.open) return true
      prefer = node || null
      sync()
      opener = node || null
      try {
        q.bell.click()
      } catch {}
      return true
    },
    openUpdate() {
      const q = query()
      if (!q.update || disposed) return false
      try {
        q.update.click()
      } catch {}
      return true
    },
    dispose() {
      if (disposed) return
      disposed = true
      pointerAt = null
      clearInterval(poll)
      for (const t of later) clearTimeout(t)
      later.clear()
      footMo?.disconnect()
      navMo?.disconnect()
      io?.disconnect()
      try {
        doc()?.removeEventListener?.('pointerdown', onPointer, true)
      } catch {}
      const html = doc()?.documentElement
      if (html) {
        delete html.dataset.hgtFoot
        unplace(html)
      }
      try {
        style?.remove()
      } catch {}
      style = null
      claims.bell.clear()
      claims.goto.clear()
      subs.clear()
      snap = NO_FOOT
    }
  }
}

// ── animated companion (default off) ─────────────────────────────────────────
// A flyer that reacts to the focused chat: typing, send, thinking, streaming, completion, errors.
// It exists only while the user has it on and a chat route is showing, is recreated when its options
// change, and is disposed on disable, reset, a non-chat page and unload. It reads gateway event
// envelopes and element boxes only (never message or draft text) and makes no requests.

const COMPOSER_INPUT = '[data-slot="composer-rich-input"]'
const THREAD = '[data-slot="thread"]'
const STREAM_MARKER = '[data-slot="aui_message-streaming-marker"][data-message-streaming="true"]'
const ASSISTANT_ROOT = '[data-slot="aui_assistant-message-root"]'
const ASSISTANT_CONTENT = '[data-slot="aui_assistant-message-content"]'
const COMPOSER_ROOT = '[data-slot="composer-root"]'
const USER_ROOT = '[data-slot="aui_user-message-root"]'
const SETTLE_MS = 160 // after scrolling or resizing stops, re-measure what the flyer must keep off

function createCompanion(ctx, model) {
  const host = SDK.host
  let flight = null
  let flightKey = ''
  let failedKey = ''
  let gap = C.FLIGHT_STREAM_MS.normal
  let guard = null
  let armed = false
  let offs = []
  let trail = null
  let frame = null
  let queue = []
  let typingBox = null
  let settle = null
  let awaiting = false
  let lastPrefs = null
  let disposed = false

  const read = atom => {
    try {
      return atom?.get?.()
    } catch {
      return undefined
    }
  }
  const path = () => {
    try {
      return decodeURIComponent(window.location.hash.replace(/^#/, '')) || '/'
    } catch {
      return '/'
    }
  }
  const target = () => ({
    sessionId: read(host?.state?.focusedSessionId),
    storedSessionId: read(host?.state?.focusedStoredSessionId),
    connectionId: read(host?.state?.connectionId),
    profile: read(host?.state?.profile),
    path: path()
  })
  const clock = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now())
  const raf = fn => (typeof requestAnimationFrame === 'function' ? { id: requestAnimationFrame(fn), raf: true } : { id: setTimeout(fn, 16), raf: false })
  const unraf = h => {
    try {
      if (h?.raf) cancelAnimationFrame(h.id)
      else if (h) clearTimeout(h.id)
    } catch {}
  }

  // Drop everything scheduled: trailing stream cue, the pending frame and its queued poses.
  function cancelWork() {
    if (trail) clearTimeout(trail)
    trail = null
    unraf(frame)
    frame = null
    if (settle) clearTimeout(settle)
    settle = null
    queue = []
    typingBox = null
  }
  function closeFlight() {
    cancelWork()
    const f = flight
    flight = null
    flightKey = ''
    try {
      f?.dispose?.()
    } catch {}
  }
  // Another chat, route, connection or profile (or a reconnect): work for the old one never lands.
  function retarget(force = false) {
    const next = force ? C.flightGuard(target(), guard) : C.retargetFlight(guard, target())
    if (next === guard) return false
    guard = next
    cancelWork()
    refreshKeepOut()
    try {
      flight?.cue('idle', null)
    } catch {}
    return true
  }

  const view = () => ({ width: window.innerWidth, height: window.innerHeight })
  const box = node => {
    try {
      return node && node.isConnected !== false ? node.getBoundingClientRect() : null
    } catch {
      return null
    }
  }
  // Read once per cue inside a frame, from scoped queries; null when the anchor is missing or ambiguous.
  function anchor(pose) {
    try {
      if (pose === 'idle') return null
      if (pose === 'typing' || pose === 'send') {
        const nodes = typingBox?.isConnected ? [typingBox] : [...document.querySelectorAll(COMPOSER_INPUT)]
        return C.flightPoint(nodes.map(box), pose, view())
      }
      // Tiles show several threads with nothing saying which chat each is: no aim then.
      const threads = document.querySelectorAll(THREAD)
      if (threads.length !== 1) return null
      const markers = threads[0].querySelectorAll(STREAM_MARKER)
      if (markers.length > 1) return null
      let root = markers.length ? markers[0].closest(ASSISTANT_ROOT) : null
      if (!root && (pose === 'complete' || pose === 'error')) {
        const all = threads[0].querySelectorAll(ASSISTANT_ROOT)
        root = all[all.length - 1] || null
      }
      if (!root) return null
      const content = root.querySelector(ASSISTANT_CONTENT)
      return C.flightPoint([box(content?.lastElementChild || content || root)], pose, view())
    } catch {
      return null
    }
  }

  // What the perched or idle flyer must not cover: every composer (up to two) and, in the single thread, the
  // newest reply's text box and the newest prompt, cut to the thread's visible area. Boxes only, never text.
  function keepOut() {
    const composers = []
    const messages = []
    let clip = null
    try {
      for (const node of [...document.querySelectorAll(COMPOSER_INPUT)].slice(0, 2)) composers.push(box(node.closest?.(COMPOSER_ROOT) || node))
      const threads = document.querySelectorAll(THREAD)
      if (threads.length === 1) {
        const thread = threads[0]
        clip = box(thread)
        const replies = thread.querySelectorAll(ASSISTANT_ROOT)
        const reply = replies[replies.length - 1]
        if (reply) messages.push(box(reply.querySelector(ASSISTANT_CONTENT) || reply))
        const prompts = thread.querySelectorAll(USER_ROOT)
        if (prompts.length) messages.push(box(prompts[prompts.length - 1]))
      }
    } catch {}
    return [...C.flightKeepOut(composers, view()), ...C.flightKeepOut(messages, view(), clip)]
  }
  function refreshKeepOut() {
    try {
      if (typeof flight?.avoid === 'function') flight.avoid(keepOut())
    } catch {}
  }
  // Scrolling or resizing can slide the newest reply under a resting flyer: re-measure once it settles.
  const onSettle = () => {
    if (!armed || !flight || settle) return
    const epoch = guard?.epoch
    settle = setTimeout(() => {
      settle = null
      if (flight && guard?.epoch === epoch) refreshKeepOut()
    }, SETTLE_MS)
  }

  // Poses are batched into one frame (at most three, no repeats) and measured there.
  function cue(pose) {
    if (!flight) return
    if (queue[queue.length - 1] !== pose) queue.push(pose)
    if (queue.length > 3) queue = queue.slice(-3)
    if (frame) return
    const epoch = guard?.epoch
    frame = raf(() => {
      frame = null
      const poses = queue
      queue = []
      if (!flight || guard?.epoch !== epoch) return
      // Measure what to keep off before a cue that places the flyer, but after a send: the shot fires
      // in place, and the new prompt it leaves behind only shapes the patrol that follows.
      let measured = false
      for (const pose of poses) {
        if (pose !== 'send' && !measured) {
          refreshKeepOut()
          measured = true
        }
        const point = anchor(pose)
        try {
          flight.cue(pose, point)
        } catch {}
      }
      if (!measured) refreshKeepOut()
    })
  }
  function apply(result) {
    guard = result.state
    if (result.action === 'cue') cue(result.pose)
    else if (result.action === 'defer' && !trail) {
      const epoch = guard.epoch
      trail = setTimeout(() => {
        trail = null
        if (flight && guard?.epoch === epoch) apply(C.flightFlush(guard, clock()))
      }, Math.ceil(result.wait ?? 0))
    }
  }

  const onGateway = event => {
    if (!armed || !flight) return
    retarget()
    apply(C.flightEvent(guard, event, clock(), gap))
  }
  const onInput = e => {
    if (!armed || !flight) return
    const node = e?.target?.closest?.(COMPOSER_INPUT)
    if (!node) return
    retarget()
    if (clock() - guard.lastTypingAt < C.FLIGHT_TYPING_MS) return
    const result = C.flightTyping(guard, { now: clock(), composers: document.querySelectorAll(COMPOSER_INPUT).length })
    apply(result)
    if (result.action === 'cue') typingBox = node
  }
  const onAwaiting = v => {
    const before = awaiting
    awaiting = Boolean(v)
    if (!armed || !flight) return
    retarget()
    apply(C.flightSend(guard, { before, after: awaiting }))
  }

  function arm() {
    if (armed) return
    armed = true
    awaiting = Boolean(read(host?.state?.awaitingResponse))
    guard = C.flightGuard(target(), guard)
    const add = off => typeof off === 'function' && offs.push(off)
    if (typeof ctx.onEvent === 'function') {
      for (const type of C.FLIGHT_EVENT_TYPES) {
        try {
          add(ctx.onEvent(type, onGateway))
        } catch {}
      }
    }
    const watch = (atom, fn) => {
      try {
        if (typeof atom?.listen === 'function') add(atom.listen(fn))
      } catch {}
    }
    for (const name of ['focusedSessionId', 'focusedStoredSessionId', 'connectionId', 'profile']) watch(host?.state?.[name], () => sync())
    watch(host?.state?.awaitingResponse, onAwaiting)
    // A reconnect may restart event numbering: start the guard over.
    watch(host?.state?.gateway, () => retarget(true))
    try {
      document.addEventListener('input', onInput, true)
      add(() => document.removeEventListener('input', onInput, true))
    } catch {}
    try {
      window.addEventListener('hashchange', sync)
      add(() => window.removeEventListener('hashchange', sync))
    } catch {}
    try {
      const scrollOpts = { capture: true, passive: true }
      document.addEventListener('scroll', onSettle, scrollOpts)
      add(() => document.removeEventListener('scroll', onSettle, scrollOpts))
      window.addEventListener('resize', onSettle, { passive: true })
      add(() => window.removeEventListener('resize', onSettle, { passive: true }))
    } catch {}
  }
  function disarm() {
    armed = false
    closeFlight()
    const list = offs
    offs = []
    for (const off of list) {
      try {
        off()
      } catch {}
    }
    guard = null
    awaiting = false
    failedKey = ''
  }

  function sync() {
    if (disposed) return
    const opts = C.companionOptions(model.getSnapshot().prefs)
    if (!opts) {
      if (armed) disarm()
      return
    }
    arm()
    retarget()
    if (!guard.target.chat) return closeFlight()
    const key = C.companionKey(opts)
    if (flight && key !== flightKey) closeFlight()
    if (flight || key === failedKey) return
    try {
      flight = Flight.createFlight(document, opts) || null
      if (flight && typeof flight.cue !== 'function') {
        try {
          flight.dispose?.()
        } catch {}
        flight = null
      }
    } catch {
      flight = null
    }
    if (flight) {
      flightKey = key
      failedKey = ''
      gap = C.FLIGHT_STREAM_MS[opts.activity] ?? C.FLIGHT_STREAM_MS.normal
    } else failedKey = key
  }

  // Only a change of prefs matters here; chat, route and connection changes arrive through `arm`.
  const offModel = model.subscribe(() => {
    const prefs = model.getSnapshot().prefs
    if (prefs === lastPrefs) return
    lastPrefs = prefs
    sync()
  })
  lastPrefs = model.getSnapshot().prefs
  sync()

  return {
    dispose() {
      if (disposed) return
      disposed = true
      offModel()
      disarm()
    }
  }
}

// ── view helpers ─────────────────────────────────────────────────────────────

const el = (type, props, ...children) => jsx(type, children.length ? { ...props, children: children.length === 1 ? children[0] : children } : props || {})
const els = (type, props, children) => jsxs(type, { ...props, children })
const cx = (...names) => names.filter(Boolean).join(' ')

function Icon({ name, size = 16 }) {
  const p = { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true }
  const paths = {
    menu: [['path', { d: 'M2.5 4h11M2.5 8h11M2.5 12h11' }]],
    chevron: [['path', { d: 'M4.5 6.5L8 10l3.5-3.5' }]],
    back: [['path', { d: 'M10 3.5L5.5 8l4.5 4.5' }]],
    bell: [['path', { d: 'M4 11.5V7.5a4 4 0 018 0v4l1 1.5H3z' }], ['path', { d: 'M6.5 14a1.6 1.6 0 003 0' }]],
    // A page with a clock on its corner: scheduled reports.
    reports: [['path', { d: 'M7 14.5H3.5a1 1 0 01-1-1v-11a1 1 0 011-1h5l3 3V7' }], ['path', { d: 'M8.5 1.5v3h3M4.8 6.5h3M4.8 9h1.8' }], ['circle', { cx: 11.5, cy: 11.5, r: 3 }], ['path', { d: 'M11.5 10.1v1.5l1 .7' }]],
    pencil: [['path', { d: 'M3 13l.6-3L11 2.6l2.4 2.4L6 12.4z' }], ['path', { d: 'M9.5 4l2.5 2.5' }]],
    search: [['circle', { cx: 7, cy: 7, r: 4.5 }], ['path', { d: 'M10.5 10.5L14 14' }]],
    checks: [['path', { d: 'M1.5 8.5l3 3 6.5-7' }], ['path', { d: 'M7.5 11.5l.5.5 6.5-7.5' }]],
    filter: [['path', { d: 'M2 3h12l-4.5 5.5V13l-3 1.5V8.5z' }]],
    pin: [['path', { d: 'M9.5 2l4.5 4.5-2 .5-2.5 2.5.5 3-1 1-3-3L3 13.5 2.5 13l2.5-3-3-3 1-1 3 .5L8.5 4z' }]],
    up: [['path', { d: 'M4 10l4-4 4 4' }]],
    down: [['path', { d: 'M4 6l4 4 4-4' }]],
    grip: [['path', { d: 'M6 4h.01M10 4h.01M6 8h.01M10 8h.01M6 12h.01M10 12h.01', strokeWidth: 2.2 }]],
    plus: [['path', { d: 'M8 3v10M3 8h10' }]],
    gear: [['circle', { cx: 8, cy: 8, r: 2 }], ['path', { d: 'M8 1.8v1.7M8 12.5v1.7M1.8 8h1.7M12.5 8h1.7M3.6 3.6l1.2 1.2M11.2 11.2l1.2 1.2M3.6 12.4l1.2-1.2M11.2 4.8l1.2-1.2' }]],
    chat: [['path', { d: 'M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z' }]],
    grid: [['rect', { x: 2.5, y: 2.5, width: 4.5, height: 4.5, rx: 1 }], ['rect', { x: 9, y: 2.5, width: 4.5, height: 4.5, rx: 1 }], ['rect', { x: 2.5, y: 9, width: 4.5, height: 4.5, rx: 1 }], ['rect', { x: 9, y: 9, width: 4.5, height: 4.5, rx: 1 }]],
    x: [['path', { d: 'M4.5 4.5l7 7M11.5 4.5l-7 7' }]],
    agents: [['circle', { cx: 5.5, cy: 5.5, r: 2 }], ['circle', { cx: 11, cy: 6.5, r: 1.6 }], ['path', { d: 'M1.8 13c.4-2.3 1.9-3.6 3.7-3.6s3.3 1.3 3.7 3.6M9.6 9.9c.4-.3.9-.5 1.4-.5 1.5 0 2.6 1.1 2.9 3.1' }]]
  }
  return jsx('svg', { ...p, children: (paths[name] || []).map(([t, a], i) => jsx(t, { ...a, key: i })) })
}

function Avatar({ agent, src, size }) {
  const portal = usePortal()
  if (portal && typeof SDK.AgentOrb === 'function') {
    return el('span', { className: 'hgt-av hgt-orb', 'aria-hidden': true, style: { width: size, height: size } }, jsx(SDK.AgentOrb, { profile: agent.profile, connectionId: agent.connectionId, size }))
  }
  const color = (() => {
    try {
      return SDK.profileColor?.(agent.profile) || 'var(--ui-accent)'
    } catch {
      return 'var(--ui-accent)'
    }
  })()
  if (src) return jsx('img', { className: 'hgt-av', src, alt: '', style: { width: size, height: size } })
  return jsx('span', { className: 'hgt-av hgt-av-text', 'aria-hidden': true, style: { width: size, height: size, color, background: `color-mix(in srgb, ${color} 18%, transparent)`, fontSize: Math.max(9, Math.round(size * 0.4)) }, children: C.initials(agent.name) })
}

/** True in the redesigned interface. Feature-detected: older desktops have no redesign. */
const usePortal = typeof SDK.usePortalShell === 'function' ? () => Boolean(SDK.usePortalShell()) : () => false

function useOutside(open, onClose) {
  const ref = useRef(null)
  useEffect(() => {
    if (!open) return
    const down = e => {
      if (ref.current && !ref.current.contains(e.target)) onClose()
    }
    const key = e => e.key === 'Escape' && onClose()
    document.addEventListener('pointerdown', down, true)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('pointerdown', down, true)
      document.removeEventListener('keydown', key)
    }
  }, [open])
  return ref
}

function useWidth() {
  // A callback ref, measured on attach and on every resize. The pane can mount while its zone is
  // hidden (0 px) and be shown later, so the first measurement is never trusted alone.
  const [w, setW] = useState(0)
  const ro = useRef(null)
  const ref = useCallback(node => {
    ro.current?.disconnect()
    ro.current = null
    if (!node) return
    const measure = () => setW(Math.round(node.getBoundingClientRect().width))
    measure()
    requestAnimationFrame(measure)
    if (typeof ResizeObserver === 'function') {
      ro.current = new ResizeObserver(measure)
      ro.current.observe(node)
    }
  }, [])
  useEffect(() => () => ro.current?.disconnect(), [])
  return [ref, w]
}

// ── header: Go-To menu, bell, new chat ───────────────────────────────────────

const GOTO_ITEMS = [
  { label: 'All chats', path: 'chats' },
  { label: 'Group chats', action: 'groups' },
  { label: 'Inbox', path: '/inbox', badge: 'inbox' },
  { label: 'Manage agents', path: '/profiles' },
  { label: 'Connections', path: '/connections' },
  { label: 'Hermes Market', path: '/capabilities' },
  { label: 'Library', path: '/artifacts' },
  { label: 'Routines', path: '/cron' },
  { sep: true },
  { label: 'Settings', path: '/settings' }
]

/** The other tabs that share the sidebar with this list (Bots, Launch and other plugin panes), read
 *  from the tab strip so they can be opened from Go-To while the strip itself stays tucked away. */
function sidebarTabs() {
  try {
    const own = document.querySelector(`[data-pane-tab-id="${PANE_ID}"]`)
    const strip = own?.closest('[role=tablist]')
    if (!strip) return []
    return [...strip.querySelectorAll('[data-pane-tab-id]')]
      .map(t => ({ id: t.getAttribute('data-pane-tab-id'), label: (t.textContent || '').trim() }))
      .filter(t => t.id && t.label && t.id !== PANE_ID && t.id !== 'sessions')
      .map(t => ({ ...t, label: t.label.charAt(0).toUpperCase() + t.label.slice(1).toLowerCase() }))
  } catch {
    return []
  }
}

/** Inside the app's left menu a popover can't spill out of the menu, so it is placed on the page. */
function popAt(anchorRef, on) {
  if (!on || !anchorRef.current) return undefined
  const r = anchorRef.current.getBoundingClientRect()
  const top = Math.round(r.bottom + 6)
  return { position: 'fixed', top, left: Math.round(r.left), right: 'auto', zIndex: 60, maxHeight: Math.max(160, window.innerHeight - top - 12), overflowY: 'auto' }
}

function Header({ m, s, rail = false, tools = !rail }) {
  const headRef = useRef(null)
  const tucked = s.prefs.tuckTabs && !IS_NATIVE && !rail
  const pad = useTitlebarClearance(headRef, tucked)
  const gotoRef = useOutside(s.menu === 'goto', m.closeMenu)
  const reportsRef = useOutside(s.menu === 'reports', m.closeMenu)
  const portal = usePortal()
  const appsRef = useOutside(s.menu === 'apps' || s.menu === 'deck', m.closeMenu)
  const unread = s.inbox.unread
  const foot = useFoot(m)
  const gotoClaim = useClaim(m, 'goto')
  return els('div', { ref: headRef, className: cx('hgt-top', tucked && 'is-tucked'), style: pad ? { paddingLeft: pad } : undefined }, [
    els('div', { key: 'g', className: 'hgt-rel', ref: gotoRef }, [
      els('button', { key: 'b', ref: gotoClaim, type: 'button', className: 'hgt-goto', 'aria-haspopup': 'menu', 'aria-expanded': s.menu === 'goto', 'aria-label': foot.update ? `Go-To, ${foot.update.label}` : undefined, onClick: () => m.setMenu('goto') }, [
        el('span', { key: 't', className: 'hgt-gotolabel' }, 'Go-To'),
        jsx(Icon, { key: 'c', name: 'chevron', size: 12 }),
        foot.update ? el('span', { key: 'u', className: 'hgt-dot hgt-gotodot', 'aria-hidden': true }) : null
      ]),
      s.menu === 'goto' &&
        el('div', { key: 'm', className: 'hgt-pop hgt-pop-left', role: 'menu', style: popAt(gotoRef, rail) },
          gotoItems(foot).map((it, i) =>
            it.sep
              ? el('div', { key: i, className: 'hgt-sep', role: 'separator' })
              : it.update
                ? els('button', { key: 'update', type: 'button', role: 'menuitem', className: 'hgt-menuitem', 'data-hgt-update': it.phase, onClick: () => { m.closeMenu(); m.foot?.openUpdate() } }, [el('span', { key: 'l' }, it.label), el('span', { key: 'd', className: 'hgt-dot hgt-menudot', 'aria-hidden': true })])
                : els('button', { key: i, type: 'button', role: 'menuitem', className: 'hgt-menuitem', onClick: () => (it.action === 'groups' ? m.groupChats() : it.pane ? m.openTab(it.pane) : m.go(it.path)) }, [
                    el('span', { key: 'l' }, it.label),
                    it.badge === 'inbox' && unread > 0 ? el('span', { key: 'b', className: 'hgt-count' }, String(unread)) : null
                  ])
          ))
    ]),
    els('div', { key: 'apps', ref: appsRef }, [
      els('button', { key: 'b', type: 'button', className: 'hgt-goto hgt-apps', 'aria-haspopup': 'menu', 'aria-expanded': s.menu === 'apps' || s.menu === 'deck', onClick: () => m.setMenu('apps') }, [jsx(Icon, { key: 'i', name: 'grid', size: 14 }), el('span', { key: 't' }, 'Apps')]),
      s.menu === 'apps' && jsx(AppsMenu, { key: 'm', m, s, style: popAt(appsRef, rail) }),
      s.menu === 'deck' && viewSettings(m, s, portal, deckPosition(appsRef), true)
    ]),
    tools ? jsx(HeaderTools, { key: 'tools', m, s, reportsRef, unread }) : null
  ])
}

/** Go-To's items, with the app's Update row (only while it offers one) just above Settings. */
function gotoItems(foot) {
  if (!foot?.update) return GOTO_ITEMS
  const at = GOTO_ITEMS.findIndex(it => it.path === '/settings')
  return [...GOTO_ITEMS.slice(0, at), { update: true, label: foot.update.label, phase: foot.update.phase }, ...GOTO_ITEMS.slice(at)]
}

const noFoot = () => NO_FOOT
const noSub = () => () => {}
/** The left-menu foot as the app shows it (see createFoot); nothing outside the redesign. */
function useFoot(m) {
  const f = m.foot
  return useSyncExternalStore(f ? f.subscribe : noSub, f ? f.getSnapshot : noFoot, f ? f.getSnapshot : noFoot)
}
/** A callback ref that tells the foot this stand-in is mounted (and when it goes). */
function useClaim(m, kind) {
  const release = useRef(null)
  return useCallback(node => {
    try {
      release.current?.()
    } catch {}
    release.current = node && m.foot ? m.foot.claim(kind, node) : null
  }, [])
}

/** The app's own Notifications bell, beside Search chats: its live count (only when positive), and a
 *  click opens the app's tray. Shown only while the app has that bell. */
function NotificationsButton({ m, bell }) {
  const ref = useClaim(m, 'bell')
  const down = useRef(false)
  const n = bell.count
  return els('button', {
    ref,
    type: 'button',
    className: cx('hgt-icon', bell.open && 'is-open'),
    'data-hgt-notifications': '',
    title: bell.label,
    'aria-label': n > 0 ? `${bell.label}, ${n} new` : bell.label,
    'aria-haspopup': 'dialog',
    'aria-expanded': bell.open,
    onPointerDown: () => {
      down.current = Boolean(m.foot?.getSnapshot().bell?.open)
    },
    onClick: e => {
      const was = down.current
      down.current = false
      m.closeMenu()
      m.foot?.openBell(e.currentTarget, was)
    }
  }, [jsx(Icon, { key: 'i', name: 'bell' }), n > 0 ? el('span', { key: 'n', className: 'hgt-badge' }, C.badgeText(n)) : null])
}

/** Notifications (the app's), Scheduled reports (Agent Deck's own) and New chat. */
function HeaderTools({ m, s, reportsRef, unread, inline = false }) {
  const foot = useFoot(m)
  return el(Fragment, null, [
    inline ? null : el('div', { key: 'sp', className: 'hgt-spacer' }),
    foot.bell ? jsx(NotificationsButton, { key: 'notes', m, bell: foot.bell }) : null,
    els('div', { key: 'reports', ref: reportsRef }, [
      els('button', { key: 'b', type: 'button', className: cx('hgt-icon', s.menu === 'reports' && 'is-open'), 'data-hgt-reports': '', title: 'Scheduled reports', 'aria-label': `Scheduled reports, ${unread} unread`, 'aria-haspopup': 'dialog', 'aria-expanded': s.menu === 'reports', onClick: () => { m.setMenu('reports'); if (s.menu !== 'reports') void m.refreshInbox() } }, [
        jsx(Icon, { key: 'i', name: 'reports' }),
        unread > 0 ? el('span', { key: 'n', className: 'hgt-badge' }, C.badgeText(unread)) : null
      ]),
      s.menu === 'reports' && jsx(ReportsPop, { key: 'p', m, s })
    ]),
    el('button', { key: 'new', type: 'button', className: 'hgt-icon', title: 'New chat', 'aria-label': 'New chat', onClick: () => m.newChat(s.selected) }, jsx(Icon, { name: 'pencil' }))
  ])
}

/** Notifications, Scheduled reports and New chat in the chats column's search row, when the agent
 *  list lives in the left menu. */
function ChatTools({ m, s }) {
  const reportsRef = useOutside(s.menu === 'reports', m.closeMenu)
  return el(Fragment, null, jsx(HeaderTools, { m, s, reportsRef, unread: s.inbox.unread, inline: true }))
}

/** Apps: the other sidebar tabs (Bots and other plugin panes), the plugin pages the user saved, and
 *  a way to save the page on screen. Plugins can't list each other's pages, so pages are added here. */
/** Pages other plugins list in Apps. A plugin publishes them on a shared object, keyed by its id:
 *    const apps = (globalThis.__hermesGoToApps ||= {})
 *    apps['my-plugin'] = [{ path: '/my-page', label: 'My page', codicon: 'calendar', plugin: 'my-plugin' }]
 *  An entry whose `plugin` the user switched off in Capabilities > Plugins is left out.
 *    ctx.onDispose?.(() => delete apps['my-plugin'])
 *  (Plugins can't read each other's contributions through the SDK, so this is the hand-off.) */
function providedApps() {
  const sources = globalThis.__hermesGoToApps
  if (!sources || typeof sources !== 'object') return []
  let decisions = {}
  try {
    decisions = SDK.host?.pluginDecisions?.get?.() ?? {}
  } catch {}
  const out = []
  const seen = new Set()
  for (const list of Object.values(sources)) {
    for (const app of Array.isArray(list) ? list : []) {
      const path = typeof app?.path === 'string' ? app.path : ''
      const label = typeof app?.label === 'string' ? app.label.slice(0, 60) : ''
      if (!label || !path.startsWith('/') || seen.has(path)) continue
      if (typeof app.plugin === 'string' && decisions?.[app.plugin] === false) continue
      seen.add(path)
      out.push({ path, label, codicon: typeof app.codicon === 'string' ? app.codicon : '' })
    }
  }
  return out
}

function AppIcon({ name }) {
  const Codicon = SDK.Codicon
  if (!name || typeof Codicon !== 'function') return el('span', { className: 'hgt-appicon' })
  try {
    return el('span', { className: 'hgt-appicon' }, jsx(Codicon, { name }))
  } catch {
    return el('span', { className: 'hgt-appicon' })
  }
}

/** Redesign: every plugin page on the app's rail (each plugin's `sidebar.nav` button), read from the
 *  rail itself so any plugin lands here with no setup. Opening one presses its own rail button, so
 *  the app does the navigation. Agent Deck's own button stays on the rail. */
const RAIL_PLUGINS = '[data-slot=rail-plugins]'
const OWN_RAIL_LABEL = 'Agent Deck'
function railPages() {
  try {
    if (document.documentElement.dataset.shell !== 'portal') return []
    return [...document.querySelectorAll(`${RAIL_PLUGINS} button[aria-label]`)]
      .map(b => ({ button: b, label: (b.getAttribute('aria-label') || '').trim(), active: b.getAttribute('aria-current') === 'page', icon: b.querySelector('svg, .codicon, [class*=codicon]')?.outerHTML || '' }))
      .filter(p => p.label && p.label !== OWN_RAIL_LABEL)
  } catch {
    return []
  }
}
const RAIL_TUCK_CSS = `html[data-shell=portal] ${RAIL_PLUGINS} > :not([aria-label="${OWN_RAIL_LABEL}"]):not(:has([aria-label="${OWN_RAIL_LABEL}"])){display:none!important}`

/** Redesign: the left menu's pages (Chats, Agents, Hermes Market, Inbox, Agent Deck's own button)
 *  leave the menu for Go-To, but only while the agent list is actually in that menu; if it isn't,
 *  the menu keeps its buttons so there is always a way around. Settings and the foot stay. */
const RAIL_NAV_CSS = `html[data-shell=portal] [data-slot=global-nav]:has(> .hgt-rail) > :is([data-slot=rail-core],[data-slot=rail-divider],[data-slot=rail-plugins]){display:none!important}`

function AppsMenu({ m, s, style }) {
  const tabs = sidebarTabs()
  const rail = railPages()
  const here = (() => {
    try {
      return window.location.hash.replace(/^#/, '') || '/'
    } catch {
      return '/'
    }
  })()
  const railLabels = new Set([OWN_RAIL_LABEL.toLowerCase(), ...rail.map(r => r.label.toLowerCase())])
  const provided = providedApps().filter(p => !railLabels.has(p.label.toLowerCase()))
  const saved = s.prefs.apps.filter(a => !provided.some(p => p.path === a.path) && !railLabels.has(a.label.toLowerCase()))
  const canAdd = C.isPagePath(here) && !s.prefs.apps.some(a => a.path === here) && !provided.some(p => p.path === here)
  return els('div', { className: 'hgt-pop hgt-appspop', role: 'menu', 'aria-label': 'Apps', style }, [
    tabs.length ? el('div', { key: 'tc', className: 'hgt-cap hgt-pad-cap' }, 'Sidebar tabs') : null,
    ...tabs.map(t => els('button', { key: 't' + t.id, type: 'button', role: 'menuitem', className: 'hgt-menuitem', onClick: () => m.openTab(t.id) }, [jsx(AppIcon, { key: 'i', name: 'layout-sidebar-left' }), el('span', { key: 'l' }, t.label)])),
    el('div', { key: 'pc', className: 'hgt-cap hgt-pad-cap' }, 'Pages'),
    els('button', { key: 'deck-settings', type: 'button', role: 'menuitem', className: 'hgt-menuitem', 'aria-haspopup': 'dialog', onClick: () => m.setMenu('deck') }, [jsx(AppIcon, { key: 'i', name: 'layout-sidebar-left' }), el('span', { key: 'l' }, OWN_RAIL_LABEL)]),
    ...rail.map(page =>
      els('button', { key: 'r' + page.label, type: 'button', role: 'menuitem', className: cx('hgt-menuitem', page.active && 'is-current'), 'aria-current': page.active ? 'page' : undefined, onClick: () => m.openRailPage(page.button) }, [
        page.icon ? el('span', { key: 'i', className: 'hgt-appicon', 'aria-hidden': true, dangerouslySetInnerHTML: { __html: page.icon } }) : jsx(AppIcon, { key: 'i', name: 'plug' }),
        el('span', { key: 'l' }, page.label)
      ])
    ),
    ...provided.map(app =>
      els('button', { key: 'g' + app.path, type: 'button', role: 'menuitem', className: 'hgt-menuitem', onClick: () => m.go(app.path) }, [jsx(AppIcon, { key: 'i', name: app.codicon }), el('span', { key: 'l' }, app.label)])
    ),
    ...saved.map(app =>
      els('div', { key: 'p' + app.path, className: 'hgt-appsrow' }, [
        els('button', { key: 'o', type: 'button', role: 'menuitem', className: 'hgt-menuitem', onClick: () => m.go(app.path) }, [jsx(AppIcon, { key: 'i', name: '' }), el('span', { key: 'l' }, app.label)]),
        el('button', { key: 'x', type: 'button', className: 'hgt-appsx', title: 'Remove from Apps', 'aria-label': `Remove ${app.label} from Apps`, onClick: () => m.removeApp(app.path) }, jsx(Icon, { name: 'x', size: 12 }))
      ])
    ),
    rail.length || provided.length || saved.length ? null : el('div', { key: 'e', className: 'hgt-muted hgt-appsempty' }, 'Open a plugin page, then add it here.'),
    el('div', { key: 's', className: 'hgt-sep', role: 'separator' }),
    el('button', { key: 'add', type: 'button', role: 'menuitem', className: 'hgt-menuitem', disabled: !canAdd, onClick: () => m.addCurrentPage() }, canAdd ? `Add this page: ${C.labelFor(here, document.title)}` : 'Add this page (open a page first)'),
    el('button', { key: 'mp', type: 'button', role: 'menuitem', className: 'hgt-menuitem', onClick: () => m.go('/capabilities?tab=plugins') }, 'Manage plugins')
  ])
}

function ReportsPop({ m, s }) {
  const items = s.inbox.items.slice(0, 8)
  return els('div', { className: 'hgt-pop hgt-pop-right hgt-reportspop', role: 'dialog', 'aria-label': 'Scheduled reports' }, [
    els('div', { key: 'h', className: 'hgt-pophead' }, [el('b', { key: 't' }, 'Scheduled reports'), s.inbox.unread > 0 ? el('button', { key: 'r', type: 'button', className: 'hgt-link', onClick: () => m.markInboxRead() }, 'Mark all read') : null]),
    s.inbox.status === 'loading' && !items.length ? el('div', { key: 'l', className: 'hgt-muted hgt-pad' }, 'Checking…') : null,
    s.inbox.status !== 'loading' && !items.length ? el('div', { key: 'e', className: 'hgt-muted hgt-pad' }, 'No scheduled results yet.') : null,
    ...items.map(it =>
      els('button', { key: it.agentKey + it.sessionId, type: 'button', className: cx('hgt-note', it.unread && 'is-unread'), onClick: () => m.openInboxItem(it) }, [
        el('div', { key: 't', className: 'hgt-note-t' }, it.title),
        el('div', { key: 's', className: 'hgt-note-s' }, `${it.agentName} · ${it.running ? 'running' : C.shortAge(it.at, nowSec(), tz())}`)
      ])
    ),
    el('button', { key: 'all', type: 'button', className: 'hgt-popfoot', onClick: () => m.go('/inbox') }, 'Open Inbox ›')
  ])
}

// ── search row + filter popover ──────────────────────────────────────────────

const SEG = {
  show: [['all', 'All'], ['new', 'New'], ['working', 'Working'], ['needs', 'Needs you']],
  sort: [['manual', 'My order'], ['recent', 'Recent'], ['name', 'A–Z']],
  density: [['compact', 'Compact'], ['comfortable', 'Comfortable'], ['detailed', 'Detailed']],
  character: [['kestrel', 'Kestrel'], ['aurora', 'Aurora']],
  size: [['small', 'Small'], ['medium', 'Medium'], ['large', 'Large']],
  activity: [['subtle', 'Subtle'], ['normal', 'Normal'], ['cinematic', 'Cinematic']]
}

function Seg({ name, value, onPick, label }) {
  return el('div', { className: 'hgt-seg', role: 'radiogroup', 'aria-label': label },
    SEG[name].map(([v, label]) => el('button', { key: v, type: 'button', role: 'radio', 'aria-checked': value === v, className: cx(value === v && 'is-on'), onClick: () => onPick(v) }, label))
  )
}

/** The animated companion's switch and, while it is on, its options (character, size, activity, sound). */
function CompanionSettings({ m, p }) {
  const c = C.normalizeCompanion(p.companion)
  const sw = (key, label, on, onClick) => els('button', { key, type: 'button', role: 'switch', 'aria-checked': on, className: 'hgt-row', onClick }, [el('span', { key: 'l' }, label), el('span', { key: 'w', className: cx('hgt-switch', on && 'is-on') })])
  return el(Fragment, null, [
    sw('on', 'Animated companion', c.enabled, () => m.setCompanion({ enabled: !c.enabled })),
    c.enabled
      ? els('div', { key: 'opts', className: 'hgt-fxopts', role: 'group', 'aria-label': 'Animated companion options' }, [
          el('div', { key: 'c1', className: 'hgt-cap' }, 'Character'),
          jsx(Seg, { key: 's1', name: 'character', label: 'Companion character', value: c.character, onPick: v => m.setCompanion({ character: v }) }),
          el('div', { key: 'c2', className: 'hgt-cap' }, 'Size'),
          jsx(Seg, { key: 's2', name: 'size', label: 'Companion size', value: c.size, onPick: v => m.setCompanion({ size: v }) }),
          el('div', { key: 'c3', className: 'hgt-cap' }, 'Activity'),
          jsx(Seg, { key: 's3', name: 'activity', label: 'Companion activity', value: c.activity, onPick: v => m.setCompanion({ activity: v }) }),
          sw('snd', 'Companion sound', c.sound, () => m.setCompanion({ sound: !c.sound }))
        ])
      : null
  ])
}

function SearchRow({ m, s }) {
  const ref = useOutside(s.menu === 'filter', m.closeMenu)
  const portal = usePortal()
  const p = s.prefs
  const filtered = p.show !== 'all' || p.sort !== 'manual'
  return els('div', { className: 'hgt-searchrow hgt-rel', ref }, [
    els('label', { key: 's', className: 'hgt-search' }, [jsx(Icon, { key: 'i', name: 'search', size: 14 }), el('input', { key: 'q', value: s.query, placeholder: s.rail ? 'Search' : 'Search agents', 'aria-label': 'Search agents', onChange: e => m.setQuery(e.target.value) })]),
    el('button', { key: 'r', type: 'button', className: 'hgt-icon', title: 'Mark all read', 'aria-label': 'Mark all read', onClick: () => m.markAllRead() }, jsx(Icon, { name: 'checks' })),
    els('button', { key: 'f', type: 'button', className: cx('hgt-icon', s.menu === 'filter' && 'is-open'), title: 'Filter and view', 'aria-label': 'Filter and view options', 'aria-haspopup': 'dialog', 'aria-expanded': s.menu === 'filter', onClick: () => m.setMenu('filter') }, [jsx(Icon, { key: 'i', name: 'filter' }), filtered ? el('span', { key: 'd', className: 'hgt-dot' }) : null]),
    s.menu === 'filter' && viewSettings(m, s, portal, s.rail ? { ...popAt(ref, true), width: 300 } : undefined)
  ])
}

function viewSettings(m, s, portal, style, fromApps = false) {
  const p = s.prefs
  // The left menu (redesign) and the classic list keep their own setting: the menu lists pins by default.
  const pinsPref = s.rail ? 'pinnedChatsInRail' : 'pinnedChatsInList'
  const pinsOn = p[pinsPref]
  return els('div', { key: 'p', className: 'hgt-pop hgt-filterpop', role: 'dialog', 'aria-label': fromApps ? 'Agent Deck' : 'Filter and view', style }, [
    fromApps && el('b', { key: 'heading', tabIndex: -1, ref: focusDeckTitle }, 'Agent Deck'),
    el('div', { key: 'c1', className: 'hgt-cap' }, 'Show'),
    jsx(Seg, { key: 's1', name: 'show', value: p.show, onPick: v => m.setPref('show', v) }),
    el('div', { key: 'c2', className: 'hgt-cap' }, 'Sort agents'),
    jsx(Seg, { key: 's2', name: 'sort', value: p.sort, onPick: v => m.setPref('sort', v) }),
    el('div', { key: 'c3', className: 'hgt-cap' }, 'Row density'),
    jsx(Seg, { key: 's3', name: 'density', value: p.density, onPick: v => m.setDensity(v) }),
    el('div', { key: 'x', className: 'hgt-sep' }),
    els('button', { key: 't1', type: 'button', role: 'switch', 'aria-checked': p.twoColumn, className: 'hgt-row', onClick: () => m.setPref('twoColumn', !p.twoColumn) }, [el('span', { key: 'l' }, 'Chats in their own column'), el('span', { key: 'w', className: cx('hgt-switch', p.twoColumn && 'is-on') })]),
    els('button', { key: 't4', type: 'button', role: 'switch', 'aria-checked': pinsOn, className: 'hgt-row', onClick: () => m.setPref(pinsPref, !pinsOn) }, [el('span', { key: 'l' }, 'Pinned chats in the agent list'), el('span', { key: 'w', className: cx('hgt-switch', pinsOn && 'is-on') })]),
    // The redesign has no sidebar tab strip to tuck away.
    portal ? null : els('button', { key: 't3', type: 'button', role: 'switch', 'aria-checked': p.tuckTabs, className: 'hgt-row', onClick: () => m.setPref('tuckTabs', !p.tuckTabs) }, [el('span', { key: 'l' }, 'Open sidebar tabs from Go-To'), el('span', { key: 'w', className: cx('hgt-switch', p.tuckTabs && 'is-on') })]),
    portal ? els('button', { key: 't6', type: 'button', role: 'switch', 'aria-checked': p.agentsInRail, className: 'hgt-row', onClick: () => m.setPref('agentsInRail', !p.agentsInRail) }, [el('span', { key: 'l' }, 'Agents in the left menu'), el('span', { key: 'w', className: cx('hgt-switch', p.agentsInRail && 'is-on') })]) : null,
    jsx(CompanionSettings, { key: 'fx', m, p }),
    portal ? els('button', { key: 't7', type: 'button', role: 'switch', 'aria-checked': p.navInGoTo, className: 'hgt-row', onClick: () => m.setPref('navInGoTo', !p.navInGoTo) }, [el('span', { key: 'l' }, 'Move Chats, Agents, Market, Inbox into Go-To'), el('span', { key: 'w', className: cx('hgt-switch', p.navInGoTo && 'is-on') })]) : null,
    portal ? els('button', { key: 't5', type: 'button', role: 'switch', 'aria-checked': p.appsFromRail, className: 'hgt-row', onClick: () => m.setPref('appsFromRail', !p.appsFromRail) }, [el('span', { key: 'l' }, 'Move plugin pages into Apps'), el('span', { key: 'w', className: cx('hgt-switch', p.appsFromRail && 'is-on') })]) : null,
    els('button', { key: 't2', type: 'button', role: 'switch', 'aria-checked': p.tuckNav, className: 'hgt-row', onClick: () => m.setPref('tuckNav', !p.tuckNav) }, [el('span', { key: 'l' }, 'Move Library, Routines, Connections into Go-To'), el('span', { key: 'w', className: cx('hgt-switch', p.tuckNav && 'is-on') })]),
    el('button', { key: 'e', type: 'button', className: 'hgt-row', onClick: () => m.setEdit(true) }, 'Reorder agents and sections…'),
    el('div', { key: 'y', className: 'hgt-sep' }),
    el('button', { key: 'z', type: 'button', className: 'hgt-link hgt-center', onClick: () => m.resetView() }, 'Reset view to defaults')
  ])
}

function focusDeckTitle(node) { node?.focus({ preventScroll: true }) }

function deckPosition(ref) {
  const pos = popAt(ref, true)
  if (!pos) return undefined
  const width = Math.min(300, window.innerWidth - 16)
  return { ...pos, width, boxSizing: 'border-box', left: Math.max(8, Math.min(pos.left, window.innerWidth - width - 8)) }
}

// ── agent list ───────────────────────────────────────────────────────────────

const SECTION_NAMES = { pinnedChats: 'Pinned chats', pinnedAgents: 'Pinned agents', allAgents: 'All agents' }

function Arrows({ onUp, onDown, first, last, label }) {
  return els('span', { className: 'hgt-arrows' }, [
    el('button', { key: 'u', type: 'button', disabled: first, 'aria-label': `Move ${label} up`, onClick: e => { e.stopPropagation(); onUp() } }, jsx(Icon, { name: 'up', size: 12 })),
    el('button', { key: 'd', type: 'button', disabled: last, 'aria-label': `Move ${label} down`, onClick: e => { e.stopPropagation(); onDown() } }, jsx(Icon, { name: 'down', size: 12 }))
  ])
}

function useDrag(m) {
  const drag = useRef(null)
  const [mark, setMark] = useState(null)
  const start = (kind, id, section) => e => {
    drag.current = { kind, id, section }
    try {
      e.dataTransfer.effectAllowed = 'move'
      e.dataTransfer.setData('text/plain', id)
    } catch {}
  }
  const after = e => {
    const r = e.currentTarget.getBoundingClientRect()
    return e.clientY > r.top + r.height / 2
  }
  const over = (kind, id, section) => e => {
    const d = drag.current
    if (!d) return
    const ok = d.kind === kind || (d.kind === 'agent' && kind === 'agentSection')
    if (!ok) return
    e.preventDefault()
    e.stopPropagation()
    setMark({ kind, id, section, after: kind === 'agentSection' ? true : after(e) })
  }
  const drop = (kind, id, section, nextId) => e => {
    const d = drag.current
    if (!d) return
    e.preventDefault()
    e.stopPropagation()
    const isAfter = kind === 'agentSection' ? true : after(e)
    const before = isAfter ? nextId : id
    if (d.kind === 'section' && kind === 'section' && d.id !== id) m.placeSection(d.id, before)
    else if (d.kind === 'pinnedChat' && kind === 'pinnedChat' && d.id !== id) m.placePinnedChat(d.id, before)
    else if (d.kind === 'agent' && (kind === 'agent' || kind === 'agentSection') && d.id !== id) m.placeAgent(d.id, section, kind === 'agentSection' ? null : before)
    drag.current = null
    setMark(null)
  }
  const end = () => {
    drag.current = null
    setMark(null)
  }
  const markOf = (kind, id) => (mark && mark.kind === kind && mark.id === id ? (mark.after ? 'after' : 'before') : null)
  return { start, over, drop, end, markOf }
}

/** Arrow keys, Home and End move between agent rows (Alt+arrows still reorder). */
function moveFocus(e) {
  if (e.altKey || e.metaKey || e.ctrlKey || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
  const here = e.target.closest?.('.hgt-agent:not(.hgt-pchat)')
  if (!here) return
  const rows = [...e.currentTarget.querySelectorAll('.hgt-agent:not(.hgt-pchat)')]
  const i = rows.indexOf(here)
  const j = e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : i + (e.key === 'ArrowDown' ? 1 : -1)
  const next = rows[Math.max(0, Math.min(rows.length - 1, j))]
  if (!next || next === here) return
  e.preventDefault()
  next.focus()
  next.scrollIntoView?.({ block: 'nearest' })
}

const liveWord = live => (live === 'working' ? 'Working' : live === 'needs' ? 'Needs you' : '')

function AgentRow({ m, s, agent, section, index, count, dnd, nextId }) {
  const p = s.prefs
  const live = s.live[agent.key]
  const fresh = C.isNew(agent, p)
  const selected = s.selected === agent.key
  const size = s.rail ? (s.railCollapsed ? 28 : 24) : p.density === 'compact' ? 22 : p.density === 'comfortable' ? 30 : 34
  const age = C.shortAge(agent.lastActive, nowSec(), tz())
  const hint = [agent.name, agent.lastPreview, age].filter(Boolean).join(' · ')
  return els('div', {
    className: cx('hgt-agentwrap', dnd.markOf('agent', agent.key) && `drop-${dnd.markOf('agent', agent.key)}`),
    draggable: s.edit || p.sort === 'manual',
    onDragStart: dnd.start('agent', agent.key, section),
    onDragOver: dnd.over('agent', agent.key, section),
    onDrop: dnd.drop('agent', agent.key, section, nextId),
    onDragEnd: dnd.end
  }, [
    els('button', {
      key: 'b', type: 'button', className: cx('hgt-agent', selected && 'is-selected'), title: hint, 'aria-current': selected ? 'true' : undefined,
      'aria-label': [agent.name, liveWord(live), fresh ? 'New activity' : '', age].filter(Boolean).join(', '),
      onClick: () => !s.edit && m.selectAgent(agent.key, s.wide),
      onKeyDown: e => {
        if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
          e.preventDefault()
          m.stepAgent(agent.key, e.key === 'ArrowUp' ? -1 : 1)
        }
      },
      onContextMenu: e => {
        e.preventDefault()
        m.togglePinAgent(agent.key)
      }
    }, [
      s.edit ? el('span', { key: 'g', className: 'hgt-grip' }, jsx(Icon, { name: 'grip', size: 12 })) : null,
      jsx(Avatar, { key: 'a', agent, src: s.avatars[agent.key], size }),
      els('span', { key: 'm', className: 'hgt-meta' }, [
        el('span', { key: 'n', className: 'hgt-name' }, agent.name),
        p.density === 'detailed' && (agent.lastPreview || agent.description) ? el('span', { key: 'p', className: 'hgt-sub' }, agent.lastPreview || agent.description) : null
      ]),
      s.edit
        ? null
        : els('span', { key: 'r', className: 'hgt-right' }, [
            live === 'working' ? el('span', { key: 'w', className: 'hgt-spin', title: 'Working', 'aria-label': 'Working' }) : null,
            live === 'needs' ? el('span', { key: 'n', className: 'hgt-needs', title: 'Needs you', 'aria-label': 'Needs you' }, '!') : null,
            p.density !== 'compact' && age ? el('span', { key: 't', className: 'hgt-age' }, age) : null,
            fresh ? el('span', { key: 'f', className: 'hgt-new', title: 'New activity', 'aria-label': 'New activity' }) : null
          ])
    ]),
    s.edit ? jsx(Arrows, { key: 'x', label: agent.name, first: index === 0, last: index === count - 1, onUp: () => m.stepAgent(agent.key, -1), onDown: () => m.stepAgent(agent.key, 1) }) : null
  ])
}

function PinnedChatRow({ m, s, chat, index, count, dnd, nextId }) {
  const agent = s.agents.find(a => a.key === chat.agentKey)
  if (!agent) return null
  const on = s.focused === chat.sessionId
  const unread = m.isChatUnread(chat, s.focused)
  if (s.rail && s.railCollapsed)
    // The folded menu: a chip with the chat's first words and a small avatar for whose chat it is.
    return el('div', { className: 'hgt-agentwrap' },
      els('button', { type: 'button', className: cx('hgt-agent hgt-pchip', on && 'is-selected', unread && 'is-unread'), title: `${chat.title || 'Untitled chat'} · ${agent.name}`, 'aria-label': `${chat.title || 'Untitled chat'}, ${agent.name}`, onClick: () => m.openPinned(chat) }, [
        jsx(Avatar, { key: 'a', agent, src: s.avatars[agent.key], size: 14 }),
        el('span', { key: 't', className: 'hgt-pchip-t', 'aria-hidden': true }, chat.title || 'Untitled')
      ]))
  return els('div', {
    className: cx('hgt-agentwrap', dnd.markOf('pinnedChat', chat.sessionId) && `drop-${dnd.markOf('pinnedChat', chat.sessionId)}`),
    draggable: true,
    onDragStart: dnd.start('pinnedChat', chat.sessionId),
    onDragOver: dnd.over('pinnedChat', chat.sessionId),
    onDrop: dnd.drop('pinnedChat', chat.sessionId, null, nextId),
    onDragEnd: dnd.end
  }, [
    els('button', { key: 'b', type: 'button', className: cx('hgt-agent hgt-pchat', on && 'is-selected', unread && 'is-unread'), title: `${chat.title} · ${agent.name}${unread ? ' · new' : ''}`, onClick: () => !s.edit && m.openPinned(chat) }, [
      s.edit ? el('span', { key: 'g', className: 'hgt-grip' }, jsx(Icon, { name: 'grip', size: 12 })) : null,
      jsx(Avatar, { key: 'a', agent, src: s.avatars[agent.key], size: s.rail ? 14 : 18 }),
      // Pinned chats stay one compact line in every density; the agent's avatar (and the tooltip) say whose chat it is.
      els('span', { key: 'm', className: 'hgt-meta' }, [el('span', { key: 't', className: 'hgt-name hgt-normal' }, chat.title || 'Untitled chat')])
    ]),
    s.edit
      ? jsx(Arrows, { key: 'x', label: chat.title, first: index === 0, last: index === count - 1, onUp: () => m.stepPinnedChat(chat.sessionId, -1), onDown: () => m.stepPinnedChat(chat.sessionId, 1) })
      : el('button', { key: 'u', type: 'button', className: 'hgt-pinbtn is-on', title: 'Unpin', 'aria-label': `Unpin ${chat.title}`, onClick: () => m.unpinChat(chat) }, jsx(Icon, { name: 'pin', size: 13 }))
  ])
}

function AgentList({ m, s }) {
  const dnd = useDrag(m)
  // After "All agents" (back from one agent's chats), keep the keyboard on the agent you came from.
  useEffect(() => {
    if (!s.focusSelected) return
    try {
      document.querySelector('.hgt-root .hgt-agent.is-selected')?.focus()
    } catch {}
    m.focusDone()
  }, [s.focusSelected])
  const p = s.prefs
  const { pinned, rest } = C.arrangeAgents(s.agents, p)
  const opts = { query: s.query, show: p.show, sort: p.sort, status: s.live, prefs: p }
  const lists = { pinnedAgents: C.viewAgents(pinned, opts), allAgents: C.viewAgents(rest, opts) }
  const q = s.query.trim().toLowerCase()
  const showPins = s.rail ? p.pinnedChatsInRail : p.pinnedChatsInList
  // Folded, the menu has no section heads to reopen a closed section, so the chips always show.
  const pinsOpen = p.pinnedChatsOpen || (s.rail && s.railCollapsed)
  const pinnedChats = showPins ? m.pinnedChats().filter(c => s.agents.some(a => a.key === c.agentKey) && (!q || c.title.toLowerCase().includes(q))) : []
  const counts = { pinnedChats: pinnedChats.length, pinnedAgents: lists.pinnedAgents.length, allAgents: lists.allAgents.length }
  if (s.roster.status === 'loading' && !s.agents.length) return el('div', { className: 'hgt-muted hgt-pad' }, 'Loading agents…')
  if (s.roster.status === 'error' && !s.agents.length)
    return els('div', { className: 'hgt-pad' }, [el('div', { key: 'e', className: 'hgt-muted' }, s.roster.error || 'Could not load agents.'), el('button', { key: 'r', type: 'button', className: 'hgt-link', onClick: () => m.refreshRoster() }, 'Try again')])
  const filterNote = !s.edit && (p.show !== 'all' || p.sort !== 'manual')
    ? el('div', { className: 'hgt-note-line' }, [p.show !== 'all' ? `Showing: ${SEG.show.find(x => x[0] === p.show)[1]}` : '', p.sort !== 'manual' ? `Sorted: ${SEG.sort.find(x => x[0] === p.sort)[1]}` : ''].filter(Boolean).join(' · '))
    : null
  const sections = p.sectionOrder.filter(id => id !== 'pinnedChats' || showPins).map((id, si, order) => {
    if (!counts[id] && !(s.edit && id === 'pinnedAgents')) return null
    const head = els('div', {
      key: 'h',
      className: cx('hgt-sechead', dnd.markOf('section', id) && `drop-${dnd.markOf('section', id)}`),
      draggable: s.edit,
      onDragStart: dnd.start('section', id),
      onDragOver: dnd.over('section', id),
      onDrop: dnd.drop('section', id, null, order[si + 1] ?? null),
      onDragEnd: dnd.end
    }, [
      s.edit ? el('span', { key: 'g', className: 'hgt-grip' }, jsx(Icon, { name: 'grip', size: 12 })) : null,
      id === 'pinnedChats'
        ? els('button', { key: 't', type: 'button', className: 'hgt-captoggle', 'aria-expanded': p.pinnedChatsOpen, onClick: () => m.setPref('pinnedChatsOpen', !p.pinnedChatsOpen) }, [el('span', { key: 'c', className: cx('hgt-caret', !p.pinnedChatsOpen && 'is-closed') }, jsx(Icon, { name: 'chevron', size: 11 })), `${SECTION_NAMES[id]} · ${counts[id]}`])
        : el('span', { key: 't', className: 'hgt-capt' }, `${SECTION_NAMES[id]} · ${counts[id]}`),
      s.edit ? jsx(Arrows, { key: 'x', label: SECTION_NAMES[id], first: si === 0, last: si === order.length - 1, onUp: () => m.placeSection(id, order[si - 1]), onDown: () => m.placeSection(id, order[si + 2] ?? null) }) : null
    ])
    let body = null
    if (id === 'pinnedChats') {
      body = pinsOpen ? pinnedChats.map((chat, i) => jsx(PinnedChatRow, { key: chat.sessionId, m, s, chat, index: i, count: pinnedChats.length, dnd, nextId: pinnedChats[i + 1]?.sessionId ?? null })) : null
    } else {
      const list = lists[id]
      body = list.length
        ? list.map((agent, i) => jsx(AgentRow, { key: agent.key, m, s, agent, section: id, index: i, count: list.length, dnd, nextId: list[i + 1]?.key ?? null }))
        : s.edit && id === 'pinnedAgents'
          ? el('div', { className: 'hgt-drophint', onDragOver: dnd.over('agentSection', id, id), onDrop: dnd.drop('agentSection', id, id, null) }, 'Drag an agent here to pin it')
          : null
    }
    return els('section', { key: id, className: 'hgt-section', 'aria-label': SECTION_NAMES[id], onDragOver: id !== 'pinnedChats' ? dnd.over('agentSection', id, id) : undefined, onDrop: id !== 'pinnedChats' ? dnd.drop('agentSection', id, id, null) : undefined }, [head, el(Fragment, { key: 'b' }, body)])
  })
  const nothing = !counts.pinnedChats && !counts.pinnedAgents && !counts.allAgents
  return els('div', { className: 'hgt-scroll', onKeyDown: moveFocus }, [
    s.edit ? els('div', { key: 'e', className: 'hgt-editbar' }, [el('span', { key: 't' }, 'Drag rows and sections, or use the arrows. Right-click an agent to pin it.'), el('button', { key: 'd', type: 'button', onClick: () => m.setEdit(false) }, 'Done')]) : null,
    filterNote ? el(Fragment, { key: 'n' }, filterNote) : null,
    ...sections,
    nothing && !s.edit ? el('div', { key: 'none', className: 'hgt-muted hgt-pad' }, q || p.show !== 'all' ? 'No agents match.' : 'No agents yet.') : null
  ])
}

// ── one agent: bot card + chats ──────────────────────────────────────────────

function ChatRow({ m, s, agent, row, compact = false }) {
  const pinned = m.isPinned(row.id)
  const on = s.focused === row.id
  const unread = compact && m.isChatUnread({ sessionId: row.id, agentKey: agent.key, at: row.startedAt }, s.focused)
  const live = s.sessionLive[agent.key]?.[row.id]
  const Dot = SDK.SessionStatusDot
  return els('div', { className: 'hgt-chatwrap' }, [
    els('button', { key: 'b', type: 'button', className: cx('hgt-chat', compact && 'is-compact', on && 'is-selected', unread && 'is-unread'), onClick: () => m.openChat(agent.key, row.id), title: row.title }, [
      Dot ? el('span', { key: 'd', className: 'hgt-chatdot' }, jsx(Dot, { storedSessionId: row.id })) : null,
      // Pinned chats: one line, the title and its age, so they don't crowd the agent's other chats.
      compact ? el('span', { key: 't', className: 'hgt-name hgt-normal hgt-chattitle' }, row.title) : null,
      compact ? el('span', { key: 'a', className: 'hgt-chatage' }, live === 'needs' ? 'Needs you' : live === 'working' ? 'Working…' : C.shortAge(row.startedAt, nowSec(), tz())) : null,
      compact ? null : els('span', { key: 'm', className: 'hgt-meta' }, [
        el('span', { key: 't', className: 'hgt-name hgt-normal' }, row.title),
        el('span', { key: 's', className: 'hgt-sub' }, [live === 'needs' ? 'Needs you' : live === 'working' ? 'Working…' : row.messages != null ? `${row.messages} messages` : '', C.shortAge(row.startedAt, nowSec(), tz())].filter(Boolean).join(' · '))
      ])
    ]),
    el('button', { key: 'p', type: 'button', className: cx('hgt-pinbtn', pinned && 'is-on'), title: pinned ? 'Unpin' : 'Pin', 'aria-label': `${pinned ? 'Unpin' : 'Pin'} ${row.title}`, 'aria-pressed': pinned, onClick: () => m.togglePinChat(agent.key, row) }, jsx(Icon, { name: 'pin', size: 13 }))
  ])
}

function AgentColumn({ m, s, column, tools = false }) {
  const agent = s.agents.find(a => a.key === s.selected)
  if (!agent) return el('div', { className: 'hgt-muted hgt-pad' }, 'Pick an agent to see its chats.')
  const data = s.sessions[agent.key] || { status: 'loading', rows: [] }
  const q = s.chatQuery.trim().toLowerCase()
  const rows = data.rows.filter(r => !q || r.title.toLowerCase().includes(q))
  const pinnedIds = new Set(m.pinnedChats().map(c => c.sessionId))
  const pinnedRows = rows.filter(r => pinnedIds.has(r.id))
  const groups = C.groupChats(rows.filter(r => !pinnedIds.has(r.id)), nowSec(), tz())
  const onBot = agent.canonicalId && s.focused === agent.canonicalId
  const live = s.live[agent.key]
  return els('div', { className: 'hgt-scroll' }, [
    column ? null : els('button', { key: 'back', type: 'button', className: 'hgt-back', 'data-hgt-back': '', onClick: () => m.back() }, [jsx(Icon, { key: 'i', name: 'back', size: 14 }), 'All agents']),
    els('div', { key: 'cs', className: cx('hgt-searchrow', tools && 'hgt-rel') }, [
      els('label', { key: 's', className: 'hgt-search' }, [jsx(Icon, { key: 'i', name: 'search', size: 14 }), el('input', { key: 'q', value: s.chatQuery, placeholder: tools ? 'Search chats' : `Search ${agent.name}’s chats`, 'aria-label': `Search ${agent.name}’s chats`, onChange: e => m.setChatQuery(e.target.value) })]),
      // Beside Search chats: Mark all read (this agent's chats, the list being searched).
      el('button', { key: 'r', type: 'button', className: 'hgt-icon', title: tools ? 'Mark all read' : `Mark ${agent.name} read`, 'aria-label': tools ? `Mark all read: ${agent.name}’s chats` : `Mark ${agent.name} read`, onClick: () => m.markAgentRead(agent.key) }, jsx(Icon, { name: 'checks' })),
      tools ? jsx(ChatTools, { key: 't', m, s }) : null
    ]),
    els('div', { key: 'card', className: cx('hgt-card', onBot && 'is-on'), role: 'button', tabIndex: 0, title: agent.description || undefined, 'aria-label': `${agent.name} main chat`, 'aria-current': onBot ? 'true' : undefined, onClick: () => m.openBot(agent.key), onKeyDown: e => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), m.openBot(agent.key)) }, [
      els('div', { key: 'r', className: 'hgt-cardrow' }, [
        jsx(Avatar, { key: 'a', agent, src: s.avatars[agent.key], size: 34 }),
        els('div', { key: 'm', className: 'hgt-meta' }, [
          el('div', { key: 'n', className: 'hgt-cardname' }, agent.name),
          el('div', { key: 'x', className: 'hgt-sub' }, [liveWord(live) || 'Idle', agent.model || null, agent.profile !== agent.name ? agent.profile : null].filter(Boolean).join(' · '))
        ])
      ]),
      els('div', { key: 'c', className: 'hgt-cta' }, [el('span', { key: 't' }, agent.canonicalId ? (onBot ? '● Main chat' : 'Main chat') : `Start a chat with ${agent.name}`), el('span', { key: 'a' }, '›')])
    ]),
    els('div', { key: 'act', className: 'hgt-actions' }, [
      els('button', { key: 'n', type: 'button', className: 'hgt-btn', onClick: () => m.newChat(agent.key) }, [jsx(Icon, { key: 'i', name: 'plus', size: 13 }), 'New chat']),
      els('button', { key: 's', type: 'button', className: 'hgt-btn', onClick: () => m.agentSettings(agent.key) }, [jsx(Icon, { key: 'i', name: 'gear', size: 13 }), 'Settings'])
    ]),
    data.status === 'loading' && !data.rows.length ? el('div', { key: 'l', className: 'hgt-muted hgt-pad' }, 'Loading chats…') : null,
    data.status === 'error' && !data.rows.length ? els('div', { key: 'e', className: 'hgt-pad' }, [el('div', { key: 'm', className: 'hgt-muted' }, data.error), el('button', { key: 'r', type: 'button', className: 'hgt-link', onClick: () => m.reloadChats(agent.key) }, 'Try again')]) : null,
    data.status === 'ready' && !rows.length ? el('div', { key: 'n', className: 'hgt-muted hgt-pad' }, q ? 'No chats match.' : 'No other chats yet.') : null,
    pinnedRows.length ? els('section', { key: 'pin', className: 'hgt-section' }, [el('div', { key: 'h', className: 'hgt-sechead' }, el('span', { className: 'hgt-capt' }, 'Pinned')), ...pinnedRows.map(r => jsx(ChatRow, { key: r.id, m, s, agent, row: r, compact: true }))]) : null,
    ...groups.map(g => els('section', { key: g.label, className: 'hgt-section' }, [el('div', { key: 'h', className: 'hgt-sechead' }, el('span', { className: 'hgt-capt' }, g.label)), ...g.rows.map(r => jsx(ChatRow, { key: r.id, m, s, agent, row: r }))]))
  ])
}

// ── the separate Chats pane (third column) ───────────────────────────────────

function ChatsPane({ m }) {
  const s0 = useSyncExternalStore(m.subscribe, m.getSnapshot, m.getSnapshot)
  const [ref, width] = useWidth()
  useEffect(() => {
    m.setChatsPane(width)
  }, [width])
  useEffect(() => () => m.setChatsPane(0), [])
  const s = { ...s0, wide: true }
  return els('div', { ref, className: cx('hgt-root hgt-chatspane', `hgt-d-${s.prefs.density}`) }, [
    el('style', { key: 'css' }, CSS),
    jsx(AgentColumn, { key: 'c', m, s, column: true })
  ])
}

// ── rail button page: show the agents, then go back to where you were ────────

function DeckRoute({ m }) {
  useEffect(() => {
    m.showAgents()
    try {
      SDK.host.navigate(m.lastPath())
    } catch {}
  }, [])
  return el('div', { className: 'hgt-muted hgt-pad' }, 'Showing your agents…')
}

// ── the agent list inside the app's left menu (redesign) ─────────────────────
// Mounted from a title-bar slot, which the redesign keeps mounted (hidden) at all times; its content
// node is then moved into the left menu, between the menu's buttons and its foot (Notifications,
// Settings). If the menu can't be found, nothing moves and the agent list stays in Agent Deck's pane.

const RAIL = '[data-slot=global-nav]'

function RailAgents({ m }) {
  const s0 = useSyncExternalStore(m.subscribe, m.getSnapshot, m.getSnapshot)
  const portal = usePortal()
  const want = portal && s0.prefs.agentsInRail
  const holder = useRef(null)
  const node = useRef(null)
  useLayoutEffect(() => {
    if (!want) return undefined
    const place = () => {
      const el = node.current
      const rail = document.querySelector(RAIL)
      if (!el) return
      if (!rail) {
        if (el.parentNode !== holder.current) holder.current?.appendChild(el)
        m.setRail(false)
        return
      }
      if (el.parentNode !== rail) rail.insertBefore(el, rail.querySelector(':scope > .portal-rail-foot'))
      m.setRail(true, rail.dataset.collapsed === 'true')
    }
    place()
    const t = setInterval(place, 1000)
    let mo = null
    try {
      mo = new MutationObserver(place)
      const rail = document.querySelector(RAIL)
      if (rail) mo.observe(rail, { attributes: true, attributeFilter: ['data-collapsed'] })
    } catch {}
    return () => {
      clearInterval(t)
      mo?.disconnect()
      const el = node.current
      if (el && holder.current && el.parentNode !== holder.current) holder.current.appendChild(el)
      m.setRail(false)
    }
  }, [want])
  const s = { ...s0, wide: true, rail: true }
  return el('div', { ref: holder, hidden: true }, el('div', { ref: node, className: cx('hgt-root hgt-rail', `hgt-d-${s.prefs.density}`, s.railCollapsed && 'is-collapsed', s.edit && 'is-editing') },
    want && s0.railMounted
      ? [el('style', { key: 'css' }, CSS), jsx(SearchRow, { key: 's', m, s }), jsx(AgentList, { key: 'l', m, s })]
      : null))
}

// ── root ─────────────────────────────────────────────────────────────────────

function Root({ m }) {
  const s0 = useSyncExternalStore(m.subscribe, m.getSnapshot, m.getSnapshot)
  const [ref, width] = useWidth()
  const box = useRef(null)
  const attach = useCallback(node => {
    box.current = node
    ref(node)
  }, [])
  useEffect(() => {
    const report = () => {
      const node = box.current
      if (!node) return
      const r = node.getBoundingClientRect()
      if (r.width > 0) m.setLayout({ viewport: window.innerWidth, left: r.left, agentsWidth: r.width })
    }
    report()
    // The app's rail can widen or narrow without resizing the window or this list.
    const t = setInterval(report, 1500)
    window.addEventListener('resize', report)
    return () => {
      clearInterval(t)
      window.removeEventListener('resize', report)
    }
  }, [width])
  // Chats show in the separate Chats pane when it is open; otherwise beside the list when wide enough.
  const external = s0.chatsPane > 0
  const wide = external || (s0.prefs.twoColumn && width >= TWO_COLUMN_MIN)
  const s = { ...s0, wide }
  const densityClass = `hgt-d-${s.prefs.density}`
  if (s0.railMounted) {
    // The agents are in the left menu: this pane is the selected agent's chats column.
    return els('div', { ref: attach, className: cx('hgt-root hgt-chatsonly', densityClass), 'data-hgt-layout': 'rail' }, [
      el('style', { key: 'css' }, CSS),
      s.prefs.tuckTabs ? el('style', { key: 'tuck' }, TUCK_CSS) : null,
      // Go-To and Apps head the chats column, so the left menu keeps its room for the agents.
      jsx(Header, { key: 'h', m, s, tools: false }),
      jsx(AgentColumn, { key: 'c', m, s: { ...s, wide: true }, column: true, tools: true })
    ])
  }
  let body
  if (wide && s.selected && !external) {
    body = els('div', { className: 'hgt-cols' }, [
      el('div', { key: 'l', className: 'hgt-col hgt-col-list' }, jsx(AgentList, { m, s })),
      el('div', { key: 'r', className: 'hgt-col hgt-col-agent' }, jsx(AgentColumn, { m, s, column: true }))
    ])
  } else if (!wide && s.view === 'agent' && s.selected) {
    body = el('div', { className: 'hgt-slide' }, jsx(AgentColumn, { m, s, column: false }))
  } else {
    body = jsx(AgentList, { m, s })
  }
  return els('div', { ref: attach, className: cx('hgt-root', densityClass, s.edit && 'is-editing'), 'data-hgt-width': width, 'data-hgt-layout': wide ? 'columns' : 'one' }, [
    el('style', { key: 'css' }, CSS),
    s.prefs.tuckTabs ? el('style', { key: 'tuck' }, TUCK_CSS) : null,
    jsx(Header, { key: 'h', m, s }),
    !wide && s.view === 'agent' && s.selected ? null : jsx(SearchRow, { key: 's', m, s }),
    el(Fragment, { key: 'b' }, body)
  ])
}

// Hide the sidebar's tab strip only while this list is the active tab; Go-To opens the others.
// Picking another tab from Go-To brings the strip back, so its Agents tab is one click away.
// The whole header row goes (tab strip and the empty titlebar band above it), so the list starts at
// the top. In the native app the row keeps a titlebar-high band for the window controls.
const ROW_AGENTS = `div:has(> [data-slot=context-menu-trigger] > [role=tablist] > [data-pane-tab-id="${PANE_ID}"][data-active=true])`
const ROW_CHATS = `div:has(> [data-slot=context-menu-trigger] > [role=tablist] > [data-pane-tab-id="${PLUGIN_ID}:chats"]:only-child)`
const TUCK_CSS = `[data-slot=context-menu-trigger]:has(> [role=tablist] > [data-pane-tab-id="${PANE_ID}"][data-active=true]){display:none!important}
[data-slot=context-menu-trigger]:has(> [role=tablist] > [data-pane-tab-id="${PLUGIN_ID}:chats"]:only-child){display:none!important}
html[data-hgt-env=web] ${ROW_AGENTS},html[data-hgt-env=web] ${ROW_CHATS}{display:none!important}
html[data-hgt-env=web] div:has(> * > * > * > .hgt-chatspane) > div.shrink-0:first-child{display:none!important}
html[data-hgt-env=native] ${ROW_AGENTS},html[data-hgt-env=native] ${ROW_CHATS}{height:auto!important;min-height:38px}`

const IS_NATIVE = (() => {
  try {
    return /Electron/i.test(navigator.userAgent)
  } catch {
    return false
  }
})()

/** Room to leave on the left of the header for the app's floating titlebar buttons (the sidebar
 *  toggle) once the header moves up into that band. */
function useTitlebarClearance(ref, active) {
  const [pad, setPad] = useState(0)
  useEffect(() => {
    if (!active) {
      setPad(0)
      return
    }
    const measure = () => {
      const head = ref.current
      if (!head) return
      const h = head.getBoundingClientRect()
      let need = 0
      for (const el of document.querySelectorAll('div.fixed')) {
        if (!String(el.className).includes('titlebar-controls')) continue
        const r = el.getBoundingClientRect()
        if (!r.width || r.bottom <= h.top || r.top >= h.bottom || r.right <= h.left || r.left >= h.right) continue
        need = Math.max(need, Math.ceil(r.right - h.left + 6))
      }
      setPad(p => (p === need ? p : need))
    }
    measure()
    const t = setInterval(measure, 1500)
    window.addEventListener('resize', measure)
    return () => {
      clearInterval(t)
      window.removeEventListener('resize', measure)
    }
  }, [active])
  return pad
}

/* The redesigned interface: the same parts, drawn with the redesign's own tokens (agent cards,
 * action buttons, mono captions, chat rows), so Agent Deck reads as part of that shell. */
const P = 'html[data-shell=portal] .hgt-root'
const PORTAL_CSS = `
${P}{font-family:var(--portal-font-body,inherit);color:var(--portal-text-primary,var(--ui-text-primary))}
${P} .hgt-top{padding:12px var(--portal-sidebar-gutter,10px) 8px;gap:6px}
${P} .hgt-goto{height:36px;padding:0 var(--portal-sidebar-action-pad,10px);border:0;border-radius:var(--portal-radius-control,8px);background:var(--portal-sidebar-action);font-weight:var(--portal-sidebar-action-weight,600);font-size:var(--portal-type-ui-size,13px)}
${P} .hgt-goto:hover,${P} .hgt-goto[aria-expanded=true]{background:var(--portal-sidebar-press)}
${P} .hgt-icon{width:32px;height:32px;border-radius:var(--portal-radius-control,8px);color:var(--portal-text-secondary)}
${P} .hgt-icon:hover,${P} .hgt-icon.is-open{background:var(--portal-sidebar-press);color:var(--portal-text-primary)}
${P} .hgt-searchrow{padding:0 var(--portal-sidebar-gutter,10px) 8px}
${P} .hgt-search{height:36px;border:0;border-radius:var(--portal-radius-control,8px);box-shadow:inset 0 0 0 1px var(--portal-sidebar-action-rim);color:var(--portal-text-quaternary);font-size:var(--portal-type-ui-size,13px)}
${P} .hgt-search:focus-within{box-shadow:inset 0 0 0 1px var(--portal-text-brand)}
${P} .hgt-scroll{padding:0 var(--portal-sidebar-gutter,8px) 40px}
${P} .hgt-sechead{padding:16px 4px 6px;text-transform:none;letter-spacing:0;font:var(--portal-sidebar-label-size,11px)/var(--portal-sidebar-label-line,1.2) var(--portal-sidebar-label-font,var(--portal-font-signal));color:var(--portal-text-quaternary)}
${P} .hgt-captoggle{text-transform:none;letter-spacing:0}
${P} .hgt-agentwrap{margin-bottom:6px}
${P} .hgt-agent{gap:var(--portal-sidebar-agent-gap,10px);padding:var(--portal-sidebar-agent-pad-block,10px) var(--portal-sidebar-agent-pad-end,10px) var(--portal-sidebar-agent-pad-block,10px) var(--portal-sidebar-agent-pad-start,10px);border-radius:var(--portal-sidebar-agent-radius,10px);background:var(--portal-sidebar-agent-fill);box-shadow:var(--portal-sidebar-agent-shadow,none),inset 0 0 0 1px var(--portal-sidebar-agent-rule,transparent)}
${P}.hgt-d-compact .hgt-agent{padding-block:6px}
${P} .hgt-agent:hover{background:var(--portal-sidebar-agent-fill);filter:brightness(1.12)}
${P} .hgt-agent.is-selected{background:var(--portal-sidebar-agent-fill-open);box-shadow:var(--portal-sidebar-agent-shadow,none),inset 0 0 0 1px var(--portal-sidebar-agent-rule-open,transparent);filter:none}
${P} .hgt-name{font-size:var(--portal-type-ui-size,13px);font-weight:600}
${P} .hgt-sub,${P} .hgt-age{font:var(--portal-sidebar-caption,11px)/1.3 var(--portal-font-signal,inherit);color:var(--portal-sidebar-agent-subtitle,var(--portal-text-quaternary))}
${P} .hgt-agent.is-selected .hgt-sub,${P} .hgt-agent.is-selected .hgt-age,${P} .hgt-agent.is-selected .hgt-right{color:var(--portal-sidebar-agent-subtitle-open,inherit)}
${P} .hgt-new{background:var(--portal-text-brand,var(--ui-accent))}
${P} .hgt-agent.is-selected .hgt-new{background:currentColor}
${P} .hgt-needs{font:600 10px/14px var(--portal-font-signal,inherit);background:color-mix(in srgb,var(--portal-status-error-ink,#f0949e) 22%,transparent);color:var(--portal-status-error-ink,#f0949e)}
${P} .hgt-root .hgt-agent.hgt-pchat,${P} .hgt-agent.hgt-pchat{background:none;box-shadow:none;padding:6px 8px}
${P} .hgt-agent.hgt-pchat:hover{background:var(--portal-sidebar-hover)}
${P} .hgt-agent.hgt-pchat.is-selected{background:var(--portal-sidebar-row-selected)}
${P} .hgt-card{margin:4px 0 10px;padding:12px;border:0;border-radius:var(--portal-sidebar-machine-radius,12px);background:var(--portal-sidebar-card);box-shadow:inset 0 0 0 1px var(--portal-stroke-hairline,transparent)}
${P} .hgt-card:hover{box-shadow:inset 0 0 0 1px var(--portal-sidebar-agent-rule-open,var(--portal-text-brand))}
${P} .hgt-card.is-on{background:var(--portal-sidebar-card)}
${P} .hgt-cardname{font:300 22px/1.1 var(--portal-font-display,inherit);letter-spacing:-.5px}
${P} .hgt-card .hgt-sub{margin-top:4px;text-transform:uppercase;letter-spacing:.06em;color:var(--portal-text-quaternary)}
${P} .hgt-cta{height:38px;margin-top:12px;padding:0 12px;border-radius:var(--portal-radius-control,8px);background:var(--portal-sidebar-agent-fill);box-shadow:inset 0 0 0 1px var(--portal-sidebar-agent-rule,transparent);color:inherit;font-size:var(--portal-type-ui-size,13px)}
${P} .hgt-card.is-on .hgt-cta{background:var(--portal-sidebar-agent-fill-open);box-shadow:inset 0 0 0 1px var(--portal-sidebar-agent-rule-open,transparent);color:inherit}
${P} .hgt-actions{margin:0 0 6px}
${P} .hgt-btn{height:38px;border:0;border-radius:var(--portal-radius-control,8px);background:var(--portal-sidebar-action);font-weight:var(--portal-sidebar-action-weight,600);font-size:var(--portal-type-ui-size,13px)}
${P} .hgt-btn:hover{background:var(--portal-sidebar-press)}
${P} .hgt-chat{min-height:var(--portal-sidebar-chat-row,40px);border-radius:var(--portal-sidebar-chat-radius,8px);padding:4px 8px}
${P} .hgt-chat:hover{background:none;box-shadow:inset 0 0 0 var(--portal-sidebar-row-hover-rule-width,1px) var(--portal-sidebar-row-hover-rule,var(--portal-stroke-hairline))}
${P} .hgt-chat.is-selected{background:var(--portal-sidebar-row-selected)}
${P} .hgt-chat.is-compact{min-height:28px;padding:2px 8px}
${P} .hgt-chat.is-unread .hgt-name{font-weight:700}
${P} .hgt-chatage{font:var(--portal-sidebar-caption,11px)/1.3 var(--portal-font-signal,inherit);color:var(--portal-text-quaternary)}
${P} .hgt-chat .hgt-name{font-weight:var(--portal-sidebar-row-weight,500);color:var(--portal-sidebar-chat-ink,inherit)}
${P} .hgt-chat.is-selected .hgt-name{font-weight:600;color:var(--portal-sidebar-row-selected-ink,inherit)}
${P} .hgt-back{color:var(--portal-text-secondary);margin:4px 0 8px;padding:6px 8px;border-radius:var(--portal-radius-control,8px)}
${P} .hgt-back:hover{background:var(--portal-sidebar-hover);color:var(--portal-text-primary)}
${P} .hgt-pop{border-radius:var(--portal-radius-surface,12px);border:0;background:var(--portal-surface-elevated,var(--ui-bg-elevated));box-shadow:0 18px 48px rgb(0 0 0 / .35),inset 0 0 0 1px var(--portal-stroke-hairline,transparent)}
${P} .hgt-menuitem{border-radius:var(--portal-radius-control,8px)}
${P} .hgt-menuitem:hover,${P} .hgt-row:hover,${P} .hgt-note:hover{background:var(--portal-sidebar-hover)}
${P} .hgt-cap{text-transform:none;letter-spacing:0;font-family:var(--portal-sidebar-label-font,var(--portal-font-signal))}
${P} .hgt-seg button.is-on,${P} .hgt-switch.is-on,${P} .hgt-count{background:var(--portal-surface-brand,var(--ui-accent));color:var(--portal-text-on-brand,#fff)}
${P} .hgt-col-list{border-right:0;box-shadow:inset -1px 0 0 var(--portal-stroke-divider,transparent)}
${P} button:focus-visible,${P} [role=button]:focus-visible{outline:2px solid var(--portal-focus-ring-color,var(--portal-text-brand));outline-offset:1px}
`

/* The agent list inside the redesign's left menu: rows in the menu's own style, avatars only when
 * the menu is folded. The plugin-page group above it stops growing so the list gets the room. */
const R = 'html[data-shell=portal] .hgt-rail'
const RAIL_CSS = `
html[data-shell=portal] ${RAIL}:has(> .hgt-rail) > .portal-rail-plugins{flex:0 0 auto}
${R}{flex:1 1 0;min-height:0;height:auto;margin:0 -6px;-webkit-app-region:no-drag}
${R} .hgt-top{padding:2px 6px 6px;gap:6px}
${R} .hgt-top > div{flex:1;min-width:0}
${R} .hgt-goto{width:100%;justify-content:center;height:32px}
${R} .hgt-searchrow{padding:0 6px 4px;gap:2px}
${R} .hgt-search{height:32px}
${R} .hgt-icon{width:28px;height:28px}
${R} .hgt-scroll{padding:0 6px 8px;scrollbar-width:thin}
${R} .hgt-sechead{padding:10px 4px 4px}
${R} .hgt-agentwrap{margin-bottom:2px}
${R} .hgt-agent{padding:5px 6px;gap:8px;background:none;box-shadow:none;border-radius:var(--portal-radius-control,8px)}
${R} .hgt-agent:hover{background:var(--portal-sidebar-hover);filter:none}
${R} .hgt-agent.is-selected{background:var(--portal-sidebar-agent-fill-open);box-shadow:inset 0 0 0 1px var(--portal-sidebar-agent-rule-open,transparent)}
${R} .hgt-name{font-weight:500}
${R} .hgt-sub{display:none}
${R}.is-collapsed .hgt-top,${R}.is-collapsed .hgt-searchrow,${R}.is-collapsed .hgt-sechead,${R}.is-collapsed .hgt-meta,${R}.is-collapsed .hgt-right,${R}.is-collapsed .hgt-note-line,${R}.is-collapsed .hgt-editbar{display:none}
${R}.is-collapsed .hgt-agent{justify-content:center;padding:6px 0}
${R}.is-collapsed .hgt-scroll{padding-top:6px}
${R} .hgt-agent.hgt-pchat{padding:3px 6px;gap:6px;min-height:0}
${R} .hgt-agent.hgt-pchat .hgt-name{font-size:12.5px;font-weight:500;color:var(--portal-text-primary,inherit)}
${R} .hgt-agent.hgt-pchat.is-unread .hgt-name,${R} .hgt-pchip.is-unread .hgt-pchip-t{font-weight:700;color:var(--portal-text-primary,inherit)}
${R} .hgt-section[aria-label="Pinned chats"] .hgt-agentwrap{margin-bottom:0}
${R}.is-collapsed .hgt-pchip{flex-direction:column;align-items:center;justify-content:center;gap:2px;padding:5px 2px}
${R} .hgt-pchip-t{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;width:100%;text-align:center;font-size:9.5px;line-height:11px;color:var(--portal-text-secondary,inherit);word-break:break-word}
${R} .hgt-pchip.is-selected .hgt-pchip-t{color:inherit}
${R}.is-collapsed .hgt-section[aria-label="Pinned chats"]{margin-bottom:6px;padding-bottom:6px;border-bottom:1px solid var(--portal-stroke-divider,var(--ui-border,rgba(127,127,127,.25)))}
html[data-shell=portal] .hgt-chatsonly .hgt-scroll{padding-top:2px}
html[data-shell=portal] .hgt-chatsonly .hgt-top{padding:10px var(--portal-sidebar-gutter,8px) 8px}
html[data-shell=portal] .hgt-chatsonly .hgt-top > div{flex:1;min-width:0}
html[data-shell=portal] .hgt-chatsonly .hgt-goto{width:100%;justify-content:center}
${R} .hgt-searchrow{padding-top:2px}
html[data-shell=portal] .hgt-chatsonly .hgt-searchrow{padding:0 0 8px;gap:2px}
.hgt-chatsonly .hgt-searchrow .hgt-search{flex:1 1 auto}
`

const CSS = `
.hgt-root{display:flex;flex-direction:column;height:100%;min-height:0;font-size:13px;color:var(--ui-text-primary);position:relative}
/* Low-specificity reset so each control's own padding below wins. */
:where(.hgt-root) button{font:inherit;color:inherit;background:none;border:0;cursor:pointer;padding:0}
.hgt-root button:focus-visible,.hgt-root [role=button]:focus-visible{outline:2px solid var(--ui-accent);outline-offset:-2px;border-radius:6px}
.hgt-rel{position:relative}
.hgt-top{position:relative;display:flex;align-items:center;gap:4px;padding:10px 10px 8px}
.hgt-top.is-tucked{padding-top:4px}
.hgt-spacer{flex:1}
.hgt-goto{display:flex;align-items:center;gap:6px;white-space:nowrap;min-width:0;padding:5px 8px;border-radius:8px;border:1px solid var(--ui-stroke-secondary);font-weight:600}
.hgt-goto:hover,.hgt-goto[aria-expanded=true]{border-color:var(--ui-accent)}
.hgt-icon{position:relative;display:grid;place-items:center;width:28px;height:28px;flex:none;border-radius:7px;color:var(--ui-text-secondary)}
.hgt-icon:hover,.hgt-icon.is-open{background:var(--ui-control-hover-background,var(--ui-row-hover-background));color:var(--ui-text-primary)}
.hgt-badge{position:absolute;top:0;right:-2px;min-width:15px;height:15px;padding:0 4px;border-radius:8px;background:var(--ui-red,#e5484d);color:#fff;font-size:9.5px;font-weight:700;line-height:15px;text-align:center}
.hgt-dot{position:absolute;top:4px;right:4px;width:6px;height:6px;border-radius:50%;background:var(--ui-accent)}
.hgt-goto{position:relative}
.hgt-gotodot{top:5px;right:5px}
.hgt-menudot{position:static;margin-left:auto;flex:none}
.hgt-pop{position:absolute;top:calc(100% + 6px);z-index:40;min-width:230px;padding:6px;border-radius:12px;border:1px solid var(--ui-stroke-secondary);background:var(--ui-bg-elevated,var(--ui-bg-card,Canvas));box-shadow:0 12px 36px rgb(0 0 0 / .28)}
.hgt-pop-left{left:0}
.hgt-pop-right{right:0}
.hgt-menuitem{display:flex;align-items:center;width:100%;text-align:left;padding:7px 9px;border-radius:7px}
.hgt-menuitem:hover{background:var(--ui-row-hover-background)}
.hgt-count{margin-left:auto;min-width:18px;padding:0 6px;border-radius:9px;background:var(--ui-accent);color:#fff;font-size:11px;text-align:center}
.hgt-sep{height:1px;margin:6px 4px;background:var(--ui-stroke-tertiary,var(--ui-stroke-secondary))}
.hgt-appspop{left:10px;right:10px;top:calc(100% - 4px);max-width:300px;max-height:70vh;overflow-y:auto}
.hgt-apps{font-weight:500;padding:5px 7px;flex:none}
.hgt-gotolabel{min-width:0;overflow:hidden;text-overflow:ellipsis}
.hgt-top > *{min-width:0}
.hgt-top .hgt-icon{flex:none}
.hgt-pad-cap{margin:6px 9px 3px}
.hgt-appsrow{display:flex;align-items:center}
.hgt-appsrow .hgt-menuitem{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.hgt-appsx{display:grid;place-items:center;flex:none;width:24px;height:24px;border-radius:6px;color:var(--ui-text-tertiary)}
.hgt-appsx:hover{background:var(--ui-row-hover-background);color:var(--ui-text-primary)}
.hgt-appicon{display:inline-grid;place-items:center;width:16px;margin-right:8px;flex:none;color:var(--ui-text-secondary)}
.hgt-appsempty{padding:4px 9px 6px;font-size:12px}
.hgt-menuitem[disabled]{opacity:.45;cursor:default}
.hgt-menuitem.is-current{background:var(--ui-row-active-background,var(--ui-selection-background))}
.hgt-appicon svg{width:16px;height:16px}
.hgt-menuitem[disabled]:hover{background:none}
.hgt-reportspop{left:10px;right:10px;top:calc(100% - 4px);max-width:340px;margin-left:auto}
.hgt-pophead{display:flex;align-items:center;padding:4px 6px 8px}
.hgt-note{display:block;width:100%;text-align:left;padding:7px 22px 7px 8px;border-radius:7px;position:relative}
.hgt-note:hover{background:var(--ui-row-hover-background)}
.hgt-note.is-unread::after{content:'';position:absolute;right:9px;top:13px;width:7px;height:7px;border-radius:50%;background:var(--ui-accent)}
.hgt-note-t{font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.hgt-note-s{font-size:11.5px;color:var(--ui-text-tertiary)}
.hgt-popfoot{display:block;width:100%;margin-top:4px;padding:8px;border-top:1px solid var(--ui-stroke-tertiary,var(--ui-stroke-secondary));color:var(--ui-accent);text-align:center}
.hgt-link{color:var(--ui-accent);font-size:12px;margin-left:auto}
.hgt-center{display:block;width:100%;text-align:center;padding:5px}
.hgt-searchrow{display:flex;align-items:center;gap:4px;padding:0 10px 8px}
.hgt-search{flex:1;min-width:0;display:flex;align-items:center;gap:7px;padding:5px 9px;border-radius:8px;border:1px solid var(--ui-stroke-tertiary,var(--ui-stroke-secondary));color:var(--ui-text-tertiary)}
.hgt-search:focus-within{border-color:var(--ui-accent)}
.hgt-search input{flex:1;min-width:0;width:100%;border:0;outline:0;background:none;color:var(--ui-text-primary);font:inherit}
.hgt-filterpop{left:10px;right:10px;top:calc(100% - 2px);max-height:min(72vh,560px);overflow-y:auto;overscroll-behavior:contain}
.hgt-fxopts{margin:0 0 4px 5px;padding:0 0 2px 8px;border-left:2px solid var(--ui-stroke-tertiary,var(--ui-stroke-secondary))}
.hgt-cap{font-size:10.5px;text-transform:uppercase;letter-spacing:.06em;color:var(--ui-text-tertiary);margin:8px 2px 5px}
.hgt-seg{display:flex;gap:2px;padding:2px;border-radius:8px;border:1px solid var(--ui-stroke-tertiary,var(--ui-stroke-secondary))}
.hgt-seg button{flex:1;padding:4px 3px;border-radius:6px;font-size:11.5px;color:var(--ui-text-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.hgt-seg button:hover{background:var(--ui-row-hover-background)}
.hgt-seg button.is-on{background:var(--ui-accent);color:#fff}
.hgt-row{display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;text-align:left;padding:7px 5px;border-radius:7px}
.hgt-row:hover{background:var(--ui-row-hover-background)}
.hgt-switch{flex:none;width:28px;height:16px;border-radius:8px;background:var(--ui-stroke-secondary);position:relative}
.hgt-switch::after{content:'';position:absolute;top:2px;left:2px;width:12px;height:12px;border-radius:50%;background:#fff;transition:left .15s}
.hgt-switch.is-on{background:var(--ui-accent)}
.hgt-switch.is-on::after{left:14px}
.hgt-scroll{flex:1;min-height:0;overflow-y:auto;padding:0 6px 40px}
.hgt-cols{flex:1;min-height:0;display:flex;border-top:1px solid var(--ui-stroke-tertiary,transparent)}
.hgt-col{display:flex;flex-direction:column;min-height:0;min-width:0}
.hgt-col-list{flex:0 0 44%;border-right:1px solid var(--ui-stroke-tertiary,var(--ui-stroke-secondary))}
.hgt-col-agent{flex:1}
.hgt-col-agent .hgt-scroll,.hgt-chatspane .hgt-scroll{padding-top:8px}
.hgt-chatspane .hgt-scroll{padding-top:10px}
.hgt-slide{flex:1;min-height:0;display:flex;flex-direction:column;animation:hgt-in .16s ease-out}
@keyframes hgt-in{from{transform:translateX(14px);opacity:.4}to{transform:none;opacity:1}}
@media (prefers-reduced-motion:reduce){.hgt-slide{animation:none}}
.hgt-section{margin-bottom:2px}
.hgt-sechead{display:flex;align-items:center;gap:6px;padding:9px 6px 3px;font-size:10.5px;text-transform:uppercase;letter-spacing:.06em;color:var(--ui-text-tertiary)}
.hgt-capt{flex:1}
.hgt-captoggle{flex:1;display:flex;align-items:center;gap:5px;text-transform:uppercase;letter-spacing:.06em}
.hgt-caret{display:inline-flex;transition:transform .12s}
.hgt-caret.is-closed{transform:rotate(-90deg)}
.hgt-agentwrap{position:relative;display:flex;align-items:center}
.hgt-agentwrap.drop-before{box-shadow:inset 0 2px 0 var(--ui-accent)}
.hgt-agentwrap.drop-after{box-shadow:inset 0 -2px 0 var(--ui-accent)}
.hgt-sechead.drop-before{box-shadow:inset 0 2px 0 var(--ui-accent)}
.hgt-sechead.drop-after{box-shadow:inset 0 -2px 0 var(--ui-accent)}
.hgt-agent{flex:1;min-width:0;display:flex;align-items:center;gap:9px;text-align:left;border-radius:8px;padding:6px 7px}
.hgt-d-compact .hgt-agent{padding:4px 7px;gap:8px}
.hgt-d-detailed .hgt-agent{padding:7px 7px}
.hgt-root .hgt-agent.hgt-pchat{padding:3px 7px;gap:8px}
.hgt-root .hgt-pchat .hgt-name{font-size:12.5px}
.hgt-pchat + .hgt-pinbtn{width:22px;height:22px}
.hgt-agent:hover{background:var(--ui-row-hover-background)}
.hgt-agent.is-selected{background:var(--ui-row-active-background,var(--ui-selection-background))}
.hgt-av{flex:none;border-radius:28%;object-fit:cover}
.hgt-av-text{display:grid;place-items:center;font-weight:700;letter-spacing:.02em}
.hgt-meta{flex:1;min-width:0;display:flex;flex-direction:column}
.hgt-name{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.hgt-d-compact .hgt-name{font-weight:500}
.hgt-d-comfortable .hgt-name{font-size:13.5px}
.hgt-normal{font-weight:500}
.hgt-sub{font-size:11.5px;color:var(--ui-text-tertiary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.hgt-right{display:flex;align-items:center;gap:6px;flex:none;color:var(--ui-text-tertiary);font-size:11px}
.hgt-new{width:7px;height:7px;border-radius:50%;background:var(--ui-accent)}
.hgt-needs{min-width:14px;height:14px;padding:0 3px;border-radius:7px;background:var(--ui-status-warning,var(--ui-yellow,#e2a400));color:#111;font-size:10px;font-weight:800;line-height:14px;text-align:center}
.hgt-spin{width:11px;height:11px;border-radius:50%;border:2px solid var(--ui-accent);border-top-color:transparent;animation:hgt-spin 1s linear infinite}
@keyframes hgt-spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.hgt-spin{animation:none;border-top-color:var(--ui-accent)}}
.hgt-grip{display:grid;place-items:center;color:var(--ui-text-tertiary);cursor:grab}
.hgt-arrows{display:flex;gap:2px;flex:none;margin-left:2px}
.hgt-arrows button{display:grid;place-items:center;width:22px;height:22px;border-radius:5px;color:var(--ui-text-secondary)}
.hgt-arrows button:hover:not([disabled]){background:var(--ui-accent);color:#fff}
.hgt-arrows button[disabled]{opacity:.25;cursor:default}
.hgt-editbar{display:flex;align-items:center;gap:8px;margin:0 4px 6px;padding:7px 9px;border-radius:8px;background:color-mix(in srgb,var(--ui-accent) 14%,transparent);font-size:11.5px}
.hgt-editbar button{margin-left:auto;flex:none;padding:3px 10px;border-radius:6px;background:var(--ui-accent);color:#fff;font-weight:600}
.hgt-drophint{margin:4px 6px 8px;padding:10px;border:1px dashed var(--ui-stroke-secondary);border-radius:8px;color:var(--ui-text-tertiary);font-size:12px;text-align:center}
.hgt-note-line{margin:2px 8px 4px;font-size:11.5px;color:var(--ui-accent)}
.hgt-pinbtn{display:grid;place-items:center;flex:none;width:24px;height:24px;margin-right:2px;border-radius:6px;color:var(--ui-text-tertiary);opacity:0}
.hgt-agentwrap:hover .hgt-pinbtn,.hgt-chatwrap:hover .hgt-pinbtn,.hgt-pinbtn:focus-visible,.hgt-pinbtn.is-on{opacity:1}
.hgt-pinbtn.is-on{color:var(--ui-accent)}
.hgt-pinbtn:hover{background:var(--ui-row-hover-background);color:var(--ui-text-primary)}
.hgt-back{display:flex;align-items:center;gap:4px;margin:0 4px 6px;padding:3px 4px;color:var(--ui-accent);font-weight:500}
.hgt-card{margin:2px 4px 8px;padding:12px;border-radius:12px;border:1px solid var(--ui-stroke-tertiary,var(--ui-stroke-secondary));cursor:pointer;overflow:hidden}
.hgt-card:hover{border-color:var(--ui-accent)}
.hgt-card.is-on{border-color:var(--ui-accent);background:color-mix(in srgb,var(--ui-accent) 8%,transparent)}
.hgt-cardrow{display:flex;align-items:center;gap:11px}
.hgt-cardname{font-size:15px;font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.hgt-carddesc{margin-top:8px;font-size:12px;color:var(--ui-text-secondary);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.hgt-cta{display:flex;justify-content:space-between;align-items:center;margin-top:10px;padding:7px 10px;border-radius:8px;background:var(--ui-accent);color:#fff;font-weight:600}
.hgt-card.is-on .hgt-cta{background:color-mix(in srgb,var(--ui-accent) 22%,transparent);color:var(--ui-text-primary)}
.hgt-actions{display:flex;gap:6px;margin:0 4px 6px}
.hgt-btn{flex:1;display:flex;align-items:center;justify-content:center;gap:6px;padding:6px 8px;border-radius:8px;border:1px solid var(--ui-stroke-secondary)}
.hgt-btn:hover{background:var(--ui-row-hover-background)}
.hgt-chatwrap{position:relative;display:flex;align-items:center}
.hgt-chat{flex:1;min-width:0;display:flex;align-items:center;gap:7px;text-align:left;padding:6px 7px;border-radius:8px}
.hgt-chat:hover{background:var(--ui-row-hover-background)}
.hgt-chat.is-selected{background:var(--ui-row-active-background,var(--ui-selection-background))}
.hgt-chat.is-compact{padding-block:3px}
.hgt-root .hgt-chat.is-unread .hgt-name,.hgt-root .hgt-pchat.is-unread .hgt-name{font-weight:700}
.hgt-chattitle{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.hgt-chatage{flex:none;font-size:11px;color:var(--ui-text-tertiary)}
.hgt-chatdot{display:grid;place-items:center;width:10px;flex:none}
.hgt-muted{color:var(--ui-text-tertiary)}
.hgt-pad{padding:10px 12px}
.hgt-orb{display:inline-grid;place-items:center;border-radius:50%;overflow:hidden}
${PORTAL_CSS}
${RAIL_CSS}`

export default {
  id: PLUGIN_ID,
  name: 'Agent Deck',
  description: 'Agent Deck, by Atlas Omnia: an agent-first sidebar with your agents, each agent’s main chat and chats, and Go-To and Apps menus.',
  version: '0.4.0',
  defaultEnabled: true,
  register(ctx) {
    try {
      document.documentElement.dataset.hgtEnv = IS_NATIVE ? 'native' : 'web'
    } catch {}
    const model = createModel(ctx)
    ctx.onDispose?.(() => model.dispose())
    // The redesign's left-menu foot: its bell beside Search chats, Update and Settings in Go-To.
    model.foot = createFoot()
    ctx.onDispose?.(() => model.foot.dispose())
    // The animated companion: off by default, see createCompanion.
    const companion = createCompanion(ctx, model)
    ctx.onDispose?.(() => companion.dispose())
    ctx.register({
      id: 'agents',
      area: 'panes',
      title: 'Agents',
      data: { placement: 'left', width: '320px', collapsible: true, tabTitle: () => 'Agents', tabTitleText: () => 'Agents', dock: { pane: 'sessions', pos: 'center', enforce: true } },
      render: () => jsx(Root, { m: model })
    })
    // Third column: the selected agent's bot card and chats, docked right of the agent list.
    let chatsDispose = null
    const syncChatsPane = () => {
      const st = model.getSnapshot()
      // Own column only when there is room for it, and not beside the app's own Chats list.
      const want = st.prefs.twoColumn && st.chatsFit && !st.coreListOnScreen && !st.railMounted
      if (want && !chatsDispose) {
        chatsDispose = ctx.register({
          id: 'chats',
          area: 'panes',
          title: 'Chats',
          data: { placement: 'left', width: '300px', collapsible: true, tabTitle: () => 'Chats', tabTitleText: () => 'Chats', dock: { pane: PANE_ID, pos: 'right' } },
          render: () => jsx(ChatsPane, { m: model })
        })
      } else if (!want && chatsDispose) {
        chatsDispose()
        chatsDispose = null
        model.setChatsPane(0)
      }
    }
    syncChatsPane()
    const offChats = model.subscribe(syncChatsPane)
    // The agent list for the redesign's left menu (see RailAgents).
    try {
      ctx.register({ id: 'rail-agents', area: 'titleBar.left', render: () => jsx(RailAgents, { m: model }) })
    } catch {}
    // Plugin pages leave the redesign's rail for Apps. A page-level style (not inside the pane), so
    // the rail stays tidy while the app's own Chats list is showing too; removed with the plugin.
    const styles = {}
    const pageStyle = (name, want, css) => {
      try {
        if (want && !styles[name]) {
          styles[name] = document.createElement('style')
          styles[name].dataset.hgt = name
          styles[name].textContent = css
          document.head.appendChild(styles[name])
        } else if (!want && styles[name]) {
          styles[name].remove()
          delete styles[name]
        }
      } catch {}
    }
    const syncRail = () => {
      const prefs = model.getSnapshot().prefs
      pageStyle('rail-apps', prefs.appsFromRail, RAIL_TUCK_CSS)
      // The left menu's own pages go to Go-To (see RAIL_NAV_CSS).
      pageStyle('rail-nav', prefs.navInGoTo, RAIL_NAV_CSS)
    }
    syncRail()
    const offRail = model.subscribe(syncRail)
    ctx.onDispose?.(() => {
      offChats()
      offRail()
      chatsDispose?.()
      for (const node of Object.values(styles)) node.remove()
    })
    // A permanent way back to the agents from anywhere (Go-To > All chats included): an "Agent Deck"
    // button on the redesign's rail (a nav row in classic's Chats list). Its page only brings the
    // agent list back and returns to where you were.
    try {
      ctx.register({ id: 'deck', area: SDK.ROUTES_AREA ?? 'routes', title: 'Agent Deck', data: { path: DECK_PATH }, render: () => jsx(DeckRoute, { m: model }) })
      ctx.register({ id: 'nav', area: SDK.SIDEBAR_NAV_AREA ?? 'sidebar.nav', data: { path: DECK_PATH, label: 'Agent Deck', codicon: 'organization' } })
    } catch {}
    const palette = SDK.PALETTE_AREA
    if (palette) {
      ctx.register({ id: 'show-agents', area: palette, data: { id: 'hermes-goto.show-agents', label: 'Agent Deck: Show agent sidebar', keywords: ['agents', 'sidebar', 'go-to'], run: () => model.showAgents() } })
      ctx.register({ id: 'show-chats', area: palette, data: { id: 'hermes-goto.show-chats', label: 'Agent Deck: Show the app’s Chats list', keywords: ['chats', 'sessions', 'classic'], run: () => model.go('chats') } })
    }
    model.start()
  }
}
