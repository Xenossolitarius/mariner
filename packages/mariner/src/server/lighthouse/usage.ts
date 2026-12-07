import path from 'node:path'
import type { Plugin } from 'vite'
import type { MarinerProject } from '../../setup/setup'
import { loadParser } from '../link/specifiers'

/**
 * What an app's code does with Lighthouse, as its `mariner-manifest.json` records it (`lighthouse`): the slices it
 * creates (`lighthouse(key, init)`, `useLighthouse(key, { init })`), reads (without `init`), owns (`owner: true`,
 * or its own name), the events it emits and listens to. Keys sorted; `dynamic`: a call whose key (or name) is not
 * a string the build can read, so the lists may miss some. Read from the source at build time (built code is
 * minified): `sail check` and `sail build` compare the apps' maps
 */
export type LighthouseUsage = {
  creates: string[]
  reads: string[]
  owns: string[]
  emits: string[]
  listens: string[]
  dynamic?: true
}

/** What one module does: as {@link LighthouseUsage}, with each claim's owner (null: the app itself, `owner: true`) */
export type ModuleUsage = {
  creates: Set<string>
  reads: Set<string>
  claims: Map<string, Set<string | null>>
  emits: Set<string>
  listens: Set<string>
  dynamic: boolean
}

/** A module that may use Lighthouse: the transform's code filter */
export const LIGHTHOUSE_CODE = /mariner-fe\/lighthouse/

/** The usage of an app's modules, as the manifest records it; undefined when they use no key and no event */
export const recordedUsage = (app: string, modules: Iterable<ModuleUsage>): LighthouseUsage | undefined => {
  const all = {
    creates: new Set<string>(),
    reads: new Set<string>(),
    emits: new Set<string>(),
    listens: new Set<string>(),
  }
  const owns = new Set<string>()
  let dynamic = false
  for (const usage of modules) {
    usage.creates.forEach((key) => all.creates.add(key))
    usage.reads.forEach((key) => all.reads.add(key))
    usage.emits.forEach((name) => all.emits.add(name))
    usage.listens.forEach((name) => all.listens.add(name))
    for (const [key, owners] of usage.claims) {
      // A claim for another app is that app's: the build cannot tell which code runs it
      if (owners.has(null) || owners.has(app)) owns.add(key)
    }
    dynamic ||= usage.dynamic
  }
  const sorted = (set: Set<string>) => [...set].sort()
  const recorded: LighthouseUsage = {
    creates: sorted(all.creates),
    reads: sorted(all.reads),
    owns: sorted(owns),
    emits: sorted(all.emits),
    listens: sorted(all.listens),
    ...(dynamic && { dynamic: true as const }),
  }
  const used = recorded.dynamic || Object.values(recorded).some((list) => Array.isArray(list) && list.length > 0)
  return used ? recorded : undefined
}

export type LighthouseUsagePlugin = Plugin & {
  /** What an app of the build does with Lighthouse (undefined: nothing) */
  usage: (app: string) => LighthouseUsage | undefined
}

/**
 * `sail build`: reads what each app's own modules do with Lighthouse, from their source as the framework plugins
 * compiled it (last, before Vite's own build plugins; dependencies and virtual modules left out), for the
 * manifest's `lighthouse`. A module belongs to the app whose root holds it (a shared fleet: each app its own)
 */
export const lighthouseUsage = (projects: MarinerProject[]): LighthouseUsagePlugin => {
  const byRoot = [...projects].sort((a, b) => b.root.length - a.root.length)
  const modules = new Map<string, ModuleUsage>()
  const appOf = (id: string) => byRoot.find((project) => id.startsWith(project.root + path.sep))?.mariner ?? null

  return {
    name: 'mariner-lighthouse-usage',
    apply: 'build',
    enforce: 'post',

    buildStart() {
      modules.clear()
    },

    transform: {
      filter: { id: { exclude: [/[\\/]node_modules[\\/]/, /^\0/] }, code: LIGHTHOUSE_CODE },
      async handler(code, id) {
        // A chunk of its own: an app whose code never names Lighthouse does not load the reading
        const [{ moduleUsage }, parser] = await Promise.all([import('./module-usage'), loadParser()])
        const usage = moduleUsage(parser, id, code)
        if (usage) modules.set(id, usage)
        else modules.delete(id)
        return null
      },
    },

    usage: (app) =>
      recordedUsage(
        app,
        [...modules].filter(([id]) => appOf(id) === app).map(([, usage]) => usage),
      ),
  }
}
