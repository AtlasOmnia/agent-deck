// Test helper: resolve chosen import specifiers to in-memory (data:) modules.
// Uses module.registerHooks (Node 22.15+, in-thread) when present, else module.register (Node 20.6+,
// hooks on a loader thread, so the rules travel as data). Rules: [{ specifier, parent?, url }], where
// `parent` limits a rule to importers whose URL ends with it.
import * as nodeModule from 'node:module'

function match(rules, specifier, parentURL) {
  for (const r of rules) if (r.specifier === specifier && (!r.parent || (parentURL && parentURL.endsWith(r.parent)))) return r.url
  return null
}

export function redirect(rules) {
  if (typeof nodeModule.registerHooks === 'function') {
    nodeModule.registerHooks({
      resolve(specifier, context, next) {
        const url = match(rules, specifier, context.parentURL)
        return url ? { url, shortCircuit: true } : next(specifier, context)
      }
    })
    return 'registerHooks'
  }
  if (typeof nodeModule.register !== 'function') throw new Error('Node 20.6+ is required (module.register)')
  const loader = `const rules = ${JSON.stringify(rules)}
${match.toString()}
export async function resolve(specifier, context, next) {
  const url = match(rules, specifier, context.parentURL)
  return url ? { url, shortCircuit: true } : next(specifier, context)
}`
  nodeModule.register('data:text/javascript,' + encodeURIComponent(loader))
  return 'register'
}
