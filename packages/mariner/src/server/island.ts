import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { FILES, HASHED_ISLAND } from '../constants'
import { marinerPackage } from '../utils/package-root'
import { type IslandRecord, islandRecordOf } from './island-record'
import { compareVersions } from './shared/packages'

/**
 * The `<mariner-island>` runtime as built into mariner-fe's own `dist/` (the `mariner-fe/island` entry): a
 * browser module with no imports, readable (what `sail dev` serves). Running the CLI from source (the
 * monorepo) needs `pnpm build` first, as the workers do
 */
export const islandRuntimeFile = () => path.join(marinerPackage().root, 'dist', 'island', 'index.mjs')

/**
 * The same runtime minified (the package build writes it, with its sourcemap next to it): what `sail build`
 * writes into a dist dir
 */
export const islandBuildFile = () => path.join(marinerPackage().root, 'dist', 'island', FILES.island)

/** The readable runtime's code, read when asked for (a rebuilt mariner-fe is served without a restart) */
export const readIslandRuntime = () => fs.promises.readFile(islandRuntimeFile())

/** `{distRoot}/mariner-island.js` */
export const islandFile = (distRoot: string) => path.join(distRoot, FILES.island)

/** `{distRoot}/mariner-island.json`: the record of the dir's runtime */
export const islandRecordFile = (distRoot: string) => path.join(distRoot, FILES.islandRecord)

export { HASHED_ISLAND } from '../constants'
export type { IslandRecord } from './island-record'

/** The first line of the runtime a build writes: which mariner-fe it came from */
export const islandBanner = (version: string) => `/*! ${FILES.island} · mariner-fe ${version} */`

const BANNER = /^\/\*! mariner-island\.js · mariner-fe (\S+) \*\//

/** The mariner-fe version a runtime's banner names (null: none, as a runtime before 3.0 has) */
export const islandVersionOf = (source: string) => BANNER.exec(source)?.[1] ?? null

const SOURCE_MAP_COMMENT = /\n\/\/# sourceMappingURL=\S+\s*$/

/** A runtime as a dir gets it: banner and code (no `sourceMappingURL` comment), its version, its sourcemap */
type IslandRuntime = { code: string; version: string | null; map: string | null; own: boolean }

/**
 * The running mariner-fe's runtime: the minified build with the banner (the version is read now: a release
 * stamps it into package.json after the package build) and its sourcemap a line down
 */
const ownRuntime = async (source: string, version: string): Promise<IslandRuntime> => {
  const code = `${islandBanner(version)}\n${(await fs.promises.readFile(source, 'utf8')).replace(SOURCE_MAP_COMMENT, '').trimEnd()}\n`
  let map: string | null = null
  try {
    const raw = JSON.parse(await fs.promises.readFile(`${source}.map`, 'utf8')) as { mappings: string }
    map = JSON.stringify({ ...raw, mappings: `;${raw.mappings}` })
  } catch {
    // No sourcemap next to it: the runtime goes without one
  }
  return { code, version, map, own: true }
}

/** The runtimes a dir has: its `mariner-island.js` and each content-hashed copy, with their banner's version */
const dirRuntimes = async (distRoot: string): Promise<IslandRuntime[]> => {
  if (!fs.existsSync(distRoot)) return []
  // The stable file first: the version the dir had
  const names = [
    FILES.island,
    ...(await fs.promises.readdir(distRoot)).filter((name) => HASHED_ISLAND.test(name) && name.endsWith('.js')).sort(),
  ]
  const runtimes: IslandRuntime[] = []
  for (const name of names) {
    const file = path.join(distRoot, name)
    if (!fs.existsSync(file)) continue
    const code = `${(await fs.promises.readFile(file, 'utf8')).replace(SOURCE_MAP_COMMENT, '').trimEnd()}\n`
    const mapFile = path.join(distRoot, `${hashedName(code)}.map`)
    const map = fs.existsSync(mapFile) ? await fs.promises.readFile(mapFile, 'utf8') : null
    runtimes.push({ code, version: islandVersionOf(code), map, own: false })
  }
  return runtimes
}

/**
 * The content-hashed name of a runtime (banner and code, without the `sourceMappingURL` comment), hashed as
 * the build hashes modules (sha256, base64url, 8 characters)
 */
const hashedName = (code: string) =>
  `mariner-island-${crypto.createHash('sha256').update(code).digest('base64url').slice(0, 8)}.js`

const subresourceIntegrity = (content: string) =>
  `sha384-${crypto.createHash('sha384').update(content).digest('base64')}`

/**
 * The newest runtime (semver of the banner; a runtime without one is the oldest). A tie goes to the running
 * mariner-fe's: a rebuild with the same version writes what it has
 */
const newest = (runtimes: IslandRuntime[]) =>
  runtimes.reduce((best, one) => {
    if (!best.version) return one.version || one.own ? one : best
    if (!one.version) return best
    const order = compareVersions(one.version, best.version)
    return order > 0 || (order === 0 && one.own && !best.own) ? one : best
  })

/** The dir's island record (null: none, or not one Mariner can read) */
export const readIslandRecord = (distRoot: string): IslandRecord | null => {
  try {
    return islandRecordOf(JSON.parse(fs.readFileSync(islandRecordFile(distRoot), 'utf8')))
  } catch {
    return null
  }
}

/** What {@link writeIslandRuntime} did */
export type IslandWrite = {
  record: IslandRecord
  /** It wrote the running mariner-fe's runtime (false: it kept a newer one the dir had) */
  own: boolean
  /** The files it wrote or rewrote, relative to the dir (none: the dir had it all) */
  written: string[]
  /** The version the dir's runtime had before (null: none, or one without a version) */
  previous: string | null
}

/**
 * Writes a dist dir's island runtime (`sail build`, `sail link`, `sail map`): the newest of the running
 * mariner-fe's and the ones the dir has (a dir merged from separate builds has each build's
 * `mariner-island-[hash].js`), by the version in their banner. It goes to `mariner-island.js` (the stable
 * name: revalidated), `mariner-island-[hash].js` (immutable) and its `.map`, both ending with the map's
 * comment, and to the record `mariner-island.json`. A copy that stops being current stays (pages may hold
 * its URL), its time marked so `sail link --prune` deletes it after the grace period
 */
export const writeIslandRuntime = async (
  distRoot: string,
  {
    source = islandBuildFile(),
    version = marinerPackage().json.version,
    now = new Date(),
  }: {
    /** The minified runtime (its sourcemap next to it, `.map`): default the package's */
    source?: string
    /** The running mariner-fe's version: default its package.json's */
    version?: string
    /** When a copy that stops being current is marked */
    now?: Date
  } = {},
): Promise<IslandWrite> => {
  const before = readIslandRecord(distRoot)
  const existing = await dirRuntimes(distRoot)
  const runtime = newest([await ownRuntime(source, version), ...existing])
  const file = hashedName(runtime.code)
  const mapFile = runtime.map ? `${file}.map` : null
  const bytes = `${runtime.code}${mapFile ? `//# sourceMappingURL=${mapFile}\n` : ''}`
  const record: IslandRecord = {
    version: 1,
    mariner: runtime.version ?? version,
    file,
    integrity: subresourceIntegrity(bytes),
    map: mapFile,
  }
  const outputs: [string, string][] = [
    [FILES.island, bytes],
    [file, bytes],
    ...(mapFile && runtime.map ? [[mapFile, runtime.map] as [string, string]] : []),
    [FILES.islandRecord, `${JSON.stringify(record, null, 2)}\n`],
  ]
  await fs.promises.mkdir(distRoot, { recursive: true })
  const written: string[] = []
  for (const [name, content] of outputs) {
    const target = path.join(distRoot, name)
    if (fs.existsSync(target) && (await fs.promises.readFile(target, 'utf8')) === content) continue
    await fs.promises.writeFile(target, content)
    written.push(name)
  }
  // The copy that was current: its time starts the grace period
  if (before && before.file !== file) {
    for (const name of [before.file, before.map]) {
      if (!name) continue
      await fs.promises.utimes(path.join(distRoot, name), now, now).catch(() => {})
    }
  }
  return { record, own: runtime.own, written, previous: before?.mariner ?? existing[0]?.version ?? null }
}

/**
 * The apps of a dir built by a newer mariner-fe than its island runtime (their manifest's `mariner`): such
 * an app may use what the runtime has not got yet
 */
export const appsNewerThanIsland = (runtime: string, manifests: { name: string; mariner?: string }[]) =>
  manifests
    .filter((manifest) => manifest.mariner && compareVersions(manifest.mariner, runtime) > 0)
    .map((manifest) => ({ app: manifest.name, mariner: manifest.mariner! }))
    .sort((a, b) => a.app.localeCompare(b.app))
