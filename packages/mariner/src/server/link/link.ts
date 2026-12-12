import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { FILES } from '../../constants'
import { readJsonSync } from '../../utils/json'
import { entriesIn } from '../../utils/read-dir'
import { type AppManifest, contentHash, createPointerSource, subresourceIntegrity } from '../build/navigator-output'
import { serverOnlyFiles } from '../build/manifest'
import { parseSpecifier, sharedPointerPath } from '../shared/packages'
import { findRangeMismatches, rangeMismatchMessage, type RangeMismatch } from '../shared/ranges'
import { indexSharedDir, readSharedPackageManifests } from '../shared/shared-dir'
import { settlePrerendered } from '../prerender/settle'
import { readRecords, recordFile } from '../releases/records'
import type { ReleaseRecord } from '../releases/types'
import type { SharedManifest, SharedPackageManifest } from '../shared/types'
import { urlBase } from '../utils/paths'
import { stronglyConnected } from './graph'
import {
  type Edit,
  inlineSourceMap,
  type RawSourceMap,
  relinkSourceMap,
  SOURCEMAP_COMMENT,
  withInlineSourceMap,
} from './sourcemap'
import { hasDefaultExport, importSpecifiers, loadParser, stringLiterals, type SpecifierRef } from './specifiers'
import { outsideBaseText } from './outside-base'
import type { LinkMode } from './types'
import { isNamesOnlyImportMap } from '../import-map/names-only'

export type LinkOptions = {
  /** `dist/{rootBase}`: the app dirs and `_shared/` */
  distRoot: string
  rootBase?: string
  /**
   * `pinned` (default): every import of a shared package names its content-hashed module.
   * `pointer` (`--import-map`): every such import names the package's stable pointer again
   */
  mode?: LinkMode
  /** Work out what would change, and write nothing (`sail doctor`, `sail link`'s checks) */
  dryRun?: boolean
  /**
   * The files pages may have loaded (relative to `distRoot`): what the manifests and records listed before
   * the build or the merge. A module the link renames stays when it is one of them and still loads (a page
   * loaded before may still import it; `sail link --prune` removes it once nothing needs it); any other
   * renamed module (one this build wrote, never served, or one importing a pointer that is gone) is removed,
   * with its sourcemap. Default: none
   */
  served?: ReadonlySet<string>
}

export type LinkResult = {
  mode: LinkMode
  /** The apps of the dist dir it links */
  apps: string[]
  /**
   * The apps it leaves as they are: a release live with the shared packages of its build
   * (`sail rollback --with-shared`, the manifest's `ownPins`)
   */
  ownPins: string[]
  /** The shared packages of the shared dir (`vue@3`) */
  packages: string[]
  /** Imports of shared packages that name a content-hashed module, once linked */
  pinned: number
  /** Files whose content this link changed (a dry run: would change), relative to the dist dir */
  changed: string[]
  /** Content-hashed files renamed after their new content: old → new, relative to the dist dir */
  renamed: Record<string, string>
  /** Shared packages that import each other: those imports keep the stable pointer URL (each list: one cycle) */
  cycles: string[][]
  /** Navigators an app imports that the dist dir does not have → the apps importing them */
  missingNavigators: Record<string, string[]>
  /**
   * Shared modules the code imports that the shared dir does not have (`vue@3`, or an entry of a package it
   * has: `react@19/jsx-dev-runtime.js`) → the apps and packages importing them. Their imports keep the URL
   */
  missingShared: Record<string, string[]>
  /**
   * Root-relative URLs the code imports that are outside the dist dir's base (`/_shared/vue@3/index-x.js` in
   * a dir linked with `--rootBase mfe`: code built, or linked, for another root base and copied here) → the
   * apps and packages importing them. Their imports keep the URL
   */
  outsideBase: Record<string, string[]>
  /** Apps whose declared range does not accept the shared version */
  rangeMismatches: RangeMismatch[]
  /** Files a manifest lists that are not in the dir, relative to the dist dir */
  missingFiles: string[]
  /** Each missing file → the apps and packages whose manifest lists it */
  missingFileOwners: Record<string, string[]>
  /** Pointers written into `_shared/` (pinned: for an import a cycle keeps on its pointer), relative to the dist dir */
  pointersWritten: string[]
  /** Pointers removed from `_shared/` (pinned: nothing imports them), relative to the dist dir */
  pointersRemoved: string[]
  /**
   * Pinned: the import map an `--import-map` build left (`importmap.json`, and an `importmap.js` that is not
   * the names-only map) was removed: it no longer matches the code
   */
  removedImportMap: boolean
  /** The releases linked with the dir (`_releases/{app}/{id}/`): `app@id` */
  releases: string[]
  /** The URL path the dir is served at, `/{rootBase}/`: every root-relative import must be under it */
  base: string
}

/**
 * An app (`{app}/`), a shared package (`_shared/{name}@{line}/`) or a release of an app the dist dir keeps
 * (its modules are in the app's dir; its manifest is in `_releases/{app}/{id}/release.json`)
 */
type Unit = {
  kind: 'app' | 'shared' | 'release'
  /** `app1`, `vue@3`, or `app1@20261206-101500-3fa94c1e` */
  name: string
  /** Its directory, relative to the dist dir */
  dir: string
  manifestFile: string
  manifest: AppManifest | SharedPackageManifest
  /** Its content-hashed JavaScript modules (a shared fleet's chunks too), relative to the dist dir */
  hashed: string[]
  /** Its stable modules: `navigator.js` (the code, or a pointer), the pointers in `_shared/` */
  stable: string[]
  /** A release's record (its manifest is `manifest`) */
  record?: ReleaseRecord
}

/** A stable `_shared` URL and the module it stands for */
type SharedTarget = { unit: Unit; specifier: string; stable: string; pointerFile: string; entry: string }

type Ref = SpecifierRef & {
  /** A plain string (a file Vite's preload helper lists), not an import: it only follows renames */
  literal: boolean
  /** The URL the text names (relative text resolved against the module) */
  url: string
  style: 'relative' | 'root'
  to: { kind: 'file'; file: string } | { kind: 'shared'; stable: string; target?: SharedTarget }
}

type Module = { file: string; stable: boolean; owners: Unit[]; code: string; refs: Ref[] }

/** `name-[hash].js`, as Rolldown and Mariner name content-hashed modules (8 base64url characters) */
const HASHED_NAME = /^(.*)-[\w-]{8}\.js$/

const posix = path.posix
const sortKeys = <T>(record: Record<string, T>) =>
  Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b)))
const exists = (file: string) => fs.existsSync(file)

/** The apps and shared packages of a dist dir, with their manifests (and with `releases`, the releases it keeps) */
const readUnits = (distRoot: string, releases = false, ownPins: string[] = []): Unit[] => {
  const units: Unit[] = []
  if (!fs.existsSync(distRoot)) return units
  for (const entry of entriesIn(distRoot)) {
    if (!entry.isDirectory() || entry.name === FILES.sharedDir || entry.name === FILES.releasesDir) continue
    const manifestFile = path.join(distRoot, entry.name, FILES.manifest)
    const manifest = readJsonSync<AppManifest>(manifestFile)
    if (!manifest?.name || !manifest.entry) continue // not an app dir
    // A release live with the shared packages of its build (`sail rollback --with-shared`): left as it is
    if (manifest.ownPins) {
      ownPins.push(manifest.name)
      continue
    }
    const dir = entry.name
    const stable = `${dir}/${manifest.pointer ?? manifest.entry}`
    units.push({
      kind: 'app',
      name: manifest.name,
      dir,
      manifestFile,
      manifest,
      hashed: linkedFiles(manifest)
        .map((file) => posix.normalize(`${dir}/${file}`))
        .filter((file) => file !== stable),
      stable: [stable],
    })
  }
  const sharedDir = path.join(distRoot, FILES.sharedDir)
  for (const manifest of readSharedPackageManifests(sharedDir)) {
    const name = `${manifest.name}@${manifest.line}`
    const dir = `${FILES.sharedDir}/${name}`
    const pointers = Object.keys(manifest.entries).map(
      (specifier) => `${FILES.sharedDir}/${sharedPointerPath(manifest.name, manifest.line, subpathOf(specifier))}`,
    )
    units.push({
      kind: 'shared',
      name,
      dir,
      manifestFile: path.join(distRoot, dir, FILES.sharedPackageManifest),
      manifest,
      hashed: manifest.files.filter((file) => file.endsWith('.js')).map((file) => `${FILES.sharedDir}/${file}`),
      stable: pointers.filter((file) => exists(path.join(distRoot, file))),
    })
  }
  if (releases) units.push(...readReleaseUnits(distRoot))
  return units.sort((a, b) => a.dir.localeCompare(b.dir) || a.name.localeCompare(b.name))
}

/**
 * An app's modules the link step reads: the JavaScript of its `files`, the server module (`ssr`) aside, which imports
 * no shared package (everything is in it) and which no page loads
 */
const linkedFiles = (manifest: AppManifest) => {
  const serverOnly = serverOnlyFiles(manifest)
  return manifest.files.filter((file) => file.endsWith('.js') && !serverOnly.includes(file))
}

/** Each release the dist dir keeps: its modules are the app dir's files its record lists (the entry among them) */
const readReleaseUnits = (distRoot: string): Unit[] =>
  [...readRecords(distRoot).values()].flat().map((record) => {
    const dir = record.app
    return {
      kind: 'release' as const,
      name: `${record.app}@${record.id}`,
      dir,
      manifestFile: recordFile(distRoot, record.app, record.id),
      manifest: record.manifest,
      hashed: [...new Set([record.manifest.entry, ...linkedFiles(record.manifest)])]
        .filter((file) => file.endsWith('.js'))
        .map((file) => posix.normalize(`${dir}/${file}`)),
      stable: [],
      record,
    }
  })

const subpathOf = (specifier: string) => parseSpecifier(specifier)?.subpath ?? ''

/** The mode each unit of a dist dir records (`links` in its manifest; none: `pointer`, as before linking existed) */
export const linkModes = (distRoot: string) => {
  const modes: Record<LinkMode, string[]> = { pinned: [], pointer: [] }
  for (const unit of readUnits(distRoot)) modes[unit.manifest.links ?? 'pointer'].push(unit.name)
  modes.pinned.sort()
  modes.pointer.sort()
  return modes
}

/** The URL text names from a module: root-relative and relative URLs; null for anything else (bare, full URLs) */
const resolveText = (moduleUrl: string, text: string): Pick<Ref, 'url' | 'style'> | null => {
  if (text.includes('?') || text.includes('#')) return null
  if (text.startsWith('/') && !text.startsWith('//')) return { url: posix.normalize(text), style: 'root' }
  if (text.startsWith('./') || text.startsWith('../')) {
    return { url: posix.join(posix.dirname(moduleUrl), text), style: 'relative' }
  }
  return null
}

/** `url` as the module writes it: root-relative, or relative to the module (`./x.js`, `../y/z.js`) */
const textFor = (style: Ref['style'], moduleUrl: string, url: string) => {
  if (style === 'root') return url
  const relative = posix.relative(posix.dirname(moduleUrl), url)
  return relative.startsWith('.') ? relative : `./${relative}`
}

const withoutSourceMap = (code: string) => code.replace(SOURCEMAP_COMMENT, '')

/** The content-hashed name of a module whose code changed: `name-[hash].js`, in its directory */
const hashedFileName = (file: string, hash: string) => {
  const name = posix.basename(file)
  const stem = HASHED_NAME.exec(name)?.[1] ?? name.replace(/\.js$/, '')
  return posix.join(posix.dirname(file), `${stem}-${hash}.js`)
}

/** The code of a renamed module points its sourcemap comment at the renamed map (an inline map stays) */
const renameSourceMap = (code: string, file: string) =>
  SOURCEMAP_COMMENT.test(code) && !inlineSourceMap(code)
    ? code.replace(SOURCEMAP_COMMENT, `\n//# sourceMappingURL=${posix.basename(file)}.map\n`)
    : code

/**
 * The link step, over a whole dist dir (`dist/{rootBase}`): every app's modules (`navigator.js`, chunks,
 * a shared fleet's `chunks/`) and every shared package's modules import the shared packages by URL. In
 * the `pinned` mode (the default), each of those imports is rewritten to name the package's content-hashed
 * module, so no pointer is on any import chain; in the `pointer` mode (`--import-map`), each is rewritten
 * back to the package's stable pointer. Imports of other apps (`/{app}/navigator.js`) are never rewritten.
 *
 * Built code is parsed (Rolldown's parser) to find the import specifiers: static imports, re-exports and
 * `import()` of a string or a template literal without substitutions. Every other string is left alone,
 * except the file names Vite's preload helper lists, which follow a module the link renamed.
 *
 * A module whose content changes gets a new content hash, so modules are linked in dependency order (a
 * module after the ones it imports), renamed (`name-[hash].js`), and their manifests (`entry`, `files`,
 * `integrity`, `pins`, `links`), pointers and the shared index are updated; the files they replace stay (a
 * page loaded before may import them; `sail link --prune` removes them). `navigator.js` keeps its name.
 * Modules that import each other within one build are hashed together; shared packages that import each
 * other keep the pointer URL on those imports (a cycle).
 *
 * The releases the dir keeps (`_releases/{app}/{id}/release.json`) are linked with it: their modules are in
 * the app dirs, so an earlier release a page is given loads the same shared modules as the live apps, and
 * its record and its prerendered HTML follow what the link renamed.
 *
 * Each manifest records what its modules pin (`pins`: stable URL → hashed URL), so a later link finds a
 * pinned import again after its target was rebuilt. Linking a linked dir changes nothing.
 */
export const linkDist = async (options: LinkOptions): Promise<LinkResult> => {
  const mode = options.mode ?? 'pinned'
  const parser = await loadParser()
  const distRoot = options.distRoot
  const base = urlBase(options.rootBase)
  const sharedBase = `${base}/${FILES.sharedDir}/`
  const urlOf = (file: string) => `${base}/${file}`
  /** The file of the dist dir a root-relative URL names; undefined when it is not under the base */
  const fileOfUrl = (url: string) => (url.startsWith(`${base}/`) ? url.slice(base.length + 1) : undefined)

  const ownPins: string[] = []
  const units = readUnits(distRoot, true, ownPins)
  const apps = units.filter((unit) => unit.kind === 'app')
  const packages = units.filter((unit) => unit.kind === 'shared')
  const releases = units.filter((unit) => unit.kind === 'release')
  // A module only releases list (an app's earlier code) is linked with the dir, but what it lacks is no
  // problem of the dir's: `sail doctor` and `sail rollback` check a release's own files
  const releaseOnly = (module: Module) => module.owners.every((owner) => owner.kind === 'release')

  // What a `_shared` URL stands for: its stable URL (a pointer, or the identity of the entry when there is
  // no pointer file), the entry's current hashed URL, and what earlier links pinned
  const sharedByStable = new Map<string, SharedTarget>()
  const stableOfUrl = new Map<string, string>()
  for (const unit of packages) {
    const manifest = unit.manifest as SharedPackageManifest
    for (const [specifier, entry] of Object.entries(manifest.entries)) {
      const pointerFile = `${FILES.sharedDir}/${sharedPointerPath(manifest.name, manifest.line, subpathOf(specifier))}`
      const target: SharedTarget = {
        unit,
        specifier,
        stable: urlOf(pointerFile),
        pointerFile,
        entry: `${FILES.sharedDir}/${entry}`,
      }
      sharedByStable.set(target.stable, target)
      stableOfUrl.set(urlOf(target.entry), target.stable)
    }
  }
  for (const unit of units) {
    for (const [stable, hashed] of Object.entries(unit.manifest.pins ?? {})) {
      if (!stableOfUrl.has(hashed)) stableOfUrl.set(hashed, stable)
    }
  }

  // Every module, with the units that list it (a shared fleet's chunk belongs to several apps). Pinned,
  // the pointers of `_shared/` are no modules to link: each is removed, or written anew for a cycle (in a
  // merged dir, one may name a module another build's manifest replaced)
  const modules = new Map<string, Module>()
  const missingFiles: string[] = []
  const missingFileOwners: Record<string, string[]> = {}
  for (const unit of units) {
    const stableFiles = mode === 'pinned' && unit.kind === 'shared' ? [] : unit.stable
    for (const [files, stable] of [
      [unit.hashed, false],
      [stableFiles, true],
    ] as const) {
      for (const file of files) {
        const known = modules.get(file)
        if (known) {
          if (!known.owners.includes(unit)) known.owners.push(unit)
        } else if (exists(path.join(distRoot, file))) {
          modules.set(file, { file, stable, owners: [unit], code: '', refs: [] })
        } else if (unit.kind !== 'release') {
          if (!missingFiles.includes(file)) missingFiles.push(file)
          missingFileOwners[file] = [...new Set([...(missingFileOwners[file] ?? []), unit.name])].sort()
        }
      }
    }
  }
  await Promise.all(
    [...modules.values()].map(async (module) => {
      module.code = await fsp.readFile(path.join(distRoot, module.file), 'utf8')
    }),
  )
  const hashedByUrl = new Map(
    [...modules.values()].filter((module) => !module.stable).map((module) => [urlOf(module.file), module.file]),
  )

  // Root-relative imports outside the base (code built for another root base): they stay as they are, and
  // so do the pins that name them
  const outsideBase: Record<string, string[]> = {}
  const outsideOf = new Map<Unit, Set<string>>()
  const importedBy = (record: Record<string, string[]>, key: string, module: Module) => {
    const importers = (record[key] ??= [])
    for (const owner of module.owners) {
      if (owner.kind !== 'release' && !importers.includes(owner.name)) importers.push(owner.name)
    }
  }

  // What each module's import specifiers (and the file names its strings list) point at
  const classify = (module: Module, ref: SpecifierRef, literal: boolean): Ref | null => {
    const resolved = resolveText(urlOf(module.file), ref.value)
    if (!resolved) return null
    const { url } = resolved
    if (fileOfUrl(url) === undefined) {
      if (literal) return null
      if (!releaseOnly(module)) importedBy(outsideBase, url, module)
      for (const owner of module.owners) outsideOf.set(owner, (outsideOf.get(owner) ?? new Set()).add(url))
      return null
    }
    const stable = literal ? undefined : sharedByStable.has(url) ? url : stableOfUrl.get(url)
    if (stable !== undefined) {
      const target = sharedByStable.get(stable)
      // A package's own modules import each other by file (its pointer re-exports its entry)
      if (!target || !module.owners.includes(target.unit)) {
        return { ...ref, ...resolved, literal, to: { kind: 'shared', stable, target } }
      }
    }
    const file = hashedByUrl.get(url)
    if (file !== undefined && file !== module.file) return { ...ref, ...resolved, literal, to: { kind: 'file', file } }
    if (!literal && url.startsWith(sharedBase) && url.endsWith('.js')) {
      return { ...ref, ...resolved, literal, to: { kind: 'shared', stable: url } }
    }
    return null
  }

  for (const module of modules.values()) {
    const imports = importSpecifiers(parser, module.file, module.code)
    module.refs = imports.map((ref) => classify(module, ref, false)).filter((ref): ref is Ref => ref !== null)
    // Strings naming a module of the same build: only worth parsing for when the code has such a name
    const names = new Set(
      module.owners.flatMap((owner) => owner.hashed).filter((file) => file !== module.file && modules.has(file)),
    )
    if (![...names].some((file) => module.code.includes(posix.basename(file)))) continue
    const taken = new Set(imports.map((ref) => ref.start))
    for (const literal of stringLiterals(parser, module.file, module.code)) {
      if (taken.has(literal.start)) continue
      const ref = classify(module, literal, true)
      if (ref?.to.kind === 'file') module.refs.push(ref)
    }
    module.refs.sort((a, b) => a.start - b.start)
  }

  // Dependencies: a module waits for the modules whose final name it writes
  const pinTarget = (ref: Ref) =>
    mode === 'pinned' && ref.to.kind === 'shared' && ref.to.target && modules.has(ref.to.target.entry)
      ? ref.to.target.entry
      : undefined
  const edges = (kept: Set<Ref>) => (file: string) => {
    const targets: string[] = []
    for (const ref of modules.get(file)!.refs) {
      if (ref.to.kind === 'file') targets.push(ref.to.file)
      else if (!kept.has(ref)) {
        const target = pinTarget(ref)
        if (target) targets.push(target)
      }
    }
    return targets
  }

  // A pinned import on a cycle cannot name a hash that depends on its own: it keeps the pointer URL
  const kept = new Set<Ref>()
  const cycles: string[][] = []
  const componentOf = new Map<string, number>()
  stronglyConnected(modules.keys(), edges(kept)).forEach((component, i) => {
    for (const file of component) componentOf.set(file, i)
  })
  const cycleUnits = new Map<number, Set<string>>()
  for (const module of modules.values()) {
    for (const ref of module.refs) {
      const target = pinTarget(ref)
      if (target === undefined || componentOf.get(target) !== componentOf.get(module.file)) continue
      kept.add(ref)
      const component = componentOf.get(module.file)!
      if (!cycleUnits.has(component)) cycleUnits.set(component, new Set())
      for (const owner of module.owners) cycleUnits.get(component)!.add(owner.name)
      if (ref.to.kind === 'shared' && ref.to.target) cycleUnits.get(component)!.add(ref.to.target.unit.name)
    }
  }
  for (const names of cycleUnits.values()) cycles.push([...names].sort())

  // Link: each component after the ones it imports
  const finalName = new Map<string, string>()
  const finalCode = new Map<string, string>()
  const nameOf = (file: string) => finalName.get(file) ?? file
  const finalEdits = new Map<string, Edit[]>()
  /** The module's code with its imports naming `fileName`'s files, and the edits that made it */
  const rewriteWithEdits = (module: Module, fileName: (file: string) => string) => {
    let code = module.code
    const edits: Edit[] = []
    const moduleUrl = urlOf(module.file)
    for (let i = module.refs.length - 1; i >= 0; i--) {
      const ref = module.refs[i]
      let url: string
      if (ref.to.kind === 'file') url = urlOf(fileName(ref.to.file))
      else {
        const target = kept.has(ref) ? undefined : pinTarget(ref)
        // A release's import of a package the dir no longer has stays as it is (its file may still be there)
        if (target === undefined && !ref.to.target && releaseOnly(module)) continue
        url = target === undefined ? ref.to.stable : urlOf(fileName(target))
      }
      if (url === ref.url) continue
      const text = textFor(ref.style, moduleUrl, url)
      code = code.slice(0, ref.start) + text + code.slice(ref.end)
      edits.push({ start: ref.start, end: ref.end, text })
    }
    return { code, edits }
  }
  const rewrite = (module: Module, fileName: (file: string) => string) => rewriteWithEdits(module, fileName).code
  /** The module's final code (its sourcemap comment naming its final file), and the edits for its map */
  const finish = (module: Module, file: string) => {
    const { code, edits } = rewriteWithEdits(module, nameOf)
    const named = file === module.file ? code : renameSourceMap(code, file)
    // An inline map changes with the code, before the integrity is taken (the hash leaves the map out)
    finalCode.set(module.file, relinkInlineSourceMap(named, module.code, edits))
    finalEdits.set(module.file, edits)
  }

  for (const component of stronglyConnected(modules.keys(), edges(kept))) {
    const members = component.map((file) => modules.get(file)!)
    const inComponent = new Set(component)
    // One module (it cannot import itself: a module's own file is never one of its references)
    if (members.length === 1) {
      const [module] = members
      const code = rewrite(module, nameOf)
      if (code === module.code) continue
      const file = module.stable ? module.file : hashedFileName(module.file, contentHash(withoutSourceMap(code)))
      finalName.set(module.file, file)
      finish(module, file)
      continue
    }
    // Modules of one build that import each other: unchanged unless what they import from outside changed
    const outside = (file: string) => (inComponent.has(file) ? file : nameOf(file))
    if (members.every((module) => rewrite(module, outside) === module.code)) continue
    // Hashed together: each name from the component's code with the names inside it left out
    const placeholder = (file: string) =>
      inComponent.has(file) && !modules.get(file)!.stable ? hashedFileName(file, '\0'.repeat(8)) : nameOf(file)
    const neutral = members.map((module) => withoutSourceMap(rewrite(module, placeholder)))
    const componentHash = contentHash([...neutral].sort().join('\0'))
    members.forEach((module, i) => {
      if (!module.stable) {
        finalName.set(module.file, hashedFileName(module.file, contentHash(`${componentHash}\0${neutral[i]}`)))
      }
    })
    for (const module of members) {
      const file = nameOf(module.file)
      if (rewrite(module, nameOf) !== module.code || file !== module.file) finish(module, file)
    }
  }

  // What each unit pins, and what the code imports that the dist dir does not have
  const pins = new Map<Unit, Record<string, string>>(units.map((unit) => [unit, {}]))
  const missingShared: Record<string, string[]> = {}
  const neededPointers = new Map<string, SharedTarget>()
  let pinned = 0
  for (const module of modules.values()) {
    for (const ref of module.refs) {
      if (ref.to.kind !== 'shared') continue
      const target = pinTarget(ref)
      if (target !== undefined && !kept.has(ref)) {
        if (!releaseOnly(module)) pinned++
        for (const owner of module.owners) pins.get(owner)![ref.to.stable] = urlOf(nameOf(target))
      } else if (
        ref.to.target &&
        modules.has(ref.to.target.entry) &&
        (mode === 'pinned' || exists(path.join(distRoot, ref.to.target.pointerFile)))
      ) {
        // Pinned: a cycle keeps this import on the pointer, which must then exist
        if (mode === 'pinned') neededPointers.set(ref.to.target.pointerFile, ref.to.target)
      } else if (!releaseOnly(module)) {
        const file = fileOfUrl(ref.to.stable)
        if (file === undefined) importedBy(outsideBase, ref.to.stable, module)
        else importedBy(missingShared, missingSharedKey(file, packages), module)
      }
    }
  }

  // Pointers of `_shared/`: pinned, only the ones a kept import needs; with pointers, the ones built
  const pointerCode = new Map<string, string>()
  const pointersRemoved: string[] = []
  if (mode === 'pinned') {
    for (const [pointerFile, target] of neededPointers) {
      const entry = nameOf(target.entry)
      const code = createPointerSource(
        posix.basename(entry),
        hasDefaultExport(parser, entry, finalCode.get(target.entry) ?? modules.get(target.entry)!.code)
          ? ['default']
          : [],
      )
      const current = await fsp.readFile(path.join(distRoot, pointerFile), 'utf8').catch(() => undefined)
      if (current !== code) pointerCode.set(pointerFile, code)
    }
    for (const unit of packages) {
      for (const file of unit.stable) if (!neededPointers.has(file)) pointersRemoved.push(file)
    }
  }

  // Manifests: entry, files and integrity follow renamed modules; links and pins say how they link
  const relativeTo = (dir: string, file: string) => posix.relative(dir, file)
  const remap = (dir: string, files: string[]) =>
    files.map((file) => relativeTo(dir, nameOf(posix.normalize(`${dir}/${file}`))))
  const remapIntegrity = (dir: string, integrity: Record<string, string>) =>
    Object.fromEntries(
      Object.entries(integrity).map(([key, value]) => {
        const file = posix.normalize(`${dir}/${key}`)
        const code = finalCode.get(file)
        return [relativeTo(dir, nameOf(file)), code === undefined ? value : subresourceIntegrity(code)]
      }),
    )
  /** What the unit's code pins now, and the pins of its imports outside the base, kept as they were */
  const pinsOf = (unit: Unit) => {
    const outside = outsideOf.get(unit)
    const kept = Object.entries(unit.manifest.pins ?? {}).filter(([, hashed]) => outside?.has(hashed))
    return { ...Object.fromEntries(kept), ...pins.get(unit)! }
  }
  const manifests = new Map<Unit, AppManifest | SharedPackageManifest>()
  for (const unit of units) {
    if (unit.kind !== 'shared') {
      const manifest = unit.manifest as AppManifest
      manifests.set(unit, {
        ...manifest,
        entry: relativeTo(unit.dir, nameOf(posix.normalize(`${unit.dir}/${manifest.entry}`))),
        files: remap(unit.dir, manifest.files),
        integrity: remapIntegrity(unit.dir, manifest.integrity),
        links: mode,
        pins: sortKeys(pinsOf(unit)),
      })
    } else {
      const manifest = unit.manifest as SharedPackageManifest
      const sharedDir = FILES.sharedDir
      const pointers =
        mode === 'pinned'
          ? Object.fromEntries(
              Object.keys(manifest.entries)
                .map((specifier) => [specifier, sharedPointerPath(manifest.name, manifest.line, subpathOf(specifier))])
                .filter(([, pointer]) => neededPointers.has(`${sharedDir}/${pointer}`)),
            )
          : manifest.pointers
      manifests.set(unit, {
        ...manifest,
        pointers,
        entries: Object.fromEntries(
          Object.entries(manifest.entries).map(([specifier, entry]) => [
            specifier,
            relativeTo(sharedDir, nameOf(`${sharedDir}/${entry}`)),
          ]),
        ),
        links: mode,
        files: remap(sharedDir, manifest.files).sort(),
        integrity: remapIntegrity(sharedDir, manifest.integrity),
        pins: sortKeys(pinsOf(unit)),
      })
    }
  }

  const appManifests = apps.map((unit) => manifests.get(unit) as AppManifest)
  const appNames = new Set(appManifests.map((manifest) => manifest.name))
  const missingNavigators: Record<string, string[]> = {}
  for (const manifest of appManifests) {
    for (const navigator of manifest.navigators ?? []) {
      if (!appNames.has(navigator)) (missingNavigators[navigator] ??= []).push(manifest.name)
    }
  }
  const sharedIndex: SharedManifest = {
    version: 1,
    packages: packages.map((unit) => unit.manifest as SharedPackageManifest),
    files: [],
    integrity: {},
  }
  // The names-only importmap.js is a linked dir's own (its caller writes it again)
  const importMapFiles = fullImportMapFiles(distRoot)
  const removedImportMap = mode === 'pinned' && importMapFiles.length > 0
  const renamed = Object.fromEntries(
    [...finalName].filter(([file, final]) => file !== final).sort(([a], [b]) => a.localeCompare(b)),
  )

  const result: LinkResult = {
    mode,
    apps: apps.map((unit) => unit.name).sort(),
    ownPins: ownPins.sort(),
    packages: packages.map((unit) => unit.name).sort(),
    pinned,
    changed: [...new Set([...finalCode.keys(), ...pointerCode.keys()])].sort(),
    renamed,
    cycles: cycles.sort((a, b) => a.join().localeCompare(b.join())),
    missingNavigators,
    missingShared,
    outsideBase: sortKeys(outsideBase),
    base: `${base}/`,
    rangeMismatches: findRangeMismatches(appManifests, sharedIndex),
    missingFiles: missingFiles.sort(),
    missingFileOwners: sortKeys(missingFileOwners),
    pointersWritten: [...pointerCode.keys()].sort(),
    pointersRemoved: pointersRemoved.sort(),
    removedImportMap,
    releases: releases.map((unit) => unit.name).sort(),
  }
  if (options.dryRun) return result

  // Write: the new modules first, then what names them, then remove what they replace
  for (const [file, code] of finalCode) {
    const final = nameOf(file)
    await fsp.writeFile(path.join(distRoot, final), code)
    await relinkSourceMapFile(distRoot, file, final, modules.get(file)!.code, finalEdits.get(file) ?? [])
  }
  for (const [file, code] of pointerCode) await fsp.writeFile(path.join(distRoot, file), code)
  for (const [unit, manifest] of manifests) {
    const text = unit.record ? json({ ...unit.record, manifest }) : json(manifest)
    await writeIfChanged(unit.manifestFile, text)
  }
  await relinkViteManifests(distRoot, apps, nameOf)
  if (packages.length > 0) await indexSharedDir(distRoot)
  for (const file of pointersRemoved) await fsp.rm(path.join(distRoot, file), { force: true })
  if (removedImportMap) for (const file of importMapFiles) await fsp.rm(file, { force: true })
  // A renamed module's old file goes, unless a page may have loaded it (`served`) and it still loads (every
  // shared module it imports is there: not a pointer this link removed, or one a pinned dir never had); then
  // it stays until `sail link --prune` finds nothing needs it
  const finalFiles = new Set(finalName.values())
  const loads = (module: Module) =>
    module.refs.every((ref) => {
      if (ref.literal || ref.to.kind !== 'shared') return true
      const file = fileOfUrl(ref.url)
      return file !== undefined && exists(path.join(distRoot, file))
    })
  for (const file of Object.keys(renamed)) {
    if (finalFiles.has(file) || (options.served?.has(file) && loads(modules.get(file)!))) continue
    await fsp.rm(path.join(distRoot, file), { force: true })
    await fsp.rm(path.join(distRoot, `${file}.map`), { force: true })
  }
  // Prerendered HTML (`sail build --prerender`) names its release's module
  if (Object.keys(renamed).length > 0) await settlePrerendered(distRoot)
  return result
}

/** The key a missing `_shared` module is reported by: its package (`vue@3`), or the entry a package lacks */
const missingSharedKey = (file: string, packages: Unit[]) => {
  const inShared = file.slice(FILES.sharedDir.length + 1)
  const parts = inShared.split('/')
  const key = parts.slice(0, parts[0].startsWith('@') ? 2 : 1).join('/')
  return packages.some((unit) => unit.name === key) ? inShared : key
}

const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n'

/**
 * The import map files an `--import-map` build writes, as the dir has them: `importmap.json`, and an
 * `importmap.js` that is not the names-only map of a linked dir
 */
export const fullImportMapFiles = (distRoot: string) => {
  const files: string[] = []
  const jsonFile = path.join(distRoot, `${FILES.importMap}.json`)
  const script = path.join(distRoot, `${FILES.importMap}.js`)
  if (exists(jsonFile)) files.push(jsonFile)
  if (exists(script) && !isNamesOnlyImportMap(fs.readFileSync(script, 'utf8'))) files.push(script)
  return files
}

const writeIfChanged = async (file: string, text: string) => {
  if ((await fsp.readFile(file, 'utf8').catch(() => null)) !== text) await fsp.writeFile(file, text)
}

/**
 * A rewritten module's sourcemap file (`{file}.map`, named by its comment or hidden): its mappings follow
 * the edits, and it moves with a renamed module (`file` names the module). One that is not JSON moves
 * as it is
 */
const relinkSourceMapFile = async (distRoot: string, from: string, to: string, code: string, edits: Edit[]) => {
  const map = path.join(distRoot, `${from}.map`)
  if (!exists(map)) return
  const source = readJsonSync<RawSourceMap>(map)
  const valid = source && typeof source.mappings === 'string'
  const text = valid ? json(relinkSourceMap(source, code, edits, posix.basename(to))) : await fsp.readFile(map, 'utf8')
  await writeIfChanged(path.join(distRoot, `${to}.map`), text)
}

/** A module with an inline sourcemap (`data:` URL) gets it with mappings that follow the edits */
const relinkInlineSourceMap = (code: string, original: string, edits: Edit[]) => {
  const map = edits.length > 0 ? inlineSourceMap(code) : undefined
  return map && typeof map.mappings === 'string'
    ? withInlineSourceMap(code, relinkSourceMap(map, original, edits))
    : code
}

/** Vite's own `.vite/manifest.json` (an app's, a shared fleet's at the dist dir) names the renamed modules */
const relinkViteManifests = async (distRoot: string, apps: Unit[], nameOf: (file: string) => string) => {
  for (const dir of ['', ...apps.map((unit) => unit.dir)]) {
    const file = path.join(distRoot, dir, '.vite', 'manifest.json')
    const manifest = readJsonSync<Record<string, { file?: string }>>(file)
    if (!manifest) continue
    let changed = false
    for (const chunk of Object.values(manifest)) {
      if (typeof chunk?.file !== 'string') continue
      const from = posix.normalize(dir ? `${dir}/${chunk.file}` : chunk.file)
      const to = nameOf(from)
      if (to === from) continue
      chunk.file = posix.relative(dir, to)
      changed = true
    }
    if (changed) await fsp.writeFile(file, json(manifest))
  }
}

/** Human-readable problems a link has (empty when it links everything): pages would load a module that is not there */
export const linkProblems = (result: LinkResult) => [
  ...Object.entries(result.missingNavigators).map(
    ([navigator, importers]) =>
      `navigator "${navigator}" is imported by ${importers.join(', ')} but is not in the dist dir`,
  ),
  ...Object.entries(result.missingShared).map(
    ([key, importers]) => `shared "${key}" is loaded by ${importers.join(', ')} but is not in the shared dir`,
  ),
  ...Object.entries(result.outsideBase).map(
    ([url, importers]) => `${importers.join(', ')} ${outsideBaseText(url, result.base)}`,
  ),
  ...result.missingFiles.map((file) => `${file} is listed in a manifest but is not in the dist dir`),
]

/**
 * Human-readable warnings: pages work, but an app may run a version it was not built for, a cycle keeps a
 * pointer on an import chain, or an import map a pinned dir no longer matches was removed
 */
export const linkWarnings = (result: LinkResult) => [
  ...result.rangeMismatches.map(rangeMismatchMessage),
  ...result.cycles.map((cycle) => `${cycle.join(', ')} import each other: those imports keep the pointer URL`),
  ...(result.removedImportMap
    ? [
        'replaced the import map an --import-map build left (importmap.json, importmap.js) with the names-only importmap.js: it no longer matched the code',
      ]
    : []),
]
