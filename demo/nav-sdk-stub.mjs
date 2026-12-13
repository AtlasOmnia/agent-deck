// Stand-in for '@hermes/plugin-sdk' in the navigation smoke fixture (demo/nav.html): the demo stub in
// the redesigned shell, with the host calls the fixture records. Synthetic only; not shipped to Hermes.
import { host as base } from './sdk-stub.mjs'

export * from './sdk-stub.mjs'

export const calls = []
export const usePortalShell = () => true
export const host = {
  ...base,
  newChat(profile) {
    calls.push(['newChat', profile ?? null])
  },
  navigate(path) {
    calls.push(['navigate', path])
    window.location.hash = path
  },
  revealPane(id) {
    calls.push(['revealPane', id])
    window.dispatchEvent(new CustomEvent('fixture:reveal', { detail: id }))
  }
}
