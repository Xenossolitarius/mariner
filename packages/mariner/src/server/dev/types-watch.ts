import fs from 'node:fs'
import path from 'node:path'
import type { MarinerProject } from '../../setup'
import type { GenerateReport } from '../generate-types/events'
import { type DevEventListener, SERVER_SOURCE } from './events'
import { declarationSources } from './sources'

/** How long changes settle before types are generated: an editor saving several files is one generation */
export const TYPES_DELAY = 300

/** One generation: the apps, how long it took, the file written (null: none) and the apps that failed */
export type TypesRun = {
  apps: string[]
  ms: number
  file: string | null
  failed: { app: string; error: string }[]
}

export type TypesWatchOptions = {
  /** The TypeScript apps running now */
  projects: () => MarinerProject[]
  /** Generates these apps' declarations into `file`, keeping the other apps' blocks */
  generate: (apps: string[]) => Promise<GenerateReport>
  /** `.mariner/mariner.d.ts`: an app whose files are newer than it is behind, and is generated along */
  file: string
  /**
   * Writes the file's `MarinerRoutes` again from the apps' routes now (a generation writes it too); resolves with the
   * file (relative) when that changed it, else null
   */
  writeRoutes?: () => Promise<string | null>
  onEvent?: DevEventListener
  /** How long changes settle (ms) */
  delay?: number
}

/** `sail dev`'s types: a TypeScript app's declarations follow its files, one generation at a time */
export type TypesWatch = {
  /** A file changed: the apps whose declarations can come from it are generated once changes settle */
  changed: (file: string) => void
  /**
   * A file the apps' routes are read from changed (`createDevRoutes`' `onChange`): the routes block is written again
   * once changes settle, with the generation of any TypeScript app changed meanwhile (one run, one event)
   */
  routesChanged: (apps: string[], file: string) => void
  /** `t`: these apps (every TypeScript app running) now, or after the generation running; resolves with the run */
  generate: (apps?: string[]) => Promise<TypesRun>
  /** The apps changed (a restart): their files are found again */
  reset: () => void
  /** Drops what waits and waits for the generation running */
  close: () => Promise<void>
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

const mtime = (file: string) => fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs

/**
 * Generates a TypeScript app's declarations when its navigator, or a file its declarations can come from
 * (`declarationSources`), changes. Changes settle for `delay` ms; one generation runs at a time, and the
 * changes made meanwhile are the next one. Only the apps that changed are generated, with any app whose
 * files are newer than the type file (changed while `sail dev` was not running): once the file is written,
 * every block in it is as new as its app's files, so `sail doctor`'s age check keeps meaning that. Each
 * generation is one `types` event. A change to the routes of any app (JavaScript too: `routesChanged`) writes the
 * file's `MarinerRoutes` again: with the generation when a TypeScript app changed too, else alone (`writeRoutes`),
 * one `types` event when that changed the file
 */
export const createTypesWatch = (options: TypesWatchOptions): TypesWatch => {
  const delay = options.delay ?? TYPES_DELAY
  /** Each app's files, and the apps each file belongs to: found again after each generation */
  let sources: Map<string, string[]> | null = null
  let byFile = new Map<string, string[]>()
  /** The apps waiting for the next generation, with the file that changed (none for `t`) */
  const pending = new Map<string, string | undefined>()
  /** The apps whose routes may have changed since the last run, with the file */
  const routed = new Map<string, string>()
  let waiting: ((run: TypesRun) => void)[] = []
  let timer: NodeJS.Timeout | undefined
  let running: Promise<void> | null = null
  let closed = false

  const index = () => {
    if (sources) return sources
    sources = new Map()
    byFile = new Map()
    for (const project of options.projects()) {
      if (!project.navigator) continue
      const files = declarationSources(path.join(project.root, project.navigator))
      sources.set(project.mariner!, files)
      for (const file of files) byFile.set(file, [...(byFile.get(file) ?? []), project.mariner!])
    }
    return sources
  }

  /** The apps whose files changed after the type file was written (none without a file) */
  const behind = (except: Set<string>) => {
    const written = mtime(options.file)
    if (written === undefined) return []
    return [...index()].flatMap(([app, files]) =>
      !except.has(app) && files.some((file) => (mtime(file) ?? 0) > written) ? [app] : [],
    )
  }

  /** Only the routes changed: their block written again, an event when that changed the file */
  const writeRoutes = async (apps: string[], file: string | undefined, started: number) => {
    let written: string | null
    let failed: TypesRun['failed'] = []
    try {
      written = (await options.writeRoutes?.()) ?? null
    } catch (error) {
      written = null
      failed = apps.map((app) => ({ app, error: messageOf(error) }))
    }
    if (!written && failed.length === 0) return
    options.onEvent?.({
      type: 'types',
      source: apps.length === 1 ? apps[0] : SERVER_SOURCE,
      apps,
      ms: Math.round(performance.now() - started),
      file: written,
      failed,
      ...(file ? { changed: file } : {}),
    })
  }

  const flush = () => {
    timer = undefined
    if (running || closed || (pending.size === 0 && routed.size === 0)) return
    const changed = new Map(pending)
    pending.clear()
    const routes = new Map(routed)
    routed.clear()
    const apps = changed.size > 0 ? [...changed.keys(), ...behind(new Set(changed.keys()))].sort() : []
    const file = [...changed.values(), ...routes.values()].find((value) => value !== undefined)
    const started = performance.now()

    if (apps.length === 0) {
      // A generation writes the routes too: alone, only their block
      running = writeRoutes([...routes.keys()].sort(), file, started).finally(() => {
        running = null
        if ((pending.size > 0 || routed.size > 0) && timer === undefined) flush()
      })
      return
    }

    const waiters = waiting
    waiting = []
    running = (async () => {
      let run: TypesRun
      try {
        const report = await options.generate(apps)
        run = {
          apps,
          ms: Math.round(performance.now() - started),
          file: report.file,
          failed: report.apps.flatMap((app) =>
            app.status === 'failed' ? [{ app: app.name, error: app.error ?? 'failed' }] : [],
          ),
        }
      } catch (error) {
        const message = messageOf(error)
        run = {
          apps,
          ms: Math.round(performance.now() - started),
          file: null,
          failed: apps.map((app) => ({ app, error: message })),
        }
      }
      // An import added or removed: the files are found again on the next change
      sources = null
      try {
        options.onEvent?.({
          type: 'types',
          source: apps.length === 1 ? apps[0] : SERVER_SOURCE,
          ...run,
          ...(file ? { changed: file } : {}),
        })
      } finally {
        for (const resolve of waiters) resolve(run)
      }
    })().finally(() => {
      running = null
      if ((pending.size > 0 || routed.size > 0) && timer === undefined) flush()
    })
  }

  const schedule = () => {
    clearTimeout(timer)
    timer = setTimeout(flush, delay)
    timer.unref()
  }

  return {
    changed: (file) => {
      if (closed) return
      index()
      const apps = byFile.get(path.normalize(file))
      if (!apps) return
      for (const app of apps) if (!pending.has(app) || pending.get(app) === undefined) pending.set(app, file)
      schedule()
    },

    routesChanged: (apps, file) => {
      if (closed || !options.writeRoutes) return
      for (const app of apps) routed.set(app, file)
      schedule()
    },

    generate: (apps) => {
      const names = apps ?? options.projects().map((project) => project.mariner!)
      if (closed || names.length === 0) return Promise.resolve({ apps: [], ms: 0, file: null, failed: [] })
      for (const app of names) if (!pending.has(app)) pending.set(app, undefined)
      const done = new Promise<TypesRun>((resolve) => waiting.push(resolve))
      clearTimeout(timer)
      flush()
      return done
    },

    reset: () => {
      sources = null
    },

    close: async () => {
      closed = true
      clearTimeout(timer)
      timer = undefined
      pending.clear()
      routed.clear()
      await running
      for (const resolve of waiting.splice(0)) resolve({ apps: [], ms: 0, file: null, failed: [] })
    },
  }
}
