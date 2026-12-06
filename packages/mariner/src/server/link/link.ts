import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { FILES } from '../../constants'
import { readJsonSync } from '../../utils/json'
import { type AppManifest, contentHash, createPointerSource, subresourceIntegrity } from '../build/navigator-output'
import { parseSpecifier, sharedPointerPath } from '../shared/packages'
import { findRangeMismatches, rangeMismatchMessage, type RangeMismatch } from '../shared/ranges'
import { indexSharedDir, readSharedPackageManifests } from '../shared/shared-dir'
import type { SharedManifest, SharedPackageManifest } from '../shared/types'
import { urlBase } from '../utils/paths'
import { stronglyConnected } from './graph'
import { hasDefaultExport, importSpecifiers, loadParser, stringLiterals, type SpecifierRef } from './specifiers'
import type { LinkMode } from './types'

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
}

export type LinkResult = {
  mode: LinkMode
  /** The apps of the dist dir */
  apps: string[]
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
  /** Apps whose declared range does not accept the shared version */
  rangeMismatches: RangeMismatch[]
  /** Files a manifest lists that are not in the dir, relative to the dist dir */
  missingFiles: string[]
  /** Pointers written into `_shared/` (pinned: for an import a cycle keeps on its pointer), relative to the dist dir */
  pointersWritten: string[]
  /** Pointers removed from `_shared/` (pinned: nothing imports them), relative to the dist dir */
  pointersRemoved: string[]
  /** Pinned: `importmap.json`/`importmap.js` were removed (an `--import-map` build left them; they no longer match) */
  removedImportMap: boolean
}

/** An app (`{app}/`) or a shared package (`_shared/{name}@{line}/`) of the dist dir */
type Unit = {
  kind: 'app' | 'shared'
  /** `app1`, or `vue@3` */
  name: string
  /** Its directory, relative to the dist dir */
  dir: string
  manifestFile: string
  manifest: AppManifest | SharedPackageManifest
  /** Its content-hashed JavaScript modules (a shared fleet's chunks too), relative to the dist dir */
  hashed: string[]
  /** Its stable modules: `navigator.js` (the code, or a pointer), the pointers in `_shared/` */
  stable: string[]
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

const SOURCEMAP_COMMENT = /\n?\/\/# sourceMappingURL=[^\n]*\s*$/
/** `name-[hash].js`, as Rolldown and Mariner name content-hashed modules (8 base64url characters) */
const HASHED_NAME = /^(.*)-[\w-]{8}\.js$/

const posix = path.posix
const sortKeys = <T>(record: Record<string, T>) =>
  Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b)))
const exists = (file: string) => fs.existsSync(file)

/** The apps and shared packages of a dist dir, with their manifests */
const readUnits = (distRoot: string): Unit[] => {
  const units: Unit[] = []
  if (!fs.existsSync(distRoot)) return units
  for (const entry of fs.readdirSync(distRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === FILES.sharedDir) continue
    const manifestFile = path.join(distRoot, entry.name, FILES.manifest)
    const manifest = readJsonSync<AppManifest>(manifestFile)
    if (!manifest?.name || !manifest.entry) continue // not an app dir
    const dir = entry.name
    const stable = `${dir}/${manifest.pointer ?? manifest.entry}`
    units.push({
      kind: 'app',
      name: manifest.name,
      dir,
      manifestFile,
      manifest,
      hashed: manifest.files
        .filter((file) => file.endsWith('.js'))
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
  return units.sort((a, b) => a.dir.localeCompare(b.dir))
}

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

/** The code of a renamed module points its sourcemap comment at the renamed map */
const renameSourceMap = (code: string, file: string) =>
  SOURCEMAP_COMMENT.test(code)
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
 * `integrity`, `pins`, `links`), pointers and the shared index are updated; the files they replace are
 * removed. `navigator.js` keeps its name. Modules that import each other within one build are hashed
 * together; shared packages that import each other keep the pointer URL on those imports (a cycle).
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
  const fileOfUrl = (url: string) => url.slice(base.length + 1)

  const units = readUnits(distRoot)
  const apps = units.filter((unit) => unit.kind === 'app')
  const packages = units.filter((unit) => unit.kind === 'shared')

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
        } else if (!missingFiles.includes(file)) {
          missingFiles.push(file)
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

  // What each module's import specifiers (and the file names its strings list) point at
  const classify = (module: Module, ref: SpecifierRef, literal: boolean): Ref | null => {
    const resolved = resolveText(urlOf(module.file), ref.value)
    if (!resolved) return null
    const { url } = resolved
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
  const rewrite = (module: Module, fileName: (file: string) => string) => {
    let code = module.code
    const moduleUrl = urlOf(module.file)
    for (let i = module.refs.length - 1; i >= 0; i--) {
      const ref = module.refs[i]
      let url: string
      if (ref.to.kind === 'file') url = urlOf(fileName(ref.to.file))
      else {
        const target = kept.has(ref) ? undefined : pinTarget(ref)
        url = target === undefined ? ref.to.stable : urlOf(fileName(target))
      }
      if (url === ref.url) continue
      code = code.slice(0, ref.start) + textFor(ref.style, moduleUrl, url) + code.slice(ref.end)
    }
    return code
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
      finalCode.set(module.file, file === module.file ? code : renameSourceMap(code, file))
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
      const code = rewrite(module, nameOf)
      if (code !== module.code || file !== module.file) {
        finalCode.set(module.file, file === module.file ? code : renameSourceMap(code, file))
      }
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
        pinned++
        for (const owner of module.owners) pins.get(owner)![ref.to.stable] = urlOf(nameOf(target))
      } else if (
        ref.to.target &&
        modules.has(ref.to.target.entry) &&
        (mode === 'pinned' || exists(path.join(distRoot, ref.to.target.pointerFile)))
      ) {
        // Pinned: a cycle keeps this import on the pointer, which must then exist
        if (mode === 'pinned') neededPointers.set(ref.to.target.pointerFile, ref.to.target)
      } else {
        const key = missingSharedKey(fileOfUrl(ref.to.stable), packages)
        const importers = (missingShared[key] ??= [])
        for (const owner of module.owners) if (!importers.includes(owner.name)) importers.push(owner.name)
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
  const manifests = new Map<Unit, AppManifest | SharedPackageManifest>()
  for (const unit of units) {
    if (unit.kind === 'app') {
      const manifest = unit.manifest as AppManifest
      manifests.set(unit, {
        ...manifest,
        entry: relativeTo(unit.dir, nameOf(posix.normalize(`${unit.dir}/${manifest.entry}`))),
        files: remap(unit.dir, manifest.files),
        integrity: remapIntegrity(unit.dir, manifest.integrity),
        links: mode,
        pins: sortKeys(pins.get(unit)!),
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
        pins: sortKeys(pins.get(unit)!),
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
  const importMapFiles = ['json', 'js'].map((extension) => path.join(distRoot, `${FILES.importMap}.${extension}`))
  const removedImportMap = mode === 'pinned' && importMapFiles.some(exists)
  const renamed = Object.fromEntries(
    [...finalName].filter(([file, final]) => file !== final).sort(([a], [b]) => a.localeCompare(b)),
  )

  const result: LinkResult = {
    mode,
    apps: apps.map((unit) => unit.name).sort(),
    packages: packages.map((unit) => unit.name).sort(),
    pinned,
    changed: [...new Set([...finalCode.keys(), ...pointerCode.keys()])].sort(),
    renamed,
    cycles: cycles.sort((a, b) => a.join().localeCompare(b.join())),
    missingNavigators,
    missingShared,
    rangeMismatches: findRangeMismatches(appManifests, sharedIndex),
    missingFiles: missingFiles.sort(),
    pointersWritten: [...pointerCode.keys()].sort(),
    pointersRemoved: pointersRemoved.sort(),
    removedImportMap,
  }
  if (options.dryRun) return result

  // Write: the new modules first, then what names them, then remove what they replace
  for (const [file, code] of finalCode) {
    const final = nameOf(file)
    await fsp.writeFile(path.join(distRoot, final), code)
    if (final !== file) await moveSourceMap(distRoot, file, final)
  }
  for (const [file, code] of pointerCode) await fsp.writeFile(path.join(distRoot, file), code)
  for (const [unit, manifest] of manifests) await writeIfChanged(unit.manifestFile, json(manifest))
  await relinkViteManifests(distRoot, apps, nameOf)
  if (packages.length > 0) await indexSharedDir(distRoot)
  const finalFiles = new Set(finalName.values())
  for (const file of Object.keys(renamed)) {
    if (!finalFiles.has(file)) await fsp.rm(path.join(distRoot, file), { force: true })
  }
  for (const file of pointersRemoved) await fsp.rm(path.join(distRoot, file), { force: true })
  if (removedImportMap) for (const file of importMapFiles) await fsp.rm(file, { force: true })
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

const writeIfChanged = async (file: string, text: string) => {
  if ((await fsp.readFile(file, 'utf8').catch(() => null)) !== text) await fsp.writeFile(file, text)
}

/** A renamed module's sourcemap moves with it (`file` names the module) */
const moveSourceMap = async (distRoot: string, from: string, to: string) => {
  const map = path.join(distRoot, `${from}.map`)
  if (!exists(map)) return
  const source = readJsonSync<Record<string, unknown>>(map)
  const text = source ? json({ ...source, file: posix.basename(to) }) : await fsp.readFile(map, 'utf8')
  await fsp.writeFile(path.join(distRoot, `${to}.map`), text)
  await fsp.rm(map, { force: true })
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
    ? ['removed importmap.json and importmap.js, left by an --import-map build: they no longer match the code']
    : []),
]
