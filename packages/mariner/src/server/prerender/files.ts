import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { FILES } from '../../constants'
import { readJsonSync } from '../../utils/json'
import type { AppManifest } from '../build/manifest'
import type { RenderIslandsResult } from '../render/call'

// An app's prerendered HTML on disk (`sail build --prerender`, server rendering, experimental). A release keeps its
// files in its own dir, the app's dir has the live release's, and each file names the release's module by its
// content-hashed URL. What renames that module (the link step) or puts another release live writes the files again, so
// the HTML always loads the code that rendered it

/** `{dir}/prerendered`: of an app's dir, or a release's */
export const prerenderedDir = (dir: string) => path.join(dir, FILES.prerenderedDir)

/** A render's two files, by extension */
const EXTENSIONS = ['html', 'json'] as const

/** The files of an app's prerendered HTML, relative to the dir they are in (`prerendered/default.html`) */
export const prerenderedFiles = (manifest: Pick<AppManifest, 'ssr'> | null | undefined) =>
  (manifest?.ssr?.prerendered ?? []).flatMap(({ name }) =>
    EXTENSIONS.map((extension) => `${FILES.prerenderedDir}/${name}.${extension}`),
  )

/** An island's `src` with another module of the same dir: the file name replaced, the path and the query kept */
export const withEntry = (src: string, entry: string) => src.replace(/[^/?#]+(?=(?:[?#].*)?$)/, () => entry)

const writeIfChanged = async (file: string, text: string) => {
  if ((await fsp.readFile(file, 'utf8').catch(() => null)) !== text) await fsp.writeFile(file, text)
}

/** Removes the files of an app's (or a release's) `prerendered/` dir that are not `keep`, and the dir once it is empty */
const removeOthers = async (dir: string, keep: ReadonlySet<string>) => {
  const folder = prerenderedDir(dir)
  for (const name of await fsp.readdir(folder).catch(() => [] as string[])) {
    if (!keep.has(`${FILES.prerenderedDir}/${name}`)) {
      await fsp.rm(path.join(folder, name), { recursive: true, force: true })
    }
  }
  if (keep.size === 0) await fsp.rm(folder, { recursive: true, force: true })
}

/** Removes an app's prerendered HTML (or a release's) */
export const removePrerendered = (dir: string) => removeOthers(dir, new Set())

/**
 * Puts the prerendered HTML a manifest names into `to`'s `prerendered/`, from `from`'s (the same dir: in place), each
 * file loading `entry`, and removes any other there. The files are written before others go, so a server reading the
 * dir always finds them. A file `from` lacks is left out
 */
export const placePrerendered = async (options: {
  manifest: Pick<AppManifest, 'ssr'>
  from: string
  to: string
  entry: string
}) => {
  const { manifest, from, to, entry } = options
  const keep = new Set<string>()
  for (const { name } of manifest.ssr?.prerendered ?? []) {
    const json = `${FILES.prerenderedDir}/${name}.json`
    const src = readJsonSync<RenderIslandsResult>(path.join(from, json))?.islands?.[0]?.attributes.src
    for (const extension of EXTENSIONS) {
      const file = `${FILES.prerenderedDir}/${name}.${extension}`
      const text = await fsp.readFile(path.join(from, file), 'utf8').catch(() => null)
      if (text === null) continue
      keep.add(file)
      await fsp.mkdir(prerenderedDir(to), { recursive: true })
      await writeIfChanged(path.join(to, file), src ? text.replaceAll(src, withEntry(src, entry)) : text)
    }
  }
  await removeOthers(to, keep)
}

/**
 * The files of the dist dir some prerendered HTML loads (relative to it): its stylesheets and images, other apps' too
 * (an app its server module imports). `base`: the URL path the dir is served under
 */
export const prerenderedUses = (distRoot: string, dir: string, manifest: Pick<AppManifest, 'ssr'>, base: string) => {
  const used = new Set<string>()
  for (const file of prerenderedFiles(manifest)) {
    if (!file.endsWith('.html')) continue
    const html = readText(path.join(dir, file))
    for (const [, url] of html.matchAll(/\s(?:href|src)="([^"]+)"/g)) {
      const pathname = url!.replace(/^https?:\/\/[^/]+/, '').replace(/[?#].*$/, '')
      if (!pathname.startsWith(`${base}/`)) continue
      const target = path.posix.normalize(pathname.slice(base.length + 1))
      if (!target.startsWith('..') && fs.existsSync(path.join(distRoot, target))) used.add(target)
    }
  }
  return used
}

const readText = (file: string) => {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}
