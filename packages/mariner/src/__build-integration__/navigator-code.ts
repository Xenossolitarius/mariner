import fs from 'node:fs/promises'
import path from 'node:path'
import type { AppManifest } from '../server/build/navigator-output'

// navigator.js is a stable pointer that re-exports the content-hashed module named in the
// app manifest; these helpers follow it to the real code.

export const readAppManifest = async (appDir: string): Promise<AppManifest> =>
  JSON.parse(await fs.readFile(path.join(appDir, 'mariner-manifest.json'), 'utf-8'))

export const navigatorEntryPath = async (appDir: string) => path.join(appDir, (await readAppManifest(appDir)).entry)

export const readNavigatorCode = async (appDir: string) => fs.readFile(await navigatorEntryPath(appDir), 'utf-8')
