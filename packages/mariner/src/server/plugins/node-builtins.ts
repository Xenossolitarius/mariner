import { isBuiltin } from 'node:module'
import type { Plugin } from 'vite'

/** The module a `require` of one of Node's built-ins gets: the prefix of its id, the built-in's full name after it */
const REQUIRED = '\0mariner-node-builtin:'

/** Packages Bun has a built-in of its own for, under the same name: a build run by Bun bundles them as Node's does */
const BUN_PACKAGES = new Set(['bun', 'ws', 'undici'])

/** The full name of one of Node's built-ins (`fs`, `node:fs`: `node:fs`), else undefined */
export const nodeBuiltinName = (id: string): string | undefined => {
  if (id.startsWith('node:')) return id
  return isBuiltin(id) && !id.includes(':') && !BUN_PACKAGES.has(id) ? `node:${id}` : undefined
}

/**
 * Node's built-ins in a server build, whose only imports they are, as every runtime has them:
 * - an import by the full name: Deno knows no other, Workers for some only that one
 * - a CommonJS package's `require` as `process.getBuiltinModule`, asked when the package asks: a `require` of Rolldown's
 *   (`createRequire`) gives the namespace, not the module, on Workers before the compatibility date 2026-01-22
 *   (`class … extends require('events')`), and an import would load what a package only tries (`node:sqlite`)
 */
export const nodeBuiltins = (): Plugin => ({
  name: 'mariner-node-builtins',
  enforce: 'pre',
  resolveId(id, _importer, { kind }) {
    if (id.startsWith(REQUIRED)) return id
    const name = nodeBuiltinName(id)
    if (!name) return
    return kind === 'require-call' ? REQUIRED + name : { id: name, external: true }
  },
  load(id) {
    if (!id.startsWith(REQUIRED)) return
    const name = id.slice(REQUIRED.length)
    return `const found = process.getBuiltinModule(${JSON.stringify(name)})
if (!found) throw Object.assign(new Error(${JSON.stringify(`Cannot find module '${name}'`)}), { code: 'MODULE_NOT_FOUND' })
module.exports = found
`
  },
})
