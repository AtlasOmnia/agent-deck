// Stand-in for '@hermes/plugin-sdk' in the flight smoke fixture (demo/flight.html): the demo stub
// plus the host state the animated companion listens to. Synthetic only; not shipped to Hermes.
import { host as base } from './sdk-stub.mjs'

export * from './sdk-stub.mjs'

function atom(value) {
  const subs = new Set()
  return { get: () => value, set(v) { value = v; subs.forEach(f => f(v)) }, listen(f) { subs.add(f); return () => subs.delete(f) } }
}

base.state.focusedStoredSessionId.set('default-bot')
export const host = {
  ...base,
  state: {
    ...base.state,
    focusedSessionId: atom('rt-fixture-1'),
    activeSessionId: atom('rt-fixture-1'),
    awaitingResponse: atom(false),
    busy: atom(false),
    gateway: atom('open')
  }
}
