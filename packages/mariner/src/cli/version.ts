import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** What the CLI reads from mariner-fe's own package.json */
export type CliPackage = {
  version: string
  /** Where the package is: its root folder */
  root: string
  engines?: { node?: string }
  peerDependencies?: Record<string, string>
}

let cached: CliPackage | undefined

/**
 * mariner-fe's own package.json, read at runtime instead of inlined at build time: the publish
 * workflow stamps the release tag into package.json after the build. Found by walking up from this
 * module (src/cli/ in the sources; dist/cli/ or a dist/_chunks/ chunk once bundled) to the first
 * package.json named mariner-fe.
 */
export const cliPackage = (): CliPackage => {
  if (cached) return cached
  let dir = dirname(fileURLToPath(import.meta.url))
  while (true) {
    try {
      const packageJson = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf-8')) as Omit<CliPackage, 'root'> & {
        name?: string
      }
      if (packageJson.name === 'mariner-fe') {
        cached = {
          version: packageJson.version,
          root: dir,
          engines: packageJson.engines,
          peerDependencies: packageJson.peerDependencies,
        }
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

/** mariner-fe's own version */
export const cliVersion = (): string => cliPackage().version
