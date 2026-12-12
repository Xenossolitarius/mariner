import path from 'node:path'
import type { MarinerProject } from '../../setup/setup'
import { type RoutesSource, type ScanApp, scanApp } from './plugin'
import type { AppScan } from './scan'
import { pageRoutesOf } from './tables'
import type { HelmRoutes, HelmUsage } from './types'

/** `sail dev`'s routes: each app's scan, the page's tables for `importmap.js`, read again when an app's files change */
export type DevRoutes = RoutesSource & {
  /** The apps' named routes for the page (`window.__MARINER__.helm`), as their source declares them now */
  pageRoutes(): Promise<HelmRoutes>
  /** What each running app declares (`sail dev`'s route lookup: its unnamed routes and what could not be read too) */
  usages(): Promise<{ name: string; helm?: HelmUsage }[]>
  /**
   * The named routes of these apps for `MarinerRoutes`: the running ones' as their source declares them now, any other
   * (a workspace app `sail dev` does not run) as it was when first asked (its files are not watched)
   */
  typeRoutes(projects: MarinerProject[]): Promise<HelmRoutes>
  /**
   * Calls `listener` with the apps whose scan a changed file dropped (their routes may have changed); returns the
   * stop
   */
  onChange(listener: (apps: string[], file: string) => void): () => void
}

/**
 * Every app's named routes, read from its source (`scanApp`): JavaScript apps' too (`sail generate`'s
 * `MarinerRoutes`)
 */
export const appsRoutesOf = async (projects: MarinerProject[], scan: ScanApp = scanApp): Promise<HelmRoutes> => {
  const apps = projects.filter((project) => project.navigator)
  const read = await Promise.all(apps.map((project) => scan(project)))
  return pageRoutesOf(apps.map((project, i) => ({ name: project.mariner!, helm: read[i].helm })))
}

/**
 * Reads each app's routes from its source when first asked (an import of Helm, or `importmap.js`), and keeps
 * the result until one of the files it read changes (`changed`, from the Vite servers' watchers): the next ask reads
 * the app again. A scan that fails gives no routes (the app's code still runs: its history registers at run time)
 */
export const createDevRoutes = (projects: MarinerProject[], scan: ScanApp = scanApp): DevRoutes => {
  const byName = new Map(projects.filter((project) => project.navigator).map((project) => [project.mariner!, project]))
  const scans = new Map<string, Promise<AppScan>>()
  /** The files each app's last scan read */
  const files = new Map<string, Set<string>>()
  const empty: AppScan = { defaults: {}, files: [] }
  /** The workspace's apps this session does not run, read once (`typeRoutes`) */
  const others = new Map<string, Promise<AppScan>>()
  const listeners = new Set<(apps: string[], file: string) => void>()

  const scanOf = (app: string) => {
    let pending = scans.get(app)
    if (!pending) {
      const project = byName.get(app)
      pending = project
        ? scan(project).then(
            (result) => {
              files.set(app, new Set(result.files))
              return result
            },
            () => empty,
          )
        : Promise.resolve(empty)
      scans.set(app, pending)
    }
    return pending
  }

  const usages = async () => {
    const apps = [...byName.keys()]
    const read = await Promise.all(apps.map((app) => scanOf(app)))
    return apps.map((app, i) => ({ name: app, ...(read[i].helm && { helm: read[i].helm }) }))
  }

  return {
    scan: scanOf,
    changed(file) {
      const changed = path.normalize(file)
      const apps = [...files].filter(([, read]) => read.has(changed)).map(([app]) => app)
      for (const app of apps) {
        scans.delete(app)
        files.delete(app)
      }
      if (apps.length > 0) for (const listener of listeners) listener(apps, file)
      return apps
    },
    pageRoutes: async () => pageRoutesOf(await usages()),
    usages,
    async typeRoutes(workspace) {
      const apps = workspace.filter((project) => project.navigator)
      const read = await Promise.all(
        apps.map((project) => {
          const app = project.mariner!
          if (byName.has(app)) return scanOf(app)
          let other = others.get(app)
          if (!other) others.set(app, (other = scan(project).catch(() => empty)))
          return other
        }),
      )
      return pageRoutesOf(apps.map((project, i) => ({ name: project.mariner!, helm: read[i].helm })))
    },
    onChange(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}
