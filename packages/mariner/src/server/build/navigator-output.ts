import type { Plugin, Rolldown } from 'vite'
import fs from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { FILES } from '../../constants'
import { hasCargo } from '../cargo'
import { escapeRegExp, urlBase } from '../utils/paths'
import type { MarinerProject } from '../../setup/setup'
import { collectNavigatorImports, type NavigatorImports, recordedImports } from '../check/imports'
import { loadParser } from '../link/specifiers'
import type { LinkMode } from '../link/types'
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
  /**
   * The navigator module, the code a page loads first: `navigator.js` itself (the default), or a
   * content-hashed `navigator-[hash].js` that `pointer` re-exports (`--import-map`)
   */
  entry: string
  /**
   * `--import-map` only: the stable `navigator.js` that re-exports `entry`. Absent in the default mode,
   * where `entry` is `navigator.js`
   */
  pointer?: string
  /** Names the navigator exports */
  exports: string[]
  /**
   * Every immutable (content-hashed) file of the app: chunks and assets, and `entry` when it is hashed
   * (`--import-map`). Never `navigator.js`, which changes with every build
   */
  files: string[]
  /** Subresource integrity (sha384) of every JavaScript module of the app: `entry` and the modules in `files` */
  integrity: Record<string, string>
  /** Other navigators this one imports (statically or lazily) */
  navigators: string[]
  /**
   * What the app imports from each of them: app → the names (`*`: a namespace import, `export *` or
   * `import()`, every name). `sail check` and `sail build` compare them with the other apps' `exports`.
   * Absent in a manifest of a build before Mariner recorded them
   */
  imports?: NavigatorImports
  /** Dependencies this app loads from `/_shared/` instead of bundling */
  shared: Record<string, SharedUsage>
  /** How cargo is delivered: baked into the build, loaded per request (SSR), or not used */
  cargo: 'baked' | 'runtime' | null
  /** How the code reaches `_shared/`: hashed URLs (`pinned`, the default) or pointers (`--import-map`). Absent: `pointer` */
  links?: LinkMode
  /** What the link step pinned in the app's modules: each stable `_shared` URL → the hashed URL imported instead */
  pins?: Record<string, string>
  /**
   * The release this is (`_releases/{app}/{id}/`): what `sail build` recorded, or `sail rollback`/`sail
   * promote` put back. Absent: not recorded (`--no-release`, or a build that is not the CLI's)
   */
  release?: { id: string; at: string }
}

export type NavigatorOutputOptions = {
  /** The apps in this build: one for an isolated build, the whole group for a shared fleet */
  projects: MarinerProject[]
  /** SSR builds load cargo per request instead of baking it in */
  ssr?: boolean
  rootBase?: string
  /** Shared dependencies each app resolved to `/_shared/` during the build */
  sharedUsage?: (mariner: string) => Record<string, SharedUsage>
  /**
   * `pinned` (default): `navigator.js` stays the code. `pointer` (`--import-map`): the entry becomes a
   * content-hashed `navigator-[hash].js` and `navigator.js` a pointer re-exporting it
   */
  links?: LinkMode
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

/**
 * Chunks reachable from an entry (static and dynamic imports), excluding the entry itself. In a shared
 * fleet another app's entry is not a chunk of this one: it is that app's `navigator.js` (its stable URL),
 * imported like any other navigator, so it is reported in `navigators` and its chunks are its own.
 */
const reachableChunks = (bundle: Rolldown.OutputBundle, entryFileName: string, otherEntries: Map<string, string>) => {
  const seen = new Set<string>()
  const externals = new Set<string>()
  const navigators = new Set<string>()
  const visit = (fileName: string) => {
    const chunk = bundle[fileName]
    if (!chunk || chunk.type !== 'chunk') return
    for (const id of [...chunk.imports, ...chunk.dynamicImports]) {
      const other = otherEntries.get(id)
      if (other !== undefined) {
        navigators.add(other)
      } else if (bundle[id]) {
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
  return { chunks: [...seen], externals: [...externals], navigators: [...navigators] }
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

/**
 * An app whose entry exports nothing: `navigator.js` would be an empty module, so a page or an app
 * importing it would get nothing. The build fails with this message
 */
export const NO_EXPORTS = (app: string, navigator: string) =>
  `${app}: ${navigator} exports nothing, so its navigator.js would be an empty module. Export what pages and other apps import from it, such as \`export const navigator = createVueNavigator(app)\``

const exists = (file: string) =>
  fs.stat(file).then(
    () => true,
    () => false,
  )

/**
 * Fails an app whose entry exports nothing, then writes each app's manifest. With `links: 'pointer'` (`--import-map`) it first turns the navigator
 * entry into a stable pointer + an immutable content-hashed module; by default `navigator.js` stays the
 * code. Runs after the files are written, so hashes cover the final bytes (vite-plugin-css-injected-by-js
 * rewrites the entry after Rolldown has hashed it).
 */
export const navigatorOutput = (options: NavigatorOutputOptions): Plugin => {
  const ownNavigator = navigatorUrlPattern(options.rootBase)
  const links = options.links ?? 'pinned'

  return {
    name: 'mariner-navigator-output',
    apply: 'build',
    enforce: 'post',

    // Before anything is written: an entry without exports fails its app's build
    generateBundle(_outputOptions, bundle) {
      for (const { project, chunk } of entryChunks(bundle, options.projects)) {
        if (chunk.exports.length > 0) continue
        // No stack: Rolldown would print it under the message, and the message says all there is
        this.error(Object.assign(new Error(NO_EXPORTS(project.mariner!, project.navigator!)), { stack: undefined }))
      }
    },

    async writeBundle(outputOptions, bundle) {
      const outDir = outputOptions.dir
      if (!outDir) return

      const entries = entryChunks(bundle, options.projects)
      for (const { project, chunk } of entries) {
        const name = project.mariner!
        const appDir = path.join(outDir, path.dirname(chunk.fileName))
        const entryPath = path.join(outDir, chunk.fileName)
        const relative = (fileName: string) =>
          path.relative(appDir, path.join(outDir, fileName)).split(path.sep).join('/')
        const otherEntries = new Map(
          entries
            .filter((other) => other.chunk !== chunk)
            .map((other) => [other.chunk.fileName, other.project.mariner!]),
        )
        const { chunks, externals, navigators: inBuild } = reachableChunks(bundle, chunk.fileName, otherEntries)

        let code = await fs.readFile(entryPath, 'utf-8')
        let entry = path.basename(chunk.fileName)
        if (links === 'pointer') {
          // Hash the final bytes, minus the sourcemap comment (it names the file being renamed)
          entry = `${FILES.navigator}-${contentHash(code.replace(SOURCEMAP_COMMENT, ''))}.js`
          if (await exists(`${entryPath}.map`)) {
            await fs.rename(`${entryPath}.map`, path.join(appDir, `${entry}.map`))
            code = code.replace(SOURCEMAP_COMMENT, `\n//# sourceMappingURL=${entry}.map\n`)
          }
          await fs.writeFile(path.join(appDir, entry), code)
          await fs.writeFile(entryPath, createPointerSource(entry, chunk.exports))
        }

        const integrity: Record<string, string> = { [entry]: subresourceIntegrity(code) }
        const chunkCode = new Map<string, Buffer>()
        for (const fileName of chunks) {
          const content = await fs.readFile(path.join(outDir, fileName))
          chunkCode.set(fileName, content)
          integrity[relative(fileName)] = subresourceIntegrity(content)
        }

        const assets = Object.values(bundle)
          .filter((file) => file.type === 'asset' && !file.fileName.startsWith('.vite/'))
          .map((file) => relative(file.fileName))

        const navigators = [...externals.map((id) => ownNavigator.exec(id)?.[1]), ...inBuild].filter(
          (other): other is string => !!other && other !== name,
        )

        // The names it imports from them, in the code of every module it loads
        const parser = await loadParser()
        const found = new Map<string, Set<string>>()
        const navigatorOf = (from: string) => (specifier: string) => {
          const app = ownNavigator.exec(specifier)?.[1]
          if (app !== undefined) return app === name ? undefined : app
          if (!specifier.startsWith('.')) return undefined
          // A shared fleet's other entries: relative URLs of their navigator.js
          return otherEntries.get(path.posix.normalize(path.posix.join(path.posix.dirname(from), specifier)))
        }
        collectNavigatorImports(parser, chunk.fileName, code, navigatorOf(chunk.fileName), found)
        for (const [fileName, content] of chunkCode) {
          collectNavigatorImports(parser, fileName, content.toString('utf8'), navigatorOf(fileName), found)
        }

        const manifest: AppManifest = {
          version: 1,
          name,
          entry,
          ...(links === 'pointer' && { pointer: path.basename(chunk.fileName) }),
          exports: [...chunk.exports].sort(),
          // navigator.js is never immutable: by default it is the code, and it changes with every build
          files: [...(links === 'pointer' ? [entry] : []), ...chunks.map(relative), ...assets],
          integrity,
          navigators: [...new Set(navigators)].sort(),
          imports: recordedImports(found),
          shared: options.sharedUsage?.(name) ?? {},
          cargo: hasCargo(project.root) ? (options.ssr ? 'runtime' : 'baked') : null,
          links,
          pins: {},
        }
        await fs.writeFile(path.join(appDir, FILES.manifest), JSON.stringify(manifest, null, 2) + '\n')
      }
    },
  }
}
