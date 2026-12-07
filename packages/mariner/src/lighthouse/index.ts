// `mariner-fe/lighthouse`: the page-wide store and event hub every app on the page shares, whatever its framework.
// Built into one module importing nothing (alien-signals bundled in), like the island runtime. Every app bundles
// a copy, so the first copy used installs its runtime at `globalThis[Symbol.for('mariner.lighthouse')]` and every
// later one uses that one: one graph, one set of beacons and listeners per page. Nothing happens on import: the
// runtime is installed by the first call
import { createRuntime, PROTOCOL, VERSION } from './runtime'
import type { Lighthouse, LighthouseRuntime } from './types'

export type {
  ActionArgs,
  ActionMethods,
  AppCount,
  Beacon,
  BeaconActions,
  BeaconInfo,
  BeaconMember,
  BeaconOptions,
  Computed,
  DefinedActions,
  EventMeta,
  Inspector,
  Lighthouse,
  LighthouseErrorDetail,
  LighthouseErrorInfo,
  LighthouseRuntime,
  LogEntry,
  NoActions,
  PayloadArgs,
  PersistOptions,
  Readable,
  StateBeacon,
  Stop,
  SyncOptions,
  UndeclaredEvent,
  UndeclaredKey,
  ValueOf,
} from './types'

/** Where the page's runtime is: the same key in every copy */
const RUNTIME = Symbol.for('mariner.lighthouse')

let runtime: LighthouseRuntime | undefined
let unattributed: Lighthouse | undefined

/**
 * The page's runtime: the one installed (when it speaks this copy's protocol), else this copy's, installed now. A
 * runtime of another protocol is left alone: this copy warns once and keeps a store of its own
 */
const installed = (): LighthouseRuntime => {
  if (runtime) return runtime
  const holder = globalThis as { [RUNTIME]?: LighthouseRuntime }
  const found = holder[RUNTIME]
  if (found?.protocol === PROTOCOL) return (runtime = found)
  if (found) {
    console.warn(
      `[mariner] lighthouse: protocol ${String(found.protocol)} on the page (mariner-fe ${String(found.version)}), ` +
        `${PROTOCOL} here (mariner-fe ${VERSION}): this copy keeps a store of its own`,
    )
    return (runtime = createRuntime())
  }
  return (runtime = holder[RUNTIME] = createRuntime())
}

const api = () => (unattributed ??= installed().forApp(null))

type Call = (...args: unknown[]) => unknown

/** `name` of the page's Lighthouse (unattributed: see {@link forApp}), looked up when called */
const delegate =
  (name: Exclude<keyof Lighthouse, 'app'>) =>
  (...args: unknown[]) =>
    (api()[name] as Call)(...args)

export const defineBeacon = delegate('defineBeacon') as Lighthouse['defineBeacon']
export const lighthouse = delegate('lighthouse') as Lighthouse['lighthouse']
export const computed = delegate('computed') as Lighthouse['computed']
export const effect = delegate('effect') as Lighthouse['effect']
export const batch = delegate('batch') as Lighthouse['batch']
export const untracked = delegate('untracked') as Lighthouse['untracked']
export const emit = delegate('emit') as Lighthouse['emit']
export const on = delegate('on') as Lighthouse['on']

/** The page's beacons and its log (see {@link Inspector}); the first call starts recording */
export const inspect = () => installed().inspect()

/**
 * Lighthouse attributed to `app`: the same functions, the same beacons and events, with what it does named after
 * the app (its definitions, writes, action calls and emits, its effects, computeds, subscriptions and listeners:
 * their errors, `inspect()`). A beacon owned by apps other than `app` refuses its `set`. One object per app. null:
 * the page's, unattributed (what the plain exports use). In a Mariner build an app's own imports of
 * `mariner-fe/lighthouse` are already its; the bindings (`mariner-fe/lighthouse/vue`, `/react`) attribute through
 * the mount's app on their own
 */
export const forApp = (app: string | null): Lighthouse => installed().forApp(app)
