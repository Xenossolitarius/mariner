import type { Plugin, Rolldown } from 'vite'
import fs from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { FILES } from '../../constants'
import { hasCargo } from '../cargo'
import { escapeRegExp, urlBase } from '../utils/paths'
import type { MarinerProject } from '../../setup/setup'
import type { SharedUsage } from '../shared/types'

/**
 * Per-app build manifest, written next to the navigator as `mariner-manifest.json`.
 * Paths are relative to the app's own output directory (they may start with `../` for chunks a
 * shared fleet keeps in `dist/chunks/`).
 */
export type AppManifest = {
  version: 1
  /** Slugified app name (the `navigator:<name>` it is imported as) */
  name: string
  /** Content-hashed navigator module: the real code, safe to cache forever */
  entry: string
  /** Stable `navigator.js` that re-exports `entry`; the URL other apps and host pages import */
  pointer: string
  /** Names the navigator exports */
  exports: string[]
  /** Every immutable (content-hashed) file of the app: entry, chunks and assets */
  files: string[]
  /** Subresource integrity (sha384) of every JavaScript module in `files` */
  integrity: Record<string, string>
  /** Other navigators this one imports (statically or lazily) */
  navigators: string[]
  /** Dependencies this app loads from `/_shared/` instead of bundling */
  shared: Record<string, SharedUsage>
  /** How cargo is delivered: baked into the build, loaded per request (SSR), or not used */
  cargo: 'baked' | 'runtime' | null
}

export type NavigatorOutputOptions = {
  /** The apps in this build: one for an isolated build, the whole group for a shared fleet */
  projects: MarinerProject[]
  /** SSR builds load cargo per request instead of baking it in */
  ssr?: boolean
  rootBase?: string
  /** Shared dependencies each app resolved to `/_shared/` during the build */
  sharedUsage?: (mariner: string) => Record<string, SharedUsage>
}

const HASH_LENGTH = 8
const SOURCEMAP_COMMENT = /\n?\/\/# sourceMappingURL=[^\n]*\s*$/

export const contentHash = (content: string | Buffer) =>
  crypto.createHash('sha256').update(content).digest('base64url').slice(0, HASH_LENGTH)

export const subresourceIntegrity = (content: string | Buffer) =>
  `sha384-${crypto.createHash('sha384').update(content).digest('base64')}`

/** The stable navigator.js: re-exports the hashed module, so every importer shares one instance */
export const createPointerSource = (hashedFileName: string, exportNames: string[]) => {
  const target = JSON.stringify(`./${hashedFileName}`)
  const lines = [`export * from ${target}`]
  if (exportNames.includes('default')) lines.push(`export { default } from ${target}`)
  return lines.join('\n') + '\n'
}

/** Matches the URL other navigators are imported by (`/{rootBase}/app2/navigator.js`), capturing the name */
const navigatorUrlPattern = (rootBase?: string) =>
  new RegExp(`^${escapeRegExp(urlBase(rootBase))}/([^/]+)/navigator\\.js$`)

/** Chunks reachable from an entry (static and dynamic imports), excluding the entry itself */
const reachableChunks = (bundle: Rolldown.OutputBundle, entryFileName: string) => {
  const seen = new Set<string>()
  const externals = new Set<string>()
  const visit = (fileName: string) => {
    const chunk = bundle[fileName]
    if (!chunk || chunk.type !== 'chunk') return
    for (const id of [...chunk.imports, ...chunk.dynamicImports]) {
      if (bundle[id]) {
        if (!seen.has(id) && id !== entryFileName) {
          seen.add(id)
          visit(id)
        }
      } else {
        externals.add(id)
      }
    }
  }
  visit(entryFileName)
  return { chunks: [...seen], externals: [...externals] }
}

/** Module id of the project's navigator as Vite reports it: real path, forward slashes */
const navigatorModuleId = (project: MarinerProject) => {
  const file = path.join(project.root, project.navigator!)
  let real = file
  try {
    real = realpathSync(file)
  } catch {
    // Missing file: Vite will have failed the build already
  }
  return real.split(path.sep).join('/')
}

/** Each project's entry chunk, found by the module it was built from */
const entryChunks = (bundle: Rolldown.OutputBundle, projects: MarinerProject[]) => {
  const byModuleId = new Map(projects.filter((p) => p.navigator).map((p) => [navigatorModuleId(p), p]))
  const entries: { project: MarinerProject; chunk: Rolldown.OutputChunk }[] = []
  for (const file of Object.values(bundle)) {
    if (file.type !== 'chunk' || !file.isEntry || !file.facadeModuleId) continue
    const project = byModuleId.get(file.facadeModuleId.split(path.sep).join('/'))
    if (project) entries.push({ project, chunk: file })
  }
  return entries
}

const exists = (file: string) =>
  fs.stat(file).then(
    () => true,
    () => false,
  )

/**
 * Turns each navigator entry into a stable pointer + an immutable content-hashed module, and
 * writes the app manifest. Runs after the files are written, so the hash covers the final bytes
 * (vite-plugin-css-injected-by-js rewrites the entry after Rolldown has hashed it).
 */
export const navigatorOutput = (options: NavigatorOutputOptions): Plugin => {
  const ownNavigator = navigatorUrlPattern(options.rootBase)

  return {
    name: 'mariner-navigator-output',
    apply: 'build',
    enforce: 'post',

    async writeBundle(outputOptions, bundle) {
      const outDir = outputOptions.dir
      if (!outDir) return

      for (const { project, chunk } of entryChunks(bundle, options.projects)) {
        const name = project.mariner!
        const appDir = path.join(outDir, path.dirname(chunk.fileName))
        const entryPath = path.join(outDir, chunk.fileName)
        const relative = (fileName: string) =>
          path.relative(appDir, path.join(outDir, fileName)).split(path.sep).join('/')

        // Hash the final bytes, minus the sourcemap comment (it names the file being renamed)
        let code = await fs.readFile(entryPath, 'utf-8')
        const hash = contentHash(code.replace(SOURCEMAP_COMMENT, ''))
        const hashedName = `${FILES.navigator}-${hash}.js`

        if (await exists(`${entryPath}.map`)) {
          await fs.rename(`${entryPath}.map`, path.join(appDir, `${hashedName}.map`))
          code = code.replace(SOURCEMAP_COMMENT, `\n//# sourceMappingURL=${hashedName}.map\n`)
        }
        await fs.writeFile(path.join(appDir, hashedName), code)
        await fs.writeFile(entryPath, createPointerSource(hashedName, chunk.exports))

        const { chunks, externals } = reachableChunks(bundle, chunk.fileName)
        const integrity: Record<string, string> = { [hashedName]: subresourceIntegrity(code) }
        for (const fileName of chunks) {
          integrity[relative(fileName)] = subresourceIntegrity(await fs.readFile(path.join(outDir, fileName)))
        }

        const assets = Object.values(bundle)
          .filter((file) => file.type === 'asset' && !file.fileName.startsWith('.vite/'))
          .map((file) => relative(file.fileName))

        const navigators = externals
          .map((id) => ownNavigator.exec(id)?.[1])
          .filter((other): other is string => !!other && other !== name)

        const manifest: AppManifest = {
          version: 1,
          name,
          entry: hashedName,
          pointer: path.basename(chunk.fileName),
          exports: [...chunk.exports].sort(),
          files: [hashedName, ...chunks.map(relative), ...assets],
          integrity,
          navigators: [...new Set(navigators)].sort(),
          shared: options.sharedUsage?.(name) ?? {},
          cargo: hasCargo(project.root) ? (options.ssr ? 'runtime' : 'baked') : null,
        }
        await fs.writeFile(path.join(appDir, FILES.manifest), JSON.stringify(manifest, null, 2) + '\n')
      }
    },
  }
}
