import fsp from 'node:fs/promises'
import path from 'node:path'
import { FILES } from '../../constants'
import { readJsonSync } from '../../utils/json'
import { findRangeMismatches, rangeMismatchMessage, type RangeMismatch } from '../shared/ranges'
import { readAppManifests } from '../shared/shared-dir'
import type { SharedManifest } from '../shared/types'
import { urlBase } from '../utils/paths'

/**
 * The optional import map. Built apps never need it: they import each other and shared
 * dependencies by URL (`/app1/navigator.js`, `/_shared/vue@3/index.js`). A page that adds the map
 * gets every stable URL mapped straight to its content-hashed module (one request less per
 * module, and the map alone decides which build a page runs: rollback, canary), integrity checks
 * for every module, and `navigator:<name>` names for its own imports.
 */
export type ImportMap = {
  imports: Record<string, string>
  integrity: Record<string, string>
}

export type ImportMapOptions = {
  /** `dist/{rootBase}` */
  distRoot: string
  rootBase?: string
  /**
   * Origin the files are served from (`https://cdn.example.com`). Without it the map's URLs are
   * root-relative, so it only works on pages served from the same origin as the files.
   */
  publicUrl?: string
  /** Also map `navigator:<name>` to each app's module, for host pages. Default true. */
  navigatorNames?: boolean
}

export type ImportMapResult = {
  map: ImportMap
  /** Apps in the map */
  apps: string[]
  /** Navigators an app imports that the dist dir does not have → the apps importing them */
  missingNavigators: Record<string, string[]>
  /** Shared packages an app loads that the shared dir does not have (`vue@3`) → the apps loading them */
  missingShared: Record<string, string[]>
  /** Apps that load a shared build their declared range does not accept */
  rangeMismatches: RangeMismatch[]
}

/** The origin of `--public-url`; paths belong in `--rootBase`, as apps import each other by root-relative URL */
export const normalizePublicUrl = (publicUrl: string | undefined) => {
  if (!publicUrl) return ''
  let url: URL
  try {
    url = new URL(publicUrl)
  } catch {
    throw new Error(`--public-url must be an absolute URL such as https://cdn.example.com (got "${publicUrl}")`)
  }
  if (url.pathname !== '/' || url.search || url.hash) {
    throw new Error(
      `--public-url is an origin such as https://cdn.example.com; put a path in --rootBase (got "${publicUrl}")`,
    )
  }
  return url.origin
}

const sortKeys = (record: Record<string, string>) =>
  Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b)))

/** Composes the import map from the app manifests and the shared manifest in `distRoot` */
export const composeImportMap = (options: ImportMapOptions): ImportMapResult => {
  const origin = normalizePublicUrl(options.publicUrl)
  const rootBasePath = urlBase(options.rootBase)
  /** URL of a file listed relative to a dir of distRoot (`../chunks/x.js` from an app dir included) */
  const url = (dir: string, file: string) => origin + path.posix.normalize(`${rootBasePath}/${dir}/${file}`)

  const manifests = readAppManifests(options.distRoot).filter((manifest) => manifest.entry)
  const shared = readJsonSync<SharedManifest>(path.join(options.distRoot, FILES.sharedDir, FILES.sharedManifest))

  const imports: Record<string, string> = {}
  const integrity: Record<string, string> = {}
  const apps = new Set(manifests.map((manifest) => manifest.name))
  const sharedBuilt = new Set(shared?.packages.map((pkg) => `${pkg.name}@${pkg.line}`))
  const missingNavigators: Record<string, string[]> = {}
  const missingShared: Record<string, string[]> = {}

  for (const manifest of manifests) {
    const entry = url(manifest.name, manifest.entry)
    // Without a pointer (a pinned build), navigator.js is the entry itself: nothing to map
    if (manifest.pointer) imports[url(manifest.name, manifest.pointer)] = entry
    if (options.navigatorNames !== false) imports[`navigator:${manifest.name}`] = entry
    for (const [file, hash] of Object.entries(manifest.integrity)) integrity[url(manifest.name, file)] = hash

    for (const navigator of manifest.navigators) {
      if (!apps.has(navigator)) (missingNavigators[navigator] ??= []).push(manifest.name)
    }
    for (const key of Object.keys(manifest.shared ?? {})) {
      if (!sharedBuilt.has(key)) (missingShared[key] ??= []).push(manifest.name)
    }
  }

  for (const pkg of shared?.packages ?? []) {
    for (const [specifier, pointer] of Object.entries(pkg.pointers)) {
      imports[url(FILES.sharedDir, pointer)] = url(FILES.sharedDir, pkg.entries[specifier])
    }
  }
  for (const [file, hash] of Object.entries(shared?.integrity ?? {})) integrity[url(FILES.sharedDir, file)] = hash

  return {
    map: { imports: sortKeys(imports), integrity: sortKeys(integrity) },
    apps: [...apps],
    missingNavigators,
    missingShared,
    rangeMismatches: findRangeMismatches(manifests, shared),
  }
}

/** A classic script that adds the map to the page it runs in: load it before any module script */
export const createImportMapScript = (map: ImportMap) =>
  [
    '// Generated by Mariner: adds the import map to this page. Load it with a classic (not module)',
    '// script, before any module script: <script src=".../importmap.js"></script>',
    '(function () {',
    "  var script = document.createElement('script')",
    "  script.type = 'importmap'",
    `  script.textContent = ${JSON.stringify(JSON.stringify(map))}`,
    '  var current = document.currentScript',
    '  if (current && current.parentNode) current.after(script)',
    '  else document.head.appendChild(script)',
    '})()',
    '',
  ].join('\n')

/** Writes `importmap.json` and `importmap.js` into distRoot */
export const writeImportMap = async (distRoot: string, map: ImportMap) => {
  await fsp.mkdir(distRoot, { recursive: true })
  await fsp.writeFile(path.join(distRoot, `${FILES.importMap}.json`), JSON.stringify(map, null, 2) + '\n')
  await fsp.writeFile(path.join(distRoot, `${FILES.importMap}.js`), createImportMapScript(map))
}

/** Human-readable problems the result has (empty when the map is complete): the map would break pages */
export const importMapProblems = (result: ImportMapResult) => [
  ...Object.entries(result.missingNavigators).map(
    ([navigator, importers]) =>
      `navigator "${navigator}" is imported by ${importers.join(', ')} but is not in the dist dir`,
  ),
  ...Object.entries(result.missingShared).map(
    ([key, importers]) => `shared "${key}" is loaded by ${importers.join(', ')} but is not in the shared dir`,
  ),
]

/** Human-readable warnings: pages work, but an app may run a version it was not built for */
export const importMapWarnings = (result: ImportMapResult) => result.rangeMismatches.map(rangeMismatchMessage)
