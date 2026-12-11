import fs from 'node:fs'
import path from 'node:path'
import minVersion from 'semver/ranges/min-version'
import validRange from 'semver/ranges/valid'
import { type InstalledPackage, requiredPeers } from '../../server/shared/packages'
import type { PackageJson } from '../../setup/setup'
import { readJsonSync } from '../../utils/json'
import { cliPackage } from '../version'

/**
 * The versions a new app declares, as the workspace's apps declare them: a new app should install what
 * the others run (one Vue for the shared builds, the same Vite), not whatever is newest today.
 */

/** Used when nothing in the workspace names the package: the versions this mariner-fe is tested with */
export const DEFAULT_VERSIONS: Record<string, string> = {
  vue: '^3.5.47',
  pinia: '^4.1.0',
  '@vue/devtools-api': '^8.2.1',
  '@vitejs/plugin-vue': '^6.1.1',
  react: '^19.3.1',
  'react-dom': '^19.3.1',
  '@types/react': '^19.3.3',
  '@types/react-dom': '^19.3.0',
  '@vitejs/plugin-react': '^6.3.1',
  preact: '^11.3.0',
  'preact-render-to-string': '^6.8.4',
  '@preact/preset-vite': '^2.10.6',
  '@babel/core': '^7.29.17',
  svelte: '^5.60.2',
  '@sveltejs/vite-plugin-svelte': '^7.3.3',
  'solid-js': '^2.0.5',
  '@solidjs/web': '^2.0.5',
  '@solidjs/vite-plugin': '^3.0.1',
  lit: '^3.3.3',
  '@lit-labs/ssr': '^4.1.0',
  '@lit-labs/ssr-client': '^1.1.8',
  typescript: '~7.0.2',
  golar: '^0.1.11',
  '@golar/vue': '^0.1.11',
  'vue-tsc': '^3.0.0',
  vite: '^8.4.1',
}

/** Peers a package needs installed next to it, when the workspace does not have it installed to ask */
const KNOWN_PEERS: Record<string, string[]> = {
  pinia: ['vue', '@vue/devtools-api'],
  'react-dom': ['react'],
}

const DEPENDENCY_FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'] as const

export type WorkspaceVersions = {
  /** Package → every range the apps declare for it, in folder order */
  apps: Map<string, string[]>
  /** Package → the range the workspace root's package.json declares */
  root: Map<string, string>
  /** pnpm's default catalog (`catalog:` in pnpm-workspace.yaml): package → range */
  catalog: Map<string, string>
  /** The workspace has mariner-fe's own sources (this monorepo): apps take it as `workspace:*` */
  marinerInWorkspace: boolean
}

const declared = (packageJson: PackageJson | null) => {
  const ranges = new Map<string, string>()
  for (const field of DEPENDENCY_FIELDS) {
    const deps = packageJson?.[field]
    if (typeof deps !== 'object' || deps === null) continue
    for (const [name, range] of Object.entries(deps as Record<string, unknown>)) {
      if (typeof range === 'string' && !ranges.has(name)) ranges.set(name, range)
    }
  }
  return ranges
}

const unquote = (text: string) => text.trim().replace(/^(['"])(.*)\1$/, '$2')

/** The default catalog of a pnpm-workspace.yaml (`catalog:` and its `name: range` lines); named catalogs are left out */
export const parseCatalog = (yaml: string) => {
  const catalog = new Map<string, string>()
  let inCatalog = false
  for (const line of yaml.split(/\r?\n/)) {
    if (/^\S/.test(line)) {
      inCatalog = /^catalog:\s*(#.*)?$/.test(line)
      continue
    }
    const entry = inCatalog ? /^\s+((['"])[^'"]+\2|[^\s:#][^:#]*?)\s*:\s*([^#]+?)\s*(#.*)?$/.exec(line) : null
    if (entry) catalog.set(unquote(entry[1]), unquote(entry[3]))
  }
  return catalog
}

/** The pnpm-workspace.yaml `packages:` globs (`playground/**`, `docs`; a `!` one excludes) */
export const parseWorkspacePackages = (yaml: string) => {
  const globs: string[] = []
  let inPackages = false
  for (const line of yaml.split(/\r?\n/)) {
    if (/^\S/.test(line)) {
      inPackages = /^packages:\s*(#.*)?$/.test(line)
      continue
    }
    const item = inPackages ? /^\s+-\s*([^#]+?)\s*(#.*)?$/.exec(line) : null
    if (item) globs.push(unquote(item[1]))
  }
  return globs
}

const globRegExp = (glob: string) =>
  new RegExp(
    `^${glob
      .replace(/\/$/, '')
      .split(/(\*\*\/?|\*)/)
      .map((part) =>
        part.startsWith('**') ? '(?:.*/)?' : part === '*' ? '[^/]*' : part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'),
      )
      .join('')
      .replace(/\(\?:\.\*\/\)\?$/, '.*')}$`,
  )

/** Whether a folder (relative to the workspace root, with `/`) is one of the workspace's packages */
export const inWorkspacePackages = (folder: string, globs: string[]) =>
  globs.some((glob) => !glob.startsWith('!') && globRegExp(glob).test(folder)) &&
  !globs.some((glob) => glob.startsWith('!') && globRegExp(glob.slice(1)).test(folder))

const readText = (file: string) => {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

/** What the workspace in `cwd` declares: its apps' package.json files, its own, pnpm's catalog */
export const readWorkspaceVersions = (cwd: string, appRoots: string[]): WorkspaceVersions => {
  const apps = new Map<string, string[]>()
  for (const root of appRoots) {
    for (const [name, range] of declared(readJsonSync<PackageJson>(path.join(root, 'package.json')))) {
      apps.set(name, [...(apps.get(name) ?? []), range])
    }
  }
  const yaml = readText(path.join(cwd, 'pnpm-workspace.yaml'))
  const ownRoot = cliPackage().root
  const marinerRelative = path.relative(cwd, ownRoot)
  return {
    apps,
    root: declared(readJsonSync<PackageJson>(path.join(cwd, 'package.json'))),
    catalog: yaml ? parseCatalog(yaml) : new Map(),
    marinerInWorkspace:
      !marinerRelative.startsWith('..') &&
      !path.isAbsolute(marinerRelative) &&
      !marinerRelative.split(path.sep).includes('node_modules'),
  }
}

/** The lowest version a range allows, for comparing ranges (`^3.5.47` → 3.5.47); none for tags and protocols */
const lowest = (range: string) => {
  try {
    return validRange(range) ? minVersion(range) : null
  } catch {
    return null
  }
}

/** The range most apps declare; on a tie, the one allowing the newest versions */
const mostCommon = (ranges: string[]) => {
  const counts = new Map<string, number>()
  for (const range of ranges) counts.set(range, (counts.get(range) ?? 0) + 1)
  return [...counts].sort(([a, countA], [b, countB]) => {
    if (countA !== countB) return countB - countA
    const [lowA, lowB] = [lowest(a), lowest(b)]
    return lowA && lowB ? lowB.compare(lowA) : 0
  })[0][0]
}

/**
 * The range a new app declares for a package: what most apps declare (`catalog:` and `workspace:*`
 * included), else the workspace root's, else `catalog:` when pnpm's catalog has it, else mariner-fe
 * as `workspace:*` in its own monorepo or `^` the running version, else the tested default
 */
export const pickVersion = (name: string, workspace: WorkspaceVersions): string => {
  const ranges = workspace.apps.get(name)
  if (ranges?.length) return mostCommon(ranges)
  const root = workspace.root.get(name)
  if (root) return root
  if (workspace.catalog.has(name)) return 'catalog:'
  if (name === 'mariner-fe') return workspace.marinerInWorkspace ? 'workspace:*' : `^${cliPackage().version}`
  return DEFAULT_VERSIONS[name] ?? 'latest'
}

/** The range a picked version stands for: a catalog's own range for `catalog:` */
export const effectiveRange = (name: string, version: string, workspace: WorkspaceVersions) =>
  version === 'catalog:' || version === 'catalog:default' ? (workspace.catalog.get(name) ?? version) : version

/** The major version a range starts at (`~7.0.2` → 7); undefined when it is no semver range */
export const majorOf = (range: string) => lowest(range)?.major

/** The peers a package needs next to it (pinia: vue, @vue/devtools-api), as installed, else as known */
export const peersOf = (name: string, installed: InstalledPackage | null) =>
  installed ? requiredPeers(installed) : (KNOWN_PEERS[name] ?? [])
