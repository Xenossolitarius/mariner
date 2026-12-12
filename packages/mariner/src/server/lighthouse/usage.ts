import path from 'node:path'
import type { Plugin } from 'vite'
import type { MarinerProject } from '../../setup/setup'
import { loadParser } from '../link/specifiers'

/**
 * A beacon an app defines (`defineBeacon(key, { initial, owner, actions, tasks })`), as its manifest records it: who
 * may `set` it (`owner` as a sorted list; null: no `owner`, anyone), its actions' names and its tasks' (sorted;
 * `tasks` only when it has one: its calls give a promise), whether `initial` is a
 * JSON literal the build read (`[]`, `{ items: [] }`, `[] as Item[]`, a module-level `const` of one) and then its
 * value (`initial`, absent for `undefined`): what the import maps carry for the page. `persist`: it has a `persist`
 * option (anything but `false`, `null` or `undefined`): the visitor's state, `undefined` in a server render whether
 * its definer's module loaded or not. `dynamic`: the options, the owners, the actions or the tasks are not something
 * the build can read (a variable, a spread, a call)
 */
export type LighthouseDefinition = {
  key: string
  owners: string[] | null
  actions: string[]
  tasks?: string[]
  literal: boolean
  initial?: unknown
  persist?: true
  dynamic?: true
}

/** An action or a task an app calls on a beacon: `lighthouse('cart').clear()`, `cart.add(item)` on one it holds or imports */
export type LighthouseCall = { key: string; action: string }

/**
 * What an app's code does with Lighthouse, as its `mariner-manifest.json` records it (`lighthouse`): the beacons it
 * defines (`defineBeacon`), reads (`lighthouse(key)`, `useLighthouse(key)`), the actions it calls, the events it
 * emits and listens to. Sorted; `dynamic`: a call whose key (or event name) is not a string the build can read, so
 * the lists may miss some. Read from the source at build time (built code is minified): `sail check` and `sail
 * build` compare the apps' usage, the import maps carry the literal `initial`s
 */
export type LighthouseUsage = {
  defines: LighthouseDefinition[]
  reads: string[]
  calls: LighthouseCall[]
  emits: string[]
  listens: string[]
  dynamic?: true
}

/** A method called on a name a module imports from another module (`import { cart } from './cart'`, `cart.add()`) */
export type ImportedCall = { source: string; name: string; action: string }

/**
 * What one module does: as {@link LighthouseUsage}, with the beacons it exports (export name → key) and the methods
 * it calls on names it imports (joined by the plugin with the module they come from)
 */
export type ModuleUsage = {
  defines: LighthouseDefinition[]
  reads: Set<string>
  calls: LighthouseCall[]
  emits: Set<string>
  listens: Set<string>
  exported: Map<string, string>
  imported: ImportedCall[]
  dynamic: boolean
}

/** A module that may use Lighthouse: the transform's code filter */
export const LIGHTHOUSE_CODE = /mariner-fe\/lighthouse/

const union = (a: readonly string[], b: readonly string[]) => [...new Set([...a, ...b])].sort()

const sameList = (a: readonly string[] | null, b: readonly string[] | null) =>
  a === b || (!!a && !!b && a.length === b.length && a.every((item, index) => item === b[index]))

/**
 * One definition of each key: the first module's (by id), the actions and tasks of all of them; owners that differ between
 * two of the app's modules are `dynamic` (which one runs first is the page's)
 */
const mergedDefinitions = (definitions: LighthouseDefinition[]) => {
  const byKey = new Map<string, LighthouseDefinition>()
  for (const definition of definitions) {
    const first = byKey.get(definition.key)
    if (!first) {
      byKey.set(definition.key, { ...definition, actions: [...definition.actions] })
      continue
    }
    first.actions = union(first.actions, definition.actions)
    if (definition.tasks) first.tasks = union(first.tasks ?? [], definition.tasks)
    if (!sameList(first.owners, definition.owners) || definition.dynamic) first.dynamic = true
  }
  return [...byKey.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
}

const byCall = (a: LighthouseCall, b: LighthouseCall) =>
  a.key === b.key ? (a.action < b.action ? -1 : a.action > b.action ? 1 : 0) : a.key < b.key ? -1 : 1

/** The usage of an app's modules (by id, for the first definition), as the manifest records it; undefined when none */
export const recordedUsage = (modules: Iterable<ModuleUsage>): LighthouseUsage | undefined => {
  const definitions: LighthouseDefinition[] = []
  const reads = new Set<string>()
  const calls = new Map<string, LighthouseCall>()
  const emits = new Set<string>()
  const listens = new Set<string>()
  let dynamic = false
  for (const usage of modules) {
    definitions.push(...usage.defines)
    usage.reads.forEach((key) => reads.add(key))
    for (const call of usage.calls) calls.set(`${call.key}\0${call.action}`, call)
    usage.emits.forEach((name) => emits.add(name))
    usage.listens.forEach((name) => listens.add(name))
    dynamic ||= usage.dynamic
  }
  const sorted = (set: Set<string>) => [...set].sort()
  const recorded: LighthouseUsage = {
    defines: mergedDefinitions(definitions),
    reads: sorted(reads),
    calls: [...calls.values()].sort(byCall),
    emits: sorted(emits),
    listens: sorted(listens),
    ...(dynamic && { dynamic: true as const }),
  }
  const used = recorded.dynamic || Object.values(recorded).some((list) => Array.isArray(list) && list.length > 0)
  return used ? recorded : undefined
}

export type LighthouseUsagePlugin = Plugin & {
  /** What an app of the build does with Lighthouse (undefined: nothing) */
  usage: (app: string) => LighthouseUsage | undefined
}

/** A module of a dependency or a virtual one: never the app's own */
const NOT_OWN = [/[\\/]node_modules[\\/]/, /^\0/]

type PluginContext = ThisParameterType<Extract<NonNullable<Plugin['buildEnd']>, (...args: never[]) => unknown>>

/**
 * `sail build`: reads what each app's own modules do with Lighthouse, from their source as the framework plugins
 * compiled it (last, before Vite's own build plugins; dependencies and virtual modules left out), for the
 * manifest's `lighthouse`. A module belongs to the app whose root holds it (a shared fleet: each app its own).
 * When the modules are all in (`buildEnd`), the importers of a module that exports a beacon are read too (their
 * code may not name Lighthouse: `import { cart } from './cart'`, `cart.add(item)`), and the actions a module calls
 * on an imported name join the beacon that name is in the module it resolves to
 */
export const lighthouseUsage = (projects: MarinerProject[]): LighthouseUsagePlugin => {
  const byRoot = [...projects].sort((a, b) => b.root.length - a.root.length)
  const modules = new Map<string, ModuleUsage>()
  const joined = new Map<string, LighthouseCall[]>()
  const appOf = (id: string) => byRoot.find((project) => id.startsWith(project.root + path.sep))?.mariner ?? null
  // A chunk of its own: an app whose code never names Lighthouse does not load the reading
  const reader = () => Promise.all([import('./module-usage'), loadParser()])

  /** The importers of the modules exporting a beacon that the transform did not read */
  const readImporters = async (context: PluginContext) => {
    const exporters = [...modules].filter(([, usage]) => usage.exported.size > 0).map(([id]) => id)
    if (exporters.length === 0) return
    const [{ moduleUsage }, parser] = await reader()
    for (const exporter of exporters) {
      for (const importer of context.getModuleInfo(exporter)?.importers ?? []) {
        if (modules.has(importer) || NOT_OWN.some((pattern) => pattern.test(importer))) continue
        const code = context.getModuleInfo(importer)?.code
        const usage = code ? moduleUsage(parser, importer, code) : null
        if (usage) modules.set(importer, usage)
      }
    }
  }

  /** Each module's calls on imported beacons, by the module the import resolves to and the name it exports */
  const joinImports = async (context: PluginContext) => {
    for (const [id, usage] of modules) {
      const resolved = new Map<string, string | undefined>()
      const calls: LighthouseCall[] = []
      for (const call of usage.imported) {
        if (!resolved.has(call.source)) resolved.set(call.source, (await context.resolve(call.source, id))?.id)
        const from = resolved.get(call.source)
        const key = from === undefined ? undefined : modules.get(from)?.exported.get(call.name)
        if (key !== undefined) calls.push({ key, action: call.action })
      }
      if (calls.length > 0) joined.set(id, calls)
    }
  }

  return {
    name: 'mariner-lighthouse-usage',
    apply: 'build',
    enforce: 'post',

    buildStart() {
      modules.clear()
      joined.clear()
    },

    transform: {
      filter: { id: { exclude: NOT_OWN }, code: LIGHTHOUSE_CODE },
      async handler(code, id) {
        const [{ moduleUsage }, parser] = await reader()
        const usage = moduleUsage(parser, id, code)
        if (usage) modules.set(id, usage)
        else modules.delete(id)
        return null
      },
    },

    async buildEnd(error) {
      if (error || modules.size === 0) return
      await readImporters(this)
      await joinImports(this)
    },

    usage: (app) =>
      recordedUsage(
        [...modules]
          .filter(([id]) => appOf(id) === app)
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([id, usage]) => ({ ...usage, calls: [...usage.calls, ...(joined.get(id) ?? [])] })),
      ),
  }
}
