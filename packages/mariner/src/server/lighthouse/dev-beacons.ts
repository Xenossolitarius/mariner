import fs from 'node:fs'
import path from 'node:path'
import type { MarinerProject } from '../../setup/setup'
import { declarationSources, isSvelteFile, isVueFile } from '../dev/sources'
import { loadParser } from '../link/specifiers'
import { type PageBeacons, pageBeaconsOf } from './page-beacons'
import { LIGHTHOUSE_CODE, type LighthouseUsage, type ModuleUsage, recordedUsage } from './usage'

/** A Vue or Svelte component's script blocks (`<script>`, `<script setup>`, `<script module>`), one module's code */
const SCRIPT_BLOCK = /<script\b[^>]*>([\s\S]*?)<\/script>/g

const scriptOf = (file: string, text: string) =>
  isVueFile(file) || isSvelteFile(file) ? [...text.matchAll(SCRIPT_BLOCK)].map(([, code]) => code).join('\n') : text

const mtimeOf = (file: string) => fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? -1

/** `sail dev`'s beacons: what each app's source defines, for `importmap.js` */
export type DevBeacons = {
  /** The page's beacons (`window.__MARINER__.lighthouse`) as the running apps' source defines them now */
  pageBeacons(): Promise<PageBeacons | undefined>
}

/**
 * Reads what each app's source does with Lighthouse (its navigator and the files its relative imports reach whose
 * text names `mariner-fe/lighthouse`, with the build's reader), when `importmap.js` asks, and again only when one
 * of the files it read changed (by their modification times). A file that cannot be read or parsed defines nothing
 */
export const createDevBeacons = (projects: MarinerProject[]): DevBeacons => {
  const apps = projects.filter((project) => project.navigator)
  const read = new Map<string, { times: Map<string, number>; usage: LighthouseUsage | undefined }>()

  const usageOf = async (project: MarinerProject) => {
    const last = read.get(project.mariner!)
    if (last && [...last.times].every(([file, time]) => mtimeOf(file) === time)) return last.usage
    const times = new Map<string, number>()
    const modules: ModuleUsage[] = []
    for (const file of declarationSources(path.join(project.root, project.navigator!))) {
      times.set(file, mtimeOf(file))
      let text: string
      try {
        text = fs.readFileSync(file, 'utf8')
      } catch {
        continue
      }
      if (!LIGHTHOUSE_CODE.test(text)) continue
      const [{ moduleUsage }, parser] = await Promise.all([import('./module-usage'), loadParser()])
      const usage = moduleUsage(parser, file, scriptOf(file, text))
      if (usage) modules.push(usage)
    }
    const usage = recordedUsage(modules)
    read.set(project.mariner!, { times, usage })
    return usage
  }

  return {
    async pageBeacons() {
      const usages = await Promise.all(apps.map((project) => usageOf(project).catch(() => undefined)))
      return pageBeaconsOf(apps.map((project, i) => ({ name: project.mariner!, lighthouse: usages[i] })))
    },
  }
}
