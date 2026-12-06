import fs from 'node:fs/promises'
import path from 'node:path'
import type { AppManifest } from '../server/build/navigator-output'

// The code of a built navigator is the module the app manifest names as its entry: navigator.js itself
// (linked, the default), or the content-hashed module navigator.js re-exports (`--import-map`).

export const readAppManifest = async (appDir: string): Promise<AppManifest> =>
  JSON.parse(await fs.readFile(path.join(appDir, 'mariner-manifest.json'), 'utf-8'))

export const navigatorEntryPath = async (appDir: string) => path.join(appDir, (await readAppManifest(appDir)).entry)

export const readNavigatorCode = async (appDir: string) => fs.readFile(await navigatorEntryPath(appDir), 'utf-8')

/**
 * The entries of an app's releases (`navigator-[hash].js`: copies of navigator.js a rollback puts back),
 * from the dist dir's release index. `sail build` records them; a dist dir the tests built has none
 */
export const releaseEntries = async (appDir: string): Promise<string[]> => {
  const index = await fs
    .readFile(path.join(appDir, '..', '_releases', 'mariner-releases.json'), 'utf-8')
    .then((text) => JSON.parse(text) as { apps: Record<string, { releases: { entry: string }[] }> })
    .catch(() => null)
  return [...new Set(index?.apps[path.basename(appDir)]?.releases.map((release) => release.entry) ?? [])].sort()
}
