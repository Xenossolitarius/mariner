import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** mariner-fe's own package.json (the fields Mariner reads) and the folder it is in */
export type MarinerPackage = {
  root: string
  json: {
    version: string
    engines?: { node?: string }
    peerDependencies?: Record<string, string>
  }
}

let cached: MarinerPackage | undefined

/**
 * mariner-fe's own package.json, read at runtime. Found by walking up from this module (src/utils/ in
 * the sources; dist/cli/ or a dist/_chunks/ chunk once bundled) to the first package.json named
 * mariner-fe, so it works whichever bundle or chunk this ends up in
 */
export const marinerPackage = (): MarinerPackage => {
  if (cached) return cached
  let dir = dirname(fileURLToPath(import.meta.url))
  while (true) {
    try {
      const json = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf-8')) as MarinerPackage['json'] & {
        name?: string
      }
      if (json.name === 'mariner-fe') {
        cached = { root: dir, json }
        return cached
      }
    } catch {
      // No package.json here: keep looking further up
    }
    const parent = dirname(dir)
    if (parent === dir) throw new Error('mariner-fe: its own package.json was not found')
    dir = parent
  }
}
