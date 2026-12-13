import fs from 'node:fs'
import path from 'node:path'
import { FILES } from '../../constants'
import type { SharedConfig } from './types'
import { urlBase } from '../utils/paths'

export type PackageSpecifier = {
  /** `vue`, `@vue/shared` */
  name: string
  /** What follows the name: `''` for the package itself, `jsx-runtime` for `react/jsx-runtime` */
  subpath: string
}

const PACKAGE_NAME = /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i
const JS_EXTENSION = /\.(?:m|c)?js$/

/** Splits a bare import specifier into package name and subpath; null for anything else (relative, absolute, URLs, virtual ids) */
export const parseSpecifier = (source: string): PackageSpecifier | null => {
  if (!source || source.startsWith('.') || source.startsWith('/') || source.startsWith('\0')) return null
  if (/^[a-z][a-z0-9+.-]*:/i.test(source)) return null // node:fs, https://, virtual:x, navigator:x
  const parts = source.split('/')
  const nameParts = source.startsWith('@') ? 2 : 1
  const name = parts.slice(0, nameParts).join('/')
  if (!PACKAGE_NAME.test(name)) return null
  return { name, subpath: parts.slice(nameParts).join('/') }
}

/**
 * Versions that may share one URL, by semver: same major, or below 1.0 same minor (`0.4`),
 * or below 0.1 the exact patch (`0.0.3`).
 */
export const compatibilityLine = (version: string) => {
  const [major = '0', minor = '0', patch = '0'] = version.split(/[.+-]/)
  if (major !== '0') return major
  if (minor !== '0') return `0.${minor}`
  return `0.0.${patch}`
}

const parseVersion = (version: string) => {
  const [core, prerelease = ''] = version.split('+')[0].split(/-(.*)/s)
  return { numbers: core.split('.').map((n) => Number(n) || 0), prerelease }
}

/** Orders versions by semver precedence (enough of it to pick the highest installed version) */
export const compareVersions = (a: string, b: string) => {
  const va = parseVersion(a)
  const vb = parseVersion(b)
  for (let i = 0; i < 3; i++) {
    const diff = (va.numbers[i] ?? 0) - (vb.numbers[i] ?? 0)
    if (diff !== 0) return Math.sign(diff)
  }
  if (va.prerelease === vb.prerelease) return 0
  if (!va.prerelease) return 1 // a release outranks its prereleases
  if (!vb.prerelease) return -1
  return va.prerelease.localeCompare(vb.prerelease, 'en', { numeric: true })
}

/** Whether the subpath is a JavaScript module (and not CSS, JSON, an image, …) */
export const isModuleSubpath = (subpath: string) => !subpath || !path.extname(subpath) || JS_EXTENSION.test(subpath)

/** File name of a specifier's entry inside the package's shared dir: `index` or the subpath without its extension */
export const sharedEntryName = (subpath: string) => (subpath ? subpath.replace(JS_EXTENSION, '') : 'index')

/** Path of a specifier's stable pointer, relative to the shared dir: `react@19/jsx-runtime.js` */
export const sharedPointerPath = (name: string, line: string, subpath: string) =>
  `${name}@${line}/${sharedEntryName(subpath)}.js`

/** URL apps import a shared specifier from: `/{rootBase}/_shared/react@19/jsx-runtime.js` */
export const sharedUrl = (rootBase: string | undefined, name: string, line: string, subpath: string) =>
  `${urlBase(rootBase)}/${FILES.sharedDir}/${sharedPointerPath(name, line, subpath)}`

export type InstalledPackage = { name: string; version: string; dir: string; packageJson: Record<string, unknown> }

/**
 * The package a bare import of `name` from `fromDir` would load, found the way Node does it: the
 * nearest `node_modules/<name>` up the tree. Reads package.json directly, so packages whose
 * `exports` hide it are found too.
 */
export const findInstalledPackage = (name: string, fromDir: string): InstalledPackage | null => {
  let dir = path.resolve(fromDir)
  while (true) {
    const packageJsonPath = path.join(dir, 'node_modules', name, 'package.json')
    if (fs.existsSync(packageJsonPath)) {
      try {
        const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf-8')) as Record<string, unknown>
        if (typeof packageJson.version === 'string') {
          return { name, version: packageJson.version, dir: path.dirname(packageJsonPath), packageJson }
        }
      } catch {
        // Unreadable package.json: keep looking further up
      }
    }
    const parent = path.dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
}

/** Package name → the range the config gives for it (null: take it from package.json) */
export const normalizeShared = (shared: SharedConfig | undefined): Map<string, string | null> => {
  if (!shared) return new Map()
  if (Array.isArray(shared)) return new Map(shared.map((name) => [name, null]))
  return new Map(
    Object.entries(shared).flatMap(([name, range]) =>
      range === false ? [] : [[name, range === true ? null : range] as const],
    ),
  )
}

/** Merges the `shared` options of several apps (a shared fleet builds them as one) */
export const mergeShared = (configs: (SharedConfig | undefined)[]): Map<string, string | null> => {
  const merged = new Map<string, string | null>()
  for (const config of configs) {
    for (const [name, range] of normalizeShared(config)) {
      if (!merged.has(name) || range) merged.set(name, range)
    }
  }
  return merged
}

const DEPENDENCY_FIELDS = ['dependencies', 'peerDependencies', 'devDependencies', 'optionalDependencies']

/** The range an app's package.json declares for a dependency */
export const declaredRange = (projectRoot: string, name: string): string | null => {
  try {
    const packageJson = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf-8'))
    for (const field of DEPENDENCY_FIELDS) {
      const range = packageJson[field]?.[name]
      if (typeof range === 'string') return range
    }
  } catch {
    // No package.json
  }
  return null
}

/** Peer dependencies a package cannot work without (the ones not marked optional) */
export const requiredPeers = (installed: InstalledPackage): string[] => {
  const peers = (installed.packageJson.peerDependencies ?? {}) as Record<string, string>
  const meta = (installed.packageJson.peerDependenciesMeta ?? {}) as Record<string, { optional?: boolean }>
  return Object.keys(peers).filter((peer) => !meta[peer]?.optional)
}
