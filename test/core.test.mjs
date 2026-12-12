import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as C from '../src/core.mjs'

const routes = [
  { connectionId: 'local', profile: 'default', targetProfile: 'default', mode: 'local' },
  { connectionId: 'local', profile: 'ops', targetProfile: 'ops', mode: 'local' },
  { connectionId: 'local', profile: 'writer', targetProfile: 'writer', mode: 'local' },
  { connectionId: 'local', profile: 'alias', targetProfile: 'ops', mode: 'local' },
  { connectionId: 'other', profile: 'remote1', targetProfile: 'remote1', mode: 'remote' }
]
const reply = {
  profiles: [
    { name: 'default', display_name: '', has_avatar: true, last_session: { last_active: 300, title: 'Plan' }, canonical_session: { id: 'c0', resolved_id: 'c0tip', last_active: 350 } },
    { name: 'ops', display_name: 'Ops Desk', last_session: { last_active: 100, preview: 'hello' } },
    { name: 'writer', last_session: null },
    { name: 'alias' },
    { name: 'remote1' },
    { name: 'ops' }
  ]
}
const K = p => C.agentKey('local', p)

test('normalizePrefs rejects junk and fills defaults', () => {
  assert.deepEqual(C.normalizePrefs(null, 5), C.defaultPrefs(5))
  assert.deepEqual(C.normalizePrefs('{bad', 5), C.defaultPrefs(5))
  const p = C.normalizePrefs({ version: 1, sectionOrder: ['allAgents', 'x'], density: 'huge', show: 'new', pinnedAgents: [K('a'), K('a'), 'junk'], agentOrder: [K('a'), K('b')], pinnedChats: [{ sessionId: 's', agentKey: K('a'), title: 't' }, { sessionId: 's', agentKey: K('a') }, { sessionId: '', agentKey: K('a') }], seen: { [K('a')]: 9, junk: 1, [K('b')]: 'x' } }, 0)
  assert.deepEqual(p.sectionOrder, ['allAgents', 'pinnedChats', 'pinnedAgents'])
  assert.equal(p.density, 'comfortable')
  assert.equal(p.show, 'new')
  assert.deepEqual(p.pinnedAgents, [K('a')])
  assert.deepEqual(p.agentOrder, [K('b')], 'a pinned agent never also sits in the unpinned order')
  assert.equal(p.pinnedChats.length, 1)
  assert.deepEqual(p.seen, { [K('a')]: 9 })
})

test('buildAgents lists only routable profiles of this connection, once each', () => {
  const agents = C.buildAgents(reply, routes, 'local')
  assert.deepEqual(agents.map(a => a.profile), ['default', 'ops', 'writer'])
  assert.equal(agents[0].name, 'Hermes')
  assert.equal(agents[0].canonicalId, 'c0tip')
  assert.equal(agents[0].lastActive, 350)
  assert.equal(agents[1].name, 'Ops Desk')
  assert.equal(agents[1].lastPreview, 'hello')
  assert.equal(agents[2].lastActive, null)
  assert.equal(agents[1].route.profile, 'ops')
})

test('arrangeAgents keeps manual order and appends unknown agents by recency', () => {
  const agents = C.buildAgents(reply, routes, 'local')
  let prefs = C.defaultPrefs(0)
  let { pinned, rest } = C.arrangeAgents(agents, prefs)
  assert.deepEqual(pinned, [])
  assert.deepEqual(rest.map(a => a.profile), ['default', 'ops', 'writer'])
  prefs = { ...prefs, pinnedAgents: [K('writer')], agentOrder: [K('ops'), K('gone')] }
  ;({ pinned, rest } = C.arrangeAgents(agents, prefs))
  assert.deepEqual(pinned.map(a => a.profile), ['writer'])
  assert.deepEqual(rest.map(a => a.profile), ['ops', 'default'])
})

test('placeAgent pins, unpins and reorders across sections', () => {
  const agents = C.buildAgents(reply, routes, 'local')
  let p = C.defaultPrefs(0)
  p = C.placeAgent(p, agents, K('writer'), 'pinnedAgents')
  assert.deepEqual(p.pinnedAgents, [K('writer')])
  assert.deepEqual(p.agentOrder, [K('default'), K('ops')])
  p = C.placeAgent(p, agents, K('ops'), 'pinnedAgents', K('writer'))
  assert.deepEqual(p.pinnedAgents, [K('ops'), K('writer')])
  p = C.placeAgent(p, agents, K('writer'), 'allAgents', K('default'))
  assert.deepEqual(p.pinnedAgents, [K('ops')])
  assert.deepEqual(p.agentOrder, [K('writer'), K('default')])
  p = C.togglePinAgent(p, agents, K('ops'))
  assert.deepEqual(p.pinnedAgents, [])
  assert.ok(p.agentOrder.includes(K('ops')))
})

test('stepAgent moves within its own section and stops at the ends', () => {
  const agents = C.buildAgents(reply, routes, 'local')
  let p = C.defaultPrefs(0)
  p = C.stepAgent(p, agents, K('ops'), -1)
  assert.deepEqual(p.agentOrder, [K('ops'), K('default'), K('writer')])
  const same = C.stepAgent(p, agents, K('ops'), -1)
  assert.deepEqual(same.agentOrder, p.agentOrder)
})

test('sections reorder by step and by drop', () => {
  let p = C.defaultPrefs(0)
  p = C.stepSection(p, 'allAgents', -1)
  assert.deepEqual(p.sectionOrder, ['pinnedChats', 'allAgents', 'pinnedAgents'])
  p = C.placeSection(p, 'pinnedChats', null)
  assert.deepEqual(p.sectionOrder, ['allAgents', 'pinnedAgents', 'pinnedChats'])
  p = C.placeSection(p, 'pinnedChats', 'allAgents')
  assert.deepEqual(p.sectionOrder, ['pinnedChats', 'allAgents', 'pinnedAgents'])
})

test('pinned chats toggle, reorder, and refresh titles', () => {
  let p = C.defaultPrefs(0)
  p = C.togglePinChat(p, { sessionId: 'a', agentKey: K('ops'), title: 'A' })
  p = C.togglePinChat(p, { sessionId: 'b', agentKey: K('ops'), title: 'B' })
  p = C.togglePinChat(p, { sessionId: 'x', agentKey: 'junk', title: 'X' })
  assert.deepEqual(p.pinnedChats.map(c => c.sessionId), ['a', 'b'])
  p = C.stepPinnedChat(p, 'b', -1)
  assert.deepEqual(p.pinnedChats.map(c => c.sessionId), ['b', 'a'])
  p = C.placePinnedChat(p, 'b', null)
  assert.deepEqual(p.pinnedChats.map(c => c.sessionId), ['a', 'b'])
  const r = C.refreshPinnedTitles(p, K('ops'), [{ id: 'a', title: 'Renamed' }])
  assert.equal(r.pinnedChats[0].title, 'Renamed')
  assert.equal(C.refreshPinnedTitles(r, K('ops'), [{ id: 'a', title: 'Renamed' }]), r, 'no change keeps identity')
  p = C.togglePinChat(p, { sessionId: 'a' })
  assert.deepEqual(p.pinnedChats.map(c => c.sessionId), ['b'])
})

test('viewAgents filters by query/new/live state and sorts', () => {
  const agents = C.buildAgents(reply, routes, 'local')
  const prefs = { ...C.defaultPrefs(200), seen: { [K('default')]: 400 } }
  assert.deepEqual(C.viewAgents(agents, { query: 'desk', prefs }).map(a => a.profile), ['ops'])
  assert.deepEqual(C.viewAgents(agents, { show: 'new', prefs }).map(a => a.profile), [], 'default seen after its activity; ops older than install')
  const fresh = { ...prefs, installedAt: 50 }
  assert.deepEqual(C.viewAgents(agents, { show: 'new', prefs: fresh }).map(a => a.profile), ['ops'])
  const status = { [K('ops')]: 'working', [K('writer')]: 'needs' }
  assert.deepEqual(C.viewAgents(agents, { show: 'working', status, prefs }).map(a => a.profile), ['ops'])
  assert.deepEqual(C.viewAgents(agents, { show: 'needs', status, prefs }).map(a => a.profile), ['writer'])
  assert.deepEqual(C.viewAgents(agents, { sort: 'name', prefs }).map(a => a.profile), ['default', 'ops', 'writer'])
  assert.deepEqual(C.viewAgents(agents, { sort: 'recent', prefs }).map(a => a.profile), ['default', 'ops', 'writer'])
})

test('markSeen clears the new flag', () => {
  const agents = C.buildAgents(reply, routes, 'local')
  let p = C.defaultPrefs(0)
  assert.equal(C.isNew(agents[0], p), true)
  p = C.markSeen(p, agents.map(a => a.key), 1000)
  assert.equal(agents.some(a => C.isNew(a, p)), false)
})

test('chatRows hides the Bot Chat and duplicate lineages', () => {
  const rows = C.chatRows([
    { id: 'bot', title: 'Bot Chat' },
    { id: 'c0', resolved_id: 'c0tip', title: 'x' },
    { id: 's1', title: '', preview: 'first words', started_at: 10, message_count: 4 },
    { id: 's2', _lineage_root_id: 's1', title: 'again' },
    { id: '' }
  ], 'c0tip')
  assert.deepEqual(rows.map(r => r.id), ['s1'])
  assert.equal(rows[0].title, 'first words')
  assert.equal(rows[0].messages, 4)
})

test('groupChats labels by day', () => {
  const now = 10 * 86400 + 3600
  const g = C.groupChats([
    { id: 'a', startedAt: now - 60 },
    { id: 'b', startedAt: now - 86400 },
    { id: 'c', startedAt: now - 3 * 86400 },
    { id: 'd', startedAt: now - 30 * 86400 },
    { id: 'e', startedAt: null }
  ], now)
  assert.deepEqual(g.map(x => [x.label, x.rows.length]), [['Today', 1], ['Yesterday', 1], ['This week', 1], ['Earlier', 2]])
})

test('liveState prefers needs over working', () => {
  assert.equal(C.liveState([{ status: 'idle' }]), null)
  assert.equal(C.liveState([{ status: 'streaming' }]), 'working')
  assert.equal(C.liveState([{ status: 'working' }, { status: 'waiting' }]), 'needs')
  assert.deepEqual(C.sessionStates([{ id: 'a', status: 'waiting' }, { id: 'b', status: 'starting' }, { id: 'c', status: 'idle' }]), { a: 'needs', b: 'working' })
})

test('formatting helpers', () => {
  assert.equal(C.initials('blue-sky'), 'BS')
  assert.equal(C.initials('omh'), 'OM')
  assert.equal(C.initials(''), '?')
  const now = Date.UTC(2026, 11, 7, 15, 0, 0) / 1000
  assert.equal(C.shortAge(now - 30, now), 'now')
  assert.equal(C.shortAge(now - 600, now), '10m')
  assert.equal(C.shortAge(now - 3 * 3600, now), '3h')
  assert.equal(C.shortAge(now - 86400, now), 'Yest')
  assert.equal(C.shortAge(now - 3 * 86400, now), 'Fri')
  assert.equal(C.shortAge(now - 20 * 86400, now), 'Nov 17')
  assert.equal(C.shortAge(null, now), '')
})

test('safeAvatar accepts only small image data URLs', () => {
  assert.equal(C.safeAvatar({ found: true, data: 'data:image/png;base64,AAAA' }), 'data:image/png;base64,AAAA')
  assert.equal(C.safeAvatar({ found: true, data: 'data:text/html;base64,AAAA' }), null)
  assert.equal(C.safeAvatar({ found: true, data: 'javascript:alert(1)' }), null)
  assert.equal(C.safeAvatar({ found: false }), null)
})

test('mergeInbox sorts newest first and counts unread', () => {
  const m = C.mergeInbox([
    { agent: { key: K('ops'), name: 'Ops' }, reply: { items: [{ session_id: 's1', job_name: 'Brief', delivered_at: 5, unread: true }, { session_id: '', unread: true }] } },
    { agent: { key: K('writer'), name: 'Writer' }, reply: { items: [{ session_id: 's2', delivered_at: 9, unread: false }] } },
    { agent: { key: K('x'), name: 'X' }, reply: null }
  ])
  assert.deepEqual(m.items.map(i => i.sessionId), ['s2', 's1'])
  assert.equal(m.unread, 1)
  assert.equal(m.items[0].title, 'Scheduled report')
})

test('chatRows drops hidden, archived, child and background runs', () => {
  const rows = C.chatRows([
    { id: 'a', title: 'Kept', source: 'desktop' },
    { id: 'b', title: 'Hidden', hidden: 1 },
    { id: 'c', title: 'Archived', archived: 1 },
    { id: 'd', title: 'Child', parent_session_id: 'a' },
    { id: 'e', title: 'Run', source: 'oneshot' },
    { id: 'f', title: 'Sub', source: 'subagent' },
    { id: 'h', message_count: 0, source: 'desktop' },
    { id: 'g', preview: 'hello there', source: 'telegram', last_active: 50, started_at: 10 }
  ])
  assert.deepEqual(rows.map(r => r.id), ['g', 'a'])
  assert.equal(rows[0].title, 'hello there')
  assert.equal(rows[0].startedAt, 50)
})

test('pinnedRows keeps only live pins', () => {
  const rows = C.pinnedRows([
    { id: 'a', title: 'A', pinned: 1, last_active: 5 },
    { id: 'b', title: 'B', pinned: 0 },
    { id: 'c', title: 'C', pinned: 1, archived: 1 },
    { id: 'a', title: 'dup', pinned: 1 }
  ])
  assert.deepEqual(rows, [{ sessionId: 'a', title: 'A', at: 5 }])
})

test('mergePins follows saved order, appends new pins by recency, drops unpinned', () => {
  const host = [
    { sessionId: 'x', agentKey: 'k1', title: 'X', at: 1 },
    { sessionId: 'y', agentKey: 'k2', title: 'Y', at: 9 },
    { sessionId: 'z', agentKey: 'k1', title: 'Z', at: 5 }
  ]
  const saved = [{ sessionId: 'z', agentKey: 'k1', title: 'old' }, { sessionId: 'gone', agentKey: 'k1', title: 'G' }]
  assert.deepEqual(C.mergePins(host, saved).map(p => p.sessionId), ['z', 'y', 'x'])
  assert.equal(C.mergePins(host, saved)[0].title, 'Z')
  assert.deepEqual(C.mergePins(null, saved).map(p => p.sessionId), ['z', 'gone'])
})

test('density defaults to Comfortable unless the user picked one', () => {
  assert.equal(C.normalizePrefs(null, 0).density, 'comfortable')
  assert.equal(C.normalizePrefs({ version: 1, density: 'compact' }, 0).density, 'comfortable')
  const picked = C.normalizePrefs({ version: 1, density: 'compact', densityChosen: true }, 0)
  assert.equal(picked.density, 'compact')
  assert.equal(picked.densityChosen, true)
})

test('Apps pages: only page routes, labels from titles, add/remove', () => {
  assert.equal(C.isPagePath('/calendar'), true)
  assert.equal(C.isPagePath('/capabilities?tab=plugins'), true)
  assert.equal(C.isPagePath('/'), false)
  assert.equal(C.isPagePath('/20261014_015038_501e01'), false)
  assert.equal(C.isPagePath('/local-abc'), false)
  assert.equal(C.pageLabel('(2) ● Calendar · Hermes'), 'Calendar')
  assert.equal(C.pageLabel('Floor plans — Hermes'), 'Floor plans')
  let p = C.normalizePrefs(null, 0)
  assert.deepEqual(p.apps, [])
  p = C.addApp(p, { path: '/calendar', label: 'Calendar' })
  p = C.addApp(p, { path: '/notes', label: 'Notes' })
  assert.deepEqual(p.apps.map(a => a.path), ['/calendar', '/notes'])
  assert.deepEqual(C.removeApp(p, '/calendar').apps.map(a => a.path), ['/notes'])
  assert.deepEqual(C.normalizePrefs({ version: 1, apps: [{ path: '/x', label: 'X' }, { path: 'bad', label: 'B' }, { path: '/x', label: 'dup' }] }, 0).apps, [{ path: '/x', label: 'X' }])
})

test('labelFor falls back to the route when the title is just Hermes', () => {
  assert.equal(C.labelFor('/inbox-triage', '(2) Hermes'), 'Inbox triage')
  assert.equal(C.labelFor('/calendar', 'Calendar · Hermes'), 'Calendar')
  assert.equal(C.pathLabel('/capabilities?tab=plugins'), 'Capabilities')
})

test('pinned chats leave the agent list by default (Concept C) and come back only on request', () => {
  assert.equal(C.defaultPrefs(0).pinnedChatsInList, true)
  assert.equal(C.normalizePrefs({ version: 1 }, 0).pinnedChatsInList, true)
  assert.equal(C.normalizePrefs({ version: 1, pinnedChatsInList: true }, 0).pinnedChatsInList, true)
  assert.equal(C.normalizePrefs({ version: 1, pinnedChatsInList: false }, 0).pinnedChatsInList, false)
  // The redesign's left menu lists pins by default, on its own switch.
  assert.equal(C.defaultPrefs(0).pinnedChatsInRail, true)
  assert.equal(C.normalizePrefs({ version: 1 }, 0).pinnedChatsInRail, true)
  assert.equal(C.normalizePrefs({ version: 1, pinnedChatsInRail: false }, 0).pinnedChatsInRail, false)
  assert.equal(C.normalizePrefs({ version: 1, pinnedChatsInList: false }, 0).pinnedChatsInRail, true)
})

test('chatsColumnFits keeps the conversation at least the minimum wide', () => {
  const at = (viewport, left, agentsWidth = 340) => C.chatsColumnFits({ viewport, left, agentsWidth })
  // Redesign with its rail expanded (200): three columns at 1440, one at 1280 and 1024.
  assert.equal(at(1440, 200), true)
  assert.equal(at(1280, 200), false)
  assert.equal(at(1024, 200), false)
  // Rail collapsed (80): three columns from 1280.
  assert.equal(at(1280, 80), true)
  assert.equal(at(1279, 80), false)
  // Classic (no rail, 320 list): three columns from 1180.
  assert.equal(at(1180, 0, 320), true)
  assert.equal(at(1179, 0, 320), false)
  // Unknown measurements keep the current answer.
  assert.equal(C.chatsColumnFits({ viewport: 1440, left: 0, agentsWidth: 0 }, false), false)
  assert.equal(C.chatsColumnFits({ viewport: NaN, left: 0, agentsWidth: 300 }, true), true)
  assert.equal(C.chatsColumnFits({ viewport: 1000, left: 0, agentsWidth: 300, chatsWidth: 300, minConversation: 400 }), true)
})

test('pin edits keep an unpin from coming back until Hermes agrees', () => {
  const host = [{ sessionId: 's1', agentKey: K('ops'), title: 'A', at: 5 }, { sessionId: 's2', agentKey: K('ops'), title: 'B', at: 4 }]
  let p = C.setPinEdit(C.defaultPrefs(0), { sessionId: 's1', agentKey: K('ops'), title: 'A' }, false, 10)
  p = C.setPinEdit(p, { sessionId: 's9', agentKey: K('writer'), title: 'New pin' }, true, 11)
  const shown = C.applyPinEdits(host, p.pinEdits).map(x => x.sessionId)
  assert.deepEqual(shown, ['s2', 's9'])
  // Hermes still says s1 is pinned and s9 is not: both edits stay.
  assert.equal(C.settlePinEdits(p.pinEdits, host, [K('ops'), K('writer')]), p.pinEdits)
  // An agent that could not be read settles nothing.
  const caughtUp = [{ sessionId: 's2', agentKey: K('ops') }, { sessionId: 's9', agentKey: K('writer') }]
  assert.deepEqual(Object.keys(C.settlePinEdits(p.pinEdits, caughtUp, [K('ops')])), ['s9'])
  assert.deepEqual(C.settlePinEdits(p.pinEdits, caughtUp, [K('ops'), K('writer')]), {})
  // Before Hermes's pins load, nothing is applied.
  assert.equal(C.applyPinEdits(null, p.pinEdits), null)
})

test('pin edits survive storage and drop junk', () => {
  const p = C.normalizePrefs({ version: 1, pinEdits: { a: { pinned: false, agentKey: K('ops'), at: 3 }, b: { pinned: true, agentKey: 'junk' }, c: { pinned: 'yes' }, d: { pinned: true, agentKey: K('ops'), title: 't' } } }, 0)
  assert.deepEqual(Object.keys(p.pinEdits).sort(), ['a', 'd'])
  assert.equal(C.defaultPrefs(0).pinEdits && Object.keys(C.defaultPrefs(0).pinEdits).length, 0)
})

test('plugin pages move into Apps by default, and can stay on the rail', () => {
  assert.equal(C.defaultPrefs(0).appsFromRail, true)
  assert.equal(C.normalizePrefs({ version: 1 }, 0).appsFromRail, true)
  assert.equal(C.normalizePrefs({ version: 1, appsFromRail: false }, 0).appsFromRail, false)
  assert.equal(C.defaultPrefs(0).navInGoTo, true)
  assert.equal(C.normalizePrefs({ version: 1 }, 0).navInGoTo, true)
  assert.equal(C.normalizePrefs({ version: 1, navInGoTo: false }, 0).navInGoTo, false)
})

test('a second copy of the plugin cannot wipe newer pin edits', () => {
  const a = C.setPinEdit(C.defaultPrefs(0), { sessionId: 's1', agentKey: K('ops') }, false, 10)
  const stale = { ...C.defaultPrefs(0), seen: { x: 1 } }
  // The stale copy saves something else: it takes the newer edits from storage.
  const saved = C.adoptNewerPinEdits(stale, a)
  assert.deepEqual(Object.keys(saved.pinEdits), ['s1'])
  assert.equal(saved.seen.x, 1)
  // An older stored list never replaces a newer one.
  assert.equal(C.adoptNewerPinEdits(a, stale), a)
  // Merging keeps the newer edit per chat.
  const b = C.setPinEdit(C.defaultPrefs(0), { sessionId: 's1', agentKey: K('ops') }, true, 20)
  assert.equal(C.mergePinEdits(a.pinEdits, b.pinEdits).s1.pinned, true)
  assert.equal(C.mergePinEdits(b.pinEdits, a.pinEdits).s1.pinned, true)
})

test('a fresh unpin is kept even when Hermes briefly agrees', () => {
  const p = C.setPinEdit(C.defaultPrefs(0), { sessionId: 's1', agentKey: K('ops') }, false, 1000)
  // Hermes says unpinned right now, but the app may put the old pin back at its next start.
  assert.equal(C.settlePinEdits(p.pinEdits, [], [K('ops')], 1000 + 60), p.pinEdits)
  assert.deepEqual(C.settlePinEdits(p.pinEdits, [], [K('ops')], 1000 + C.PIN_EDIT_KEEP), {})
})

test('the agent list goes into the left menu by default, and can stay in the pane', () => {
  assert.equal(C.defaultPrefs(0).agentsInRail, true)
  assert.equal(C.normalizePrefs({ version: 1, agentsInRail: false }, 0).agentsInRail, false)
})

test('pinned chats are unread when active after you last looked', () => {
  const base = { ...C.defaultPrefs(100), seen: {}, seenChats: {} }
  const agentKey = K('omh')
  const pin = { sessionId: 's1', agentKey, at: 150 }
  assert.equal(C.isChatUnread(pin, base), true) // active after install
  assert.equal(C.isChatUnread({ ...pin, at: 90 }, base), false) // older than install
  assert.equal(C.isChatUnread({ ...pin, at: null }, base), false)
  const looked = C.markChatsSeen(base, ['s1'], 200)
  assert.equal(C.isChatUnread(pin, looked), false)
  assert.equal(C.isChatUnread({ ...pin, at: 250 }, looked), true)
  // Agent marked read counts for pins never looked at individually.
  assert.equal(C.isChatUnread(pin, { ...base, seen: { [agentKey]: 160 } }), false)
  // Stored values survive normalize; junk is dropped.
  const n = C.normalizePrefs({ version: 1, seenChats: { s1: 200, s2: 'x', '': 5 } }, 0)
  assert.deepEqual(n.seenChats, { s1: 200 })
})
