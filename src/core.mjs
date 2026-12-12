// Agent Deck — pure model. No host, no React, no I/O: everything here is unit-tested in Node.
// The desktop build (scripts/build.mjs) inlines this file into desktop/plugin.js.

export const PREFS_KEY = 'prefs.v1'
export const SECTION_IDS = Object.freeze(['pinnedChats', 'pinnedAgents', 'allAgents'])
export const DENSITIES = Object.freeze(['compact', 'comfortable', 'detailed'])
export const SHOWS = Object.freeze(['all', 'new', 'working', 'needs'])
export const SORTS = Object.freeze(['manual', 'recent', 'name'])
export const TUCKED_NAV_IDS = Object.freeze(['connections', 'artifacts', 'cron'])
const MAX_PINNED_CHATS = 50
const MAX_PIN_EDITS = 200

const str = v => (typeof v === 'string' ? v.trim() : '')
const isRecord = v => Boolean(v) && typeof v === 'object' && !Array.isArray(v)
const uniqStrings = list => [...new Set((Array.isArray(list) ? list : []).map(str).filter(Boolean))]
const pick = (value, allowed, fallback) => (allowed.includes(value) ? value : fallback)

export const agentKey = (connectionId, profile) => JSON.stringify([str(connectionId), str(profile)])
export function parseAgentKey(key) {
  try {
    const v = JSON.parse(key)
    return Array.isArray(v) && v.length === 2 && str(v[0]) && str(v[1]) ? { connectionId: v[0], profile: v[1] } : null
  } catch {
    return null
  }
}

export function defaultPrefs(now = 0) {
  return {
    version: 1,
    installedAt: now,
    sectionOrder: [...SECTION_IDS],
    pinnedAgents: [],
    agentOrder: [],
    pinnedChats: [],
    density: 'comfortable',
    densityChosen: false,
    twoColumn: true,
    show: 'all',
    sort: 'manual',
    pinnedChatsOpen: true,
    // Every pinned chat is also listed above the agents (classic); switch off in the filter menu.
    pinnedChatsInList: true,
    // Redesign: every pinned chat is listed above All agents in the left menu.
    pinnedChatsInRail: true,
    // Pins and unpins made here that Hermes has not confirmed yet (see applyPinEdits).
    pinEdits: {},
    pinEditsAt: 0,
    // Redesign: plugin pages leave the rail and are listed in Apps.
    appsFromRail: true,
    // Redesign: the agent list sits in the app's left menu, so the window has three columns at most.
    agentsInRail: true,
    // Redesign: the left menu's own pages (Chats, Agents, Hermes Market, Inbox) move into Go-To while
    // the agent list is in that menu, so the menu holds just search and the agents.
    navInGoTo: true,
    apps: [],
    tuckNav: true,
    tuckTabs: true,
    seen: {},
    // Pinned chats: when each was last looked at (session id -> seconds), for bold unread pins.
    seenChats: {}
  }
}

/** Accept anything from storage; return a complete, well-formed prefs object. */
export function normalizePrefs(raw, now = 0) {
  const base = defaultPrefs(now)
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw)
    } catch {
      raw = null
    }
  }
  if (!isRecord(raw) || raw.version !== 1) return base
  const order = uniqStrings(raw.sectionOrder).filter(id => SECTION_IDS.includes(id))
  for (const id of SECTION_IDS) if (!order.includes(id)) order.push(id)
  const pinnedAgents = uniqStrings(raw.pinnedAgents).filter(k => parseAgentKey(k))
  const agentOrder = uniqStrings(raw.agentOrder).filter(k => parseAgentKey(k) && !pinnedAgents.includes(k))
  const seenChats = new Set()
  const pinnedChats = []
  for (const c of Array.isArray(raw.pinnedChats) ? raw.pinnedChats : []) {
    const sessionId = str(c?.sessionId)
    const owner = str(c?.agentKey)
    if (!sessionId || !parseAgentKey(owner) || seenChats.has(sessionId)) continue
    seenChats.add(sessionId)
    pinnedChats.push({ sessionId, agentKey: owner, title: str(c?.title).slice(0, 200) })
    if (pinnedChats.length >= MAX_PINNED_CHATS) break
  }
  const seen = {}
  if (isRecord(raw.seen)) for (const [k, v] of Object.entries(raw.seen)) if (parseAgentKey(k) && Number.isFinite(v)) seen[k] = v
  const chatsSeenAt = normalizeSeenChats(raw.seenChats)
  return {
    version: 1,
    installedAt: Number.isFinite(raw.installedAt) ? raw.installedAt : now,
    sectionOrder: order,
    pinnedAgents,
    agentOrder,
    pinnedChats,
    // A density the user never picked follows the default (now Comfortable), so older saved
    // preferences move to the new default instead of keeping the old Compact one.
    density: raw.densityChosen === true ? pick(raw.density, DENSITIES, base.density) : base.density,
    densityChosen: raw.densityChosen === true,
    twoColumn: raw.twoColumn !== false,
    show: pick(raw.show, SHOWS, base.show),
    sort: pick(raw.sort, SORTS, base.sort),
    pinnedChatsOpen: raw.pinnedChatsOpen !== false,
    pinnedChatsInList: raw.pinnedChatsInList !== false,
    pinnedChatsInRail: raw.pinnedChatsInRail !== false,
    pinEdits: normalizePinEdits(raw.pinEdits),
    pinEditsAt: finite(raw.pinEditsAt) ?? 0,
    appsFromRail: raw.appsFromRail !== false,
    agentsInRail: raw.agentsInRail !== false,
    navInGoTo: raw.navInGoTo !== false,
    apps: normalizeApps(raw.apps),
    tuckNav: raw.tuckNav !== false,
    tuckTabs: raw.tuckTabs !== false,
    seen,
    seenChats: chatsSeenAt
  }
}

// ── layout ───────────────────────────────────────────────────────────────────

/** Whether the selected agent's chats get their own column: only while the conversation keeps at
 *  least `minConversation` px beside the app's rail (`left`), the agent list and that column.
 *  Measured from the window, not from the columns, so adding or removing the column never flips it.
 *  Missing measurements (the list is hidden) keep the current answer. */
export function chatsColumnFits({ viewport, left, agentsWidth, chatsWidth = 300, minConversation = 560 }, current = true) {
  if (![viewport, left, agentsWidth].every(Number.isFinite) || viewport <= 0 || agentsWidth <= 0) return current
  return viewport - Math.max(0, left) - agentsWidth - chatsWidth >= minConversation
}

// ── roster ───────────────────────────────────────────────────────────────────

const titleCase = name => name.replace(/[-_]+/g, ' ').trim().replace(/\b\w/g, c => c.toUpperCase())
const finite = v => (Number.isFinite(v) ? v : null)

/** profiles.list reply + profileRoutes() → agent rows for one connection. Only profiles with a usable
 *  route (profile === targetProfile, local/remote) are listed, so every row can be opened. */
export function buildAgents(reply, routes, connectionId) {
  const profiles = Array.isArray(reply?.profiles) ? reply.profiles : []
  const usable = new Map()
  for (const r of Array.isArray(routes) ? routes : []) {
    if (!r || r.connectionId !== connectionId || !str(r.profile) || r.profile !== r.targetProfile) continue
    if (r.mode && !['local', 'remote'].includes(r.mode)) continue
    usable.set(r.profile, r)
  }
  const out = []
  const seen = new Set()
  for (const p of profiles) {
    const profile = str(p?.name)
    if (!profile || seen.has(profile) || !usable.has(profile)) continue
    seen.add(profile)
    const display = str(p.display_name)
    const name = display || (profile.toLowerCase() === 'default' ? 'Hermes' : profile)
    const canonical = isRecord(p.canonical_session) ? p.canonical_session : null
    const last = isRecord(p.last_session) ? p.last_session : null
    out.push({
      key: agentKey(connectionId, profile),
      connectionId,
      profile,
      name,
      sortName: (display || titleCase(profile)).toLowerCase(),
      description: str(p.description).slice(0, 300),
      model: str(p.model),
      hasAvatar: p.has_avatar === true,
      isDefault: p.is_default === true || profile === 'default',
      lastActive: Math.max(finite(last?.last_active) ?? 0, finite(canonical?.last_active) ?? 0) || null,
      lastPreview: str(last?.title) || str(last?.preview).slice(0, 140),
      canonicalId: str(canonical?.resolved_id) || str(canonical?.id) || null,
      route: usable.get(profile)
    })
  }
  return out
}

/** Split agents into pinned + the rest, in the user's manual order. Unknown agents append by recency. */
export function arrangeAgents(agents, prefs) {
  const byKey = new Map(agents.map(a => [a.key, a]))
  const pinned = prefs.pinnedAgents.map(k => byKey.get(k)).filter(Boolean)
  const placed = new Set(pinned.map(a => a.key))
  const rest = prefs.agentOrder.map(k => byKey.get(k)).filter(a => a && !placed.has(a.key))
  for (const a of rest) placed.add(a.key)
  const fresh = agents
    .filter(a => !placed.has(a.key))
    .sort((x, y) => (y.lastActive ?? 0) - (x.lastActive ?? 0) || x.sortName.localeCompare(y.sortName))
  return { pinned, rest: [...rest, ...fresh] }
}

export const isNew = (agent, prefs) => (agent.lastActive ?? 0) > (prefs.seen[agent.key] ?? prefs.installedAt ?? 0)

/** Filter + sort one section's agents for display. `status` maps agent key → 'working' | 'needs' | null. */
export function viewAgents(list, { query = '', show = 'all', sort = 'manual', status = {}, prefs }) {
  const q = str(query).toLowerCase()
  let out = list.filter(a => {
    if (q && !a.name.toLowerCase().includes(q) && !a.profile.toLowerCase().includes(q)) return false
    if (show === 'new') return isNew(a, prefs)
    if (show === 'working') return status[a.key] === 'working'
    if (show === 'needs') return status[a.key] === 'needs'
    return true
  })
  if (sort === 'name') out = [...out].sort((x, y) => x.sortName.localeCompare(y.sortName))
  else if (sort === 'recent') out = [...out].sort((x, y) => (y.lastActive ?? 0) - (x.lastActive ?? 0))
  return out
}

// ── edits (all return a NEW prefs object) ───────────────────────────────────

/** Persist the full current order so later moves are stable even for agents never moved before. */
function materialize(prefs, agents) {
  const { pinned, rest } = arrangeAgents(agents, prefs)
  return { ...prefs, pinnedAgents: pinned.map(a => a.key), agentOrder: rest.map(a => a.key) }
}

/** Move an agent into `section` ('pinnedAgents' | 'allAgents') before `beforeKey` (null = end). */
export function placeAgent(prefs, agents, key, section, beforeKey = null) {
  const p = materialize(prefs, agents)
  let pinned = p.pinnedAgents.filter(k => k !== key)
  let rest = p.agentOrder.filter(k => k !== key)
  const into = section === 'pinnedAgents' ? pinned : rest
  const at = beforeKey ? into.indexOf(beforeKey) : -1
  if (at < 0) into.push(key)
  else into.splice(at, 0, key)
  return { ...p, pinnedAgents: pinned, agentOrder: rest }
}

const swap = (list, id, delta) => {
  const i = list.indexOf(id)
  const j = i + delta
  if (i < 0 || j < 0 || j >= list.length) return list
  const next = [...list]
  ;[next[i], next[j]] = [next[j], next[i]]
  return next
}

/** One step up (-1) or down (+1) within the agent's own section. */
export function stepAgent(prefs, agents, key, delta) {
  const p = materialize(prefs, agents)
  if (p.pinnedAgents.includes(key)) return { ...p, pinnedAgents: swap(p.pinnedAgents, key, delta) }
  return { ...p, agentOrder: swap(p.agentOrder, key, delta) }
}

export const togglePinAgent = (prefs, agents, key) =>
  placeAgent(prefs, agents, key, prefs.pinnedAgents.includes(key) ? 'allAgents' : 'pinnedAgents')

export const stepSection = (prefs, id, delta) => ({ ...prefs, sectionOrder: swap(prefs.sectionOrder, id, delta) })

export function placeSection(prefs, id, beforeId = null) {
  const order = prefs.sectionOrder.filter(s => s !== id)
  const at = beforeId ? order.indexOf(beforeId) : -1
  if (at < 0) order.push(id)
  else order.splice(at, 0, id)
  return { ...prefs, sectionOrder: order }
}

export function togglePinChat(prefs, chat) {
  const sessionId = str(chat?.sessionId)
  if (!sessionId) return prefs
  if (prefs.pinnedChats.some(c => c.sessionId === sessionId))
    return { ...prefs, pinnedChats: prefs.pinnedChats.filter(c => c.sessionId !== sessionId) }
  if (!parseAgentKey(chat.agentKey) || prefs.pinnedChats.length >= MAX_PINNED_CHATS) return prefs
  return {
    ...prefs,
    pinnedChats: [...prefs.pinnedChats, { sessionId, agentKey: chat.agentKey, title: str(chat.title).slice(0, 200) }]
  }
}

// ── pin edits ────────────────────────────────────────────────────────────────
// Hermes's pin flag lives in each agent's own history. The app can only write it for chats of the
// window's own agent, so a pin or unpin made here on another agent's chat would be undone by the next
// read. Agent Deck therefore remembers each pin/unpin until Hermes reports the same value.

export function normalizePinEdits(raw) {
  const out = {}
  if (!isRecord(raw)) return out
  const rows = Object.entries(raw)
    .filter(([id, e]) => str(id) && isRecord(e) && typeof e.pinned === 'boolean')
    .sort((a, b) => (finite(b[1].at) ?? 0) - (finite(a[1].at) ?? 0))
    .slice(0, MAX_PIN_EDITS)
  for (const [id, e] of rows) {
    const agentKey = parseAgentKey(e.agentKey) ? e.agentKey : ''
    if (e.pinned && !agentKey) continue
    out[str(id)] = { pinned: e.pinned, agentKey, title: str(e.title).slice(0, 200), at: finite(e.at) ?? 0 }
  }
  return out
}

/** Record that the user pinned (true) or unpinned (false) a chat here. */
export function setPinEdit(prefs, chat, pinned, now = 0) {
  const sessionId = str(chat?.sessionId)
  if (!sessionId) return prefs
  const edits = { ...prefs.pinEdits, [sessionId]: { pinned: Boolean(pinned), agentKey: str(chat.agentKey), title: str(chat.title).slice(0, 200), at: now } }
  return { ...prefs, pinEdits: normalizePinEdits(edits), pinEditsAt: now }
}

/** Before saving: if storage holds a newer edit list (written by another copy of the plugin), keep
 *  that list instead of this copy's older one. */
export function adoptNewerPinEdits(prefs, stored) {
  if (!stored || !((stored.pinEditsAt ?? 0) > (prefs.pinEditsAt ?? 0))) return prefs
  return { ...prefs, pinEdits: stored.pinEdits, pinEditsAt: stored.pinEditsAt }
}

/** Combine two sets of edits (say, this window's and what another instance just saved): per chat
 *  the newer edit wins, so one instance's stale copy can't wipe a pin or unpin made in the other. */
export function mergePinEdits(a, b) {
  const out = { ...(isRecord(a) ? a : {}) }
  for (const [id, e] of Object.entries(isRecord(b) ? b : {})) if (!out[id] || (finite(e.at) ?? 0) >= (finite(out[id].at) ?? 0)) out[id] = e
  return normalizePinEdits(out)
}

/** Hermes's pins with the user's unconfirmed pins and unpins applied on top. */
export function applyPinEdits(hostPins, edits) {
  if (!Array.isArray(hostPins)) return hostPins
  const e = isRecord(edits) ? edits : {}
  const out = hostPins.filter(p => e[p.sessionId]?.pinned !== false)
  for (const [sessionId, edit] of Object.entries(e)) {
    if (edit.pinned && !out.some(p => p.sessionId === sessionId)) out.push({ sessionId, agentKey: edit.agentKey, title: edit.title, at: edit.at })
  }
  return out
}

/** Drop edits Hermes has agreed with for a while. Only agents whose history was actually read count.
 *  Hermes can briefly agree and then put an old pin back (the app re-saves an older pin list when it
 *  starts), so an edit is kept for `keepFor` seconds even when Hermes agrees. */
export const PIN_EDIT_KEEP = 14 * 86400
export function settlePinEdits(edits, hostPins, readAgentKeys, now = Infinity, keepFor = PIN_EDIT_KEEP) {
  const e = isRecord(edits) ? edits : {}
  const read = new Set(readAgentKeys || [])
  const pinnedIds = new Set((hostPins || []).map(p => p.sessionId))
  const owner = new Map((hostPins || []).map(p => [p.sessionId, p.agentKey]))
  let changed = false
  const out = {}
  for (const [id, edit] of Object.entries(e)) {
    const agent = edit.agentKey || owner.get(id)
    const agrees = agent && read.has(agent) && pinnedIds.has(id) === edit.pinned && now - (edit.at ?? 0) >= keepFor
    if (agrees) changed = true
    else out[id] = edit
  }
  return changed ? out : e
}

export function stepPinnedChat(prefs, sessionId, delta) {
  const ids = prefs.pinnedChats.map(c => c.sessionId)
  const next = swap(ids, sessionId, delta)
  const byId = new Map(prefs.pinnedChats.map(c => [c.sessionId, c]))
  return { ...prefs, pinnedChats: next.map(id => byId.get(id)) }
}

export function placePinnedChat(prefs, sessionId, beforeId = null) {
  const moving = prefs.pinnedChats.find(c => c.sessionId === sessionId)
  if (!moving) return prefs
  const list = prefs.pinnedChats.filter(c => c.sessionId !== sessionId)
  const at = beforeId ? list.findIndex(c => c.sessionId === beforeId) : -1
  if (at < 0) list.push(moving)
  else list.splice(at, 0, moving)
  return { ...prefs, pinnedChats: list }
}

/** Refresh stored pin titles from a fresh session list (titles change after the first reply). */
export function refreshPinnedTitles(prefs, agentKeyValue, sessions) {
  const titles = new Map((sessions || []).map(s => [str(s.id), sessionTitle(s)]))
  let changed = false
  const pinnedChats = prefs.pinnedChats.map(c => {
    if (c.agentKey !== agentKeyValue || !titles.has(c.sessionId)) return c
    const title = titles.get(c.sessionId)
    if (title === c.title) return c
    changed = true
    return { ...c, title }
  })
  return changed ? { ...prefs, pinnedChats } : prefs
}

const MAX_SEEN_CHATS = 300

/** Session id -> seconds, newest kept when there are too many. */
function normalizeSeenChats(raw) {
  if (!isRecord(raw)) return {}
  const entries = Object.entries(raw).filter(([k, v]) => typeof k === 'string' && k && k.length <= 200 && Number.isFinite(v))
  entries.sort((x, y) => y[1] - x[1])
  return Object.fromEntries(entries.slice(0, MAX_SEEN_CHATS))
}

/** Record that these chats were looked at now. */
export const markChatsSeen = (prefs, ids, now) => {
  const list = (Array.isArray(ids) ? ids : []).filter(id => typeof id === 'string' && id)
  if (!list.length) return prefs
  return { ...prefs, seenChats: normalizeSeenChats({ ...prefs.seenChats, ...Object.fromEntries(list.map(id => [id, now])) }) }
}

/** A pinned chat has news when it was active after you last looked at it. A pin never looked at
 *  here counts from when its agent was last marked read (or Agent Deck was installed), so
 *  installing doesn't make every pin bold. */
export function isChatUnread(pin, prefs) {
  const at = finite(pin?.at)
  if (!at) return false
  const seen = prefs?.seenChats?.[pin.sessionId] ?? prefs?.seen?.[pin.agentKey] ?? prefs?.installedAt ?? 0
  return at > seen
}

export const markSeen = (prefs, keys, now) => {
  const seen = { ...prefs.seen }
  for (const k of keys) if (parseAgentKey(k)) seen[k] = now
  return { ...prefs, seen }
}

// ── sessions ─────────────────────────────────────────────────────────────────

export const sessionTitle = s => str(s?.title) || str(s?.preview).slice(0, 80) || 'Untitled chat'

/** session.list rows → displayable rows: drops the canonical Bot Chat (shown as the bot card) and
 *  rows without an id, de-duplicates compression lineages, keeps the server's recency order. */
/** Sources that are machine runs rather than conversations a person opened. */
export const BACKGROUND_SOURCES = new Set(['subagent', 'kanban', 'cron', 'oneshot'])

export function chatRows(sessions, canonicalId = null) {
  const out = []
  const seen = new Set()
  for (const s of Array.isArray(sessions) ? sessions : []) {
    const id = str(s?.resolved_id) || str(s?.id)
    const root = str(s?._lineage_root_id) || id
    if (!id || seen.has(root) || seen.has(id)) continue
    if (canonicalId && (id === canonicalId || str(s?.id) === canonicalId)) continue
    if (str(s?.title) === 'Bot Chat') continue
    if (s?.hidden || s?.archived || str(s?.parent_session_id)) continue
    if (BACKGROUND_SOURCES.has(str(s?.source))) continue
    if (s?.message_count === 0 && !str(s?.title) && !str(s?.preview)) continue
    seen.add(root)
    seen.add(id)
    out.push({ id, title: sessionTitle(s), messages: Number.isFinite(s.message_count) ? s.message_count : null, startedAt: finite(s.last_active) ?? finite(s.started_at) })
  }
  return out.sort((x, y) => (y.startedAt ?? -Infinity) - (x.startedAt ?? -Infinity))
}

const DAY = 86400

/** Group rows by start day relative to `now` (seconds). The list itself stays in server order. */
export function groupChats(rows, now, tzOffsetMinutes = 0) {
  const local = t => t - tzOffsetMinutes * 60
  const dayOf = t => Math.floor(local(t) / DAY)
  const today = dayOf(now)
  const label = t => {
    if (!Number.isFinite(t)) return 'Earlier'
    const d = today - dayOf(t)
    if (d <= 0) return 'Today'
    if (d === 1) return 'Yesterday'
    if (d < 7) return 'This week'
    return 'Earlier'
  }
  const groups = []
  for (const row of rows) {
    const l = label(row.startedAt)
    const last = groups[groups.length - 1]
    if (last && last.label === l) last.rows.push(row)
    else groups.push({ label: l, rows: [row] })
  }
  return groups
}

/** session.active_list → the agent's live state: 'needs' beats 'working'. */
export function liveState(activeSessions) {
  let working = false
  for (const s of Array.isArray(activeSessions) ? activeSessions : []) {
    if (s?.status === 'waiting') return 'needs'
    if (['working', 'streaming', 'starting', 'resuming'].includes(s?.status)) working = true
  }
  return working ? 'working' : null
}

export function sessionStates(activeSessions) {
  const out = {}
  for (const s of Array.isArray(activeSessions) ? activeSessions : []) {
    const id = str(s?.id)
    if (!id) continue
    if (s.status === 'waiting') out[id] = 'needs'
    else if (['working', 'streaming', 'starting', 'resuming'].includes(s.status)) out[id] = 'working'
  }
  return out
}

// ── formatting ───────────────────────────────────────────────────────────────

export function initials(name) {
  const parts = String(name || '?').split(/[\s_-]+/).filter(Boolean)
  return (parts.length > 1 ? parts.slice(0, 2).map(p => Array.from(p)[0]) : Array.from(parts[0] || '?').slice(0, 2))
    .join('')
    .toUpperCase()
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

/** Short age label: 'now', '5m', '3h', 'Yest', weekday, then 'Nov 30'. Times in seconds. */
export function shortAge(t, now, tzOffsetMinutes = 0) {
  if (!Number.isFinite(t) || t <= 0) return ''
  const diff = now - t
  if (diff < 60) return 'now'
  if (diff < 3600) return `${Math.floor(diff / 60)}m`
  const local = s => new Date((s - tzOffsetMinutes * 60) * 1000)
  const a = local(t)
  const b = local(now)
  const days = Math.floor((Date.UTC(b.getUTCFullYear(), b.getUTCMonth(), b.getUTCDate()) - Date.UTC(a.getUTCFullYear(), a.getUTCMonth(), a.getUTCDate())) / 86400000)
  if (days <= 0) return `${Math.floor(diff / 3600)}h`
  if (days === 1) return 'Yest'
  if (days < 7) return WEEKDAYS[a.getUTCDay()]
  return `${MONTHS[a.getUTCMonth()]} ${a.getUTCDate()}`
}

/** A data-URL avatar we are willing to render (same guard as the Launch tab). */
export const safeAvatar = reply =>
  reply?.found === true &&
  typeof reply.data === 'string' &&
  reply.data.length < 300 * 1024 &&
  /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+=*$/.test(reply.data)
    ? reply.data
    : null

/** Inbox items across agents → newest-first unread list + total. */
export function mergeInbox(perAgent) {
  const items = []
  for (const { agent, reply } of perAgent) {
    for (const it of Array.isArray(reply?.items) ? reply.items : []) {
      if (!it || !str(it.session_id)) continue
      items.push({ agentKey: agent.key, agentName: agent.name, sessionId: it.session_id, title: str(it.job_name) || 'Scheduled report', preview: str(it.preview).slice(0, 160), at: finite(it.delivered_at) ?? 0, unread: it.unread === true, running: it.running === true })
    }
  }
  items.sort((a, b) => b.at - a.at)
  return { items, unread: items.filter(i => i.unread).length }
}

/** Saved-session rows → the ones Hermes itself has pinned (not archived or hidden). */
export function pinnedRows(sessions) {
  const out = []
  const seen = new Set()
  for (const s of Array.isArray(sessions) ? sessions : []) {
    const id = str(s?.id)
    if (!id || seen.has(id) || !s?.pinned || s?.archived || s?.hidden) continue
    seen.add(id)
    out.push({ sessionId: id, title: sessionTitle(s), at: finite(s.last_active) ?? finite(s.started_at) ?? 0 })
  }
  return out
}

/** The pinned-chats list: Hermes's pins (when loaded) in the user's saved order, new pins after by
 *  recency. Before Hermes's pins load, the plugin's own saved list stands in. */
export function mergePins(hostPins, saved) {
  const order = Array.isArray(saved) ? saved : []
  if (!Array.isArray(hostPins)) return order
  const byId = new Map(hostPins.map(p => [p.sessionId, p]))
  const out = []
  for (const c of order) {
    const p = byId.get(c.sessionId)
    if (!p) continue
    out.push({ sessionId: p.sessionId, agentKey: p.agentKey, title: p.title || c.title, at: p.at ?? null })
    byId.delete(c.sessionId)
  }
  const rest = [...byId.values()].sort((x, y) => (y.at ?? 0) - (x.at ?? 0))
  for (const p of rest) out.push({ sessionId: p.sessionId, agentKey: p.agentKey, title: p.title, at: p.at ?? null })
  return out
}

const MAX_APPS = 24

/** Saved Apps-menu pages: { path, label }, path a hash route like '/calendar'. */
export function normalizeApps(list) {
  const out = []
  const seen = new Set()
  for (const a of Array.isArray(list) ? list : []) {
    const path = str(a?.path)
    const label = str(a?.label).slice(0, 60)
    if (!isPagePath(path) || !label || seen.has(path)) continue
    seen.add(path)
    out.push({ path, label })
    if (out.length >= MAX_APPS) break
  }
  return out
}

/** A page route that can be saved to Apps: not the chat root and not a chat (session) route. */
export function isPagePath(path) {
  const p = str(path)
  if (!p.startsWith('/') || p === '/' || p.length > 200) return false
  const first = p.slice(1).split(/[/?#]/)[0]
  if (!first) return false
  if (/^(local-|\d{8}_\d{6})/.test(first)) return false
  if (['new', 'session', 'sessions', 'chat'].includes(first)) return false
  return true
}

/** Turn a window title such as "(2) ● Calendar · Hermes" into "Calendar". */
export function pageLabel(title) {
  let t = str(title).replace(/^\(\d+\)\s*/, '').replace(/^[●•]\s*/, '')
  t = t.replace(/\s*[·—-]\s*Hermes(?: Agent)?\s*$/i, '').trim()
  return t.slice(0, 60)
}

export function addApp(prefs, app) {
  const apps = normalizeApps([...prefs.apps.filter(a => a.path !== app?.path), app])
  return apps.length === prefs.apps.length && prefs.apps.some(a => a.path === app?.path) ? prefs : { ...prefs, apps }
}

export function removeApp(prefs, path) {
  return { ...prefs, apps: prefs.apps.filter(a => a.path !== path) }
}

/** A readable name for a page route: '/inbox-triage?x=1' → 'Inbox triage'. */
export function pathLabel(path) {
  const seg = str(path).replace(/^\//, '').split(/[/?#]/)[0].replace(/[-_]+/g, ' ').trim()
  return seg ? (seg.charAt(0).toUpperCase() + seg.slice(1)).slice(0, 60) : ''
}

/** The Apps label for a page: the window title when it names the page, else the route. */
export function labelFor(path, title) {
  const t = pageLabel(title)
  return t && !/^hermes( agent)?$/i.test(t) ? t : pathLabel(path)
}
