import type { SsrCachePolicy } from '../../config/ssr'
import type { Plugin, Rolldown } from 'vite'
import fs from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { CARGO_INLINE_LINE, CARGO_RESOLVED_ID, FILES } from '../../constants'
import { cargoModeOf, type CargoModes } from '../../config/cargo'
import { hasCargo } from '../cargo'
import { escapeRegExp, urlBase } from '../utils/paths'
import type { MarinerProject } from '../../setup/setup'
import { marinerPackage } from '../../utils/package-root'
import { collectNavigatorImports, recordedImports } from '../check/imports'
import { inlineSourceMap, type RawSourceMap, withInlineSourceMap } from '../link/sourcemap'
import type { LighthouseUsage } from '../lighthouse/usage'
import type { HelmUsage } from '../helm/types'
import { loadParser } from '../link/specifiers'
import type { LinkMode } from '../link/types'
import { MARINER_FE } from '../shared/mariner-cores'
import { parseSpecifier, sharedUrl } from '../shared/packages'
import type { SharedUsage } from '../shared/types'
import type { CssFileApi } from '../plugins/css-file'
import { type AppManifest, createPointerSource } from './manifest'

export { codeAtNavigator, createPointerSource, servesCargo } from './manifest'
export type { AppManifest } from './manifest'

export type NavigatorOutputOptions = {
  /** The apps in this build: one for an isolated build, the whole group for a shared fleet */
  projects: MarinerProject[]
  /** How each app's cargo is delivered (`resolveCargo`'s option): `inline` apps get the constant their code reads */
  cargo?: CargoModes
  rootBase?: string
  /** Shared dependencies each app resolved to `/_shared/` during the build */
  sharedUsage?: (mariner: string) => Record<string, SharedUsage>
  /** What each app's code does with Lighthouse (`lighthouseUsage`'s), for the manifest */
  lighthouseUsage?: (mariner: string) => LighthouseUsage | undefined
  /** What each app's source declares of routes and links (`helmModules`' `usage`), for the manifest */
  helmUsage?: (mariner: string) => HelmUsage | undefined
  /**
   * `pinned` (default): `navigator.js` stays the code. `pointer` (`--import-map`): the entry becomes a
   * content-hashed `navigator-[hash].js` and `navigator.js` a pointer re-exporting it
   */
  links?: LinkMode
  /**
   * Server rendering (experimental): each `ssr` app's server module, built before this build (`server-[hash].mjs`,
   * relative to its dir, and the apps it imports and bundles), for the manifest's `ssr`
   */
  serverModules?: Record<string, ServerModuleOutput>
  /** The `ssr` apps' cache policies (`ssr: { cache }`): the manifest's `ssr.cache` */
  ssrCache?: Record<string, SsrCachePolicy>
  /** The `ssr` apps' CSS files (`cssFiles`' api): the manifest's `ssr.css`; another app's is not in an app's `files` */
  cssFiles?: CssFileApi
}

/** An `ssr` app's server module as the manifest records it (`AppSsr`'s `server`, `imports`, `bundles`) */
export type ServerModuleOutput = { file: string; imports?: string[]; bundles?: string[] }

const HASH_LENGTH = 8
const SOURCEMAP_COMMENT = /\n?\/\/# sourceMappingURL=[^\n]*\s*$/

export const contentHash = (content: string | Buffer) =>
  crypto.createHash('sha256').update(content).digest('base64url').slice(0, HASH_LENGTH)

/** A built asset's text */
export const assetText = (source: string | Uint8Array) =>
  typeof source === 'string' ? source : new TextDecoder().decode(source)

export const subresourceIntegrity = (content: string | Buffer) =>
  `sha384-${crypto.createHash('sha384').update(content).digest('base64')}`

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

/** An inline app whose cargo module is not in `navigator.js`: the constant it reads would not be there */
export const INLINE_CARGO_OUTSIDE = (app: string, chunk: string) =>
  `${app}: its cargo module was bundled into ${chunk}, not navigator.js, so inline cargo cannot reach it. Import what calls useCargo() from the navigator, or build the app with another cargo mode`

/** A sourcemap with one more line at the top (the inline cargo's, a chunk's CSS): every mapping moves down a line */
export const shiftedMap = (map: RawSourceMap): RawSourceMap => ({ ...map, mappings: `;${map.mappings}` })

/** A module with a line (its `\n` too) above its code, its inline sourcemap (if it has one) a line down */
export const withLineAbove = (line: string, code: string) => {
  const map = inlineSourceMap(code)
  return map ? withInlineSourceMap(`${line}${code}`, shiftedMap(map)) : `${line}${code}`
}

/**
 * Inline cargo: `navigator.js` with {@link CARGO_INLINE_LINE} first (its data `null` until `sail serve` puts the
 * request's in), its sourcemap (a file next to it, or inline) a line down. The bundler keeps the name free: the
 * cargo module reads it as a global, so no declaration of the app's takes it
 */
export const withInlineCargoLine = async (entryPath: string, code: string) => {
  const result = withLineAbove(CARGO_INLINE_LINE, code)
  const mapFile = `${entryPath}.map`
  const map = await fs
    .readFile(mapFile, 'utf8')
    .then((text) => JSON.parse(text) as RawSourceMap)
    .catch(() => null)
  if (map && typeof map.mappings === 'string') await fs.writeFile(mapFile, JSON.stringify(shiftedMap(map)))
  return result
}

/**
 * The shared dependencies an app loads: what the build resolved for it, mariner-fe's cores (Lighthouse's,
 * Helm's) only those whose URL the app's modules import (a shared fleet resolves a dependency's import of one, a
 * binding's, for every app)
 */
export const appSharedUsage = (
  usage: Record<string, SharedUsage>,
  imported: string[],
  rootBase: string | undefined,
): Record<string, SharedUsage> =>
  Object.fromEntries(
    Object.entries(usage).flatMap(([key, entry]) => {
      if (entry.name !== MARINER_FE) return [[key, entry]]
      const specifiers = entry.specifiers.filter((specifier) =>
        imported.includes(sharedUrl(rootBase, entry.name, entry.line, parseSpecifier(specifier)?.subpath ?? '')),
      )
      return specifiers.length > 0 ? [[key, { ...entry, specifiers }]] : []
    }),
  )

const exists = (file: string) =>
  fs.stat(file).then(
    () => true,
    () => false,
  )

const withLighthouse = (usage: LighthouseUsage | undefined) => (usage ? { lighthouse: usage } : {})

/** The manifest's `helm`, when the app declares routes or links to them */
const withHelm = (usage: HelmUsage | undefined) => (usage ? { helm: usage } : {})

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
      const parser = await loadParser()
      for (const { project, chunk } of entries) {
        const name = project.mariner!
        // `page` cargo needs no cargo.ts (the page gives it; one is dev's sample): the manifest says so all the same
        const mode = cargoModeOf(options.cargo, name)
        const cargo = mode === 'page' || hasCargo(project.root) ? mode : null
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
        if (cargo === 'inline') {
          // The cargo module reads the constant: it must be in this module, where the constant is declared
          const cargoModule = `${CARGO_RESOLVED_ID}?root=${encodeURIComponent(project.root)}`
          const holder = Object.values(bundle).find(
            (file) => file.type === 'chunk' && file.moduleIds.includes(cargoModule),
          )
          if (holder && holder !== chunk) {
            this.error(Object.assign(new Error(INLINE_CARGO_OUTSIDE(name, holder.fileName)), { stack: undefined }))
          }
          code = await withInlineCargoLine(entryPath, code)
          await fs.writeFile(entryPath, code)
        }
        // Inline cargo keeps the code at navigator.js: sail serve fills in its data per request, which an
        // immutable hashed module must never carry
        if (links === 'pointer' && cargo !== 'inline') {
          // Hash the final bytes, minus the sourcemap comment (it names the file being renamed)
          entry = `${FILES.navigator}-${contentHash(code.replace(SOURCEMAP_COMMENT, ''))}.js`
          if (await exists(`${entryPath}.map`)) {
            await fs.rename(`${entryPath}.map`, path.join(appDir, `${entry}.map`))
            code = code.replace(SOURCEMAP_COMMENT, `\n//# sourceMappingURL=${entry}.map\n`)
          }
          await fs.writeFile(path.join(appDir, entry), code)
          await fs.writeFile(entryPath, createPointerSource(entry, chunk.exports))
        }

        // No integrity for an entry sail serve changes per request (inline cargo)
        const integrity: Record<string, string> = cargo === 'inline' ? {} : { [entry]: subresourceIntegrity(code) }
        const chunkCode = new Map<string, Buffer>()
        for (const fileName of chunks) {
          const content = await fs.readFile(path.join(outDir, fileName))
          chunkCode.set(fileName, content)
          integrity[relative(fileName)] = subresourceIntegrity(content)
        }

        // Not another app's CSS file (a shared fleet's): its own is in its dir
        const ownCss = options.cssFiles?.files(name) ?? []
        const otherCss = new Set(options.cssFiles?.all().filter((file) => !ownCss.includes(file)))
        const assets = Object.values(bundle)
          .filter(
            (file) =>
              file.type === 'asset' &&
              !file.fileName.startsWith('.vite/') &&
              !otherCss.has(file.fileName) &&
              // A module of CSS alone (`fleetCss`): among the chunks
              !chunks.includes(file.fileName),
          )
          .map((file) => relative(file.fileName))
        const serverModule = options.serverModules?.[name]
        const server = serverModule?.file

        const navigators = [...externals.map((id) => ownNavigator.exec(id)?.[1]), ...inBuild].filter(
          (other): other is string => !!other && other !== name,
        )

        // The names it imports from them, in the code of every module it loads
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
          ...(links === 'pointer' && cargo !== 'inline' && { pointer: path.basename(chunk.fileName) }),
          exports: [...chunk.exports].sort(),
          // navigator.js is never immutable: by default it is the code, and it changes with every build
          files: [
            ...(entry !== path.basename(chunk.fileName) ? [entry] : []),
            ...chunks.map(relative),
            ...assets,
            ...(server ? [server] : []),
          ],
          integrity,
          navigators: [...new Set(navigators)].sort(),
          imports: recordedImports(found),
          shared: appSharedUsage(options.sharedUsage?.(name) ?? {}, externals, options.rootBase),
          ...withLighthouse(options.lighthouseUsage?.(name)),
          ...withHelm(options.helmUsage?.(name)),
          cargo,
          ...(server && {
            ssr: {
              server,
              css: ownCss.map(relative),
              ...(options.ssrCache?.[name] && { cache: options.ssrCache[name] }),
              ...(serverModule?.imports?.length && { imports: serverModule.imports }),
              ...(serverModule?.bundles?.length && { bundles: serverModule.bundles }),
            },
          }),
          links,
          pins: {},
          mariner: marinerPackage().json.version,
        }
        await fs.writeFile(path.join(appDir, FILES.manifest), JSON.stringify(manifest, null, 2) + '\n')
      }
    },
  }
}
