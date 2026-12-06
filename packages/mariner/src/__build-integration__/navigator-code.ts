import fs from 'node:fs/promises'
import path from 'node:path'
import type { AppManifest } from '../server/build/navigator-output'

// The code of a built navigator is the module the app manifest names as its entry: navigator.js itself
// (linked, the default), or the content-hashed module navigator.js re-exports (`--import-map`).

export const readAppManifest = async (appDir: string): Promise<AppManifest> =>
  JSON.parse(await fs.readFile(path.join(appDir, 'mariner-manifest.json'), 'utf-8'))

export const navigatorEntryPath = async (appDir: string) => path.join(appDir, (await readAppManifest(appDir)).entry)

export const readNavigatorCode = async (appDir: string) => fs.readFile(await navigatorEntryPath(appDir), 'utf-8')
