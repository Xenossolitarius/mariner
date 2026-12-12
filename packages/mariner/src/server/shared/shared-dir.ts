import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { FILES } from '../../constants'
import { readJsonSync } from '../../utils/json'
import { entriesIn } from '../../utils/read-dir'
import type { AppManifest } from '../build/navigator-output'
import type { SharedManifest, SharedPackageManifest } from './types'

/** The `mariner-manifest.json` of every app in `dist/{rootBase}`, sorted by name */
export const readAppManifests = (distRoot: string): AppManifest[] => {
  if (!fs.existsSync(distRoot)) return []
  return fs
    .readdirSync(distRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== FILES.sharedDir)
    .map((entry) => readJsonSync<AppManifest>(path.join(distRoot, entry.name, FILES.manifest)))
    .filter((manifest): manifest is AppManifest => !!manifest?.name) // others: not an app dir
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** The manifest of every package in the shared dir (`vue@3/`, `@vue/shared@3/`) */
export const readSharedPackageManifests = (sharedDir: string): SharedPackageManifest[] => {
  if (!fs.existsSync(sharedDir)) return []
  const manifests: SharedPackageManifest[] = []
  const visit = (dir: string, depth: number) => {
    for (const entry of entriesIn(dir)) {
      if (!entry.isDirectory()) continue
      const manifest = readJsonSync<SharedPackageManifest>(path.join(dir, entry.name, FILES.sharedPackageManifest))
      if (manifest?.name) manifests.push(manifest)
      // A scope dir (`@vue/`) holds the package dirs one level down
      else if (depth === 0 && entry.name.startsWith('@')) visit(path.join(dir, entry.name), 1)
    }
  }
  visit(sharedDir, 0)
  return manifests
}

/**
 * Indexes the shared dir: writes `_shared/mariner-shared.json` from the package manifests, with the
 * apps that load each package taken from the package and the app manifests. A dist dir merged from
 * separate builds keeps every package's own manifest, so indexing it again restores the whole picture.
 * Returns null (and writes nothing) when the shared dir holds no package.
 */
export const indexSharedDir = async (distRoot: string): Promise<SharedManifest | null> => {
  const sharedDir = path.join(distRoot, FILES.sharedDir)
  const packageManifests = readSharedPackageManifests(sharedDir)
  if (packageManifests.length === 0) return null

  const appsByKey = new Map<string, Set<string>>()
  for (const manifest of readAppManifests(distRoot)) {
    for (const key of Object.keys(manifest.shared ?? {})) {
      if (!appsByKey.has(key)) appsByKey.set(key, new Set())
      appsByKey.get(key)!.add(manifest.name)
    }
  }

  const packages = packageManifests
    .map(({ files: _files, integrity: _integrity, pins: _pins, ...build }) => ({
      ...build,
      apps: [...new Set([...build.apps, ...(appsByKey.get(`${build.name}@${build.line}`) ?? [])])].sort(),
    }))
    .sort((a, b) => `${a.name}@${a.line}`.localeCompare(`${b.name}@${b.line}`))
  const files = packageManifests.flatMap((manifest) => manifest.files).sort()
  const integrity = Object.fromEntries(
    packageManifests.flatMap((manifest) => Object.entries(manifest.integrity)).sort(([a], [b]) => a.localeCompare(b)),
  )

  const manifest: SharedManifest = { version: 1, packages, files, integrity }
  const file = path.join(sharedDir, FILES.sharedManifest)
  const text = JSON.stringify(manifest, null, 2) + '\n'
  // Unchanged: leave the file as it is (a link that changes nothing changes no file)
  if ((await fsp.readFile(file, 'utf8').catch(() => null)) !== text) await fsp.writeFile(file, text)
  return manifest
}
