// `mariner-fe/lighthouse/svelte`: Lighthouse in Svelte 5 components. Imports svelte and the core by its package name
// (kept external in the build, so the app's copy of the core, or the page's shared one, is the one used), and the
// mount `createSvelteNavigator` puts in every mount's context: what a component does is attributed to that mount's app
import { onMount } from 'svelte'
import { createSubscriber } from 'svelte/reactivity'
import {
  type Beacon,
  type EventMeta,
  forApp,
  type Lighthouse,
  type Readable,
  serverValue,
  type StateBeacon,
  type UndeclaredEvent,
  type UndeclaredKey,
  type ValueOf,
} from 'mariner-fe/lighthouse'
import { svelteMount } from '../navigator/svelte-app'

/** A value a component reads reactively: `current` (in markup, a `$derived` or an `$effect`, Svelte tracks it) */
export type LighthouseValue<T> = { readonly current: T }

/** Whether a task of the beacon runs; never, when the page's Lighthouse is an older copy that knows no tasks */
const pendingOf = (lighthouse: Lighthouse, key: string): Readable<unknown> =>
  (lighthouse.lighthouse<unknown>(key) as Partial<Beacon<unknown>>).pending ?? lighthouse.computed(() => false)

/** What `source` holds, read reactively. `server`: what it starts from while hydrating, until the component mounted */
const follow = (source: Readable<unknown>, server: { value: unknown } | undefined) => {
  let changed: (() => void) | undefined
  // Subscribed while something reactive reads it (the first call is its value now: the one just read)
  const track = createSubscriber((update) => {
    changed = update
    let first = true
    const stop = source.subscribe(() => {
      if (first) first = false
      else update()
    })
    return () => {
      changed = undefined
      stop()
    }
  })
  if (server) {
    onMount(() => {
      server = undefined
      changed?.()
    })
  }
  return () => {
    track()
    return server ? server.value : source.peek()
  }
}

/**
 * The value of the beacon `key`, shared by the whole page (`select`: what the component shows of it), as
 * `.current`: Svelte updates what reads it when the beacon changes (`Object.is`). Call it while the component
 * initialises (its `<script>`). Write through the beacon's actions (`lighthouse(key).add(item)`, from
 * `mariner-fe/lighthouse`), or its `set` for its owners. Hydrating, it starts from what the app's server render read
 * (`serverValue`), then shows the page's value once the component is mounted
 */
export function useLighthouse<K extends keyof MarinerState>(key: K): LighthouseValue<ValueOf<StateBeacon<K>>>
export function useLighthouse<K extends keyof MarinerState, S>(
  key: K,
  select: (value: ValueOf<StateBeacon<K>>) => S,
): LighthouseValue<S>
export function useLighthouse<T = unknown, K extends string = string>(key: UndeclaredKey<K>): LighthouseValue<T>
export function useLighthouse<T = unknown, S = T, K extends string = string>(
  key: UndeclaredKey<K>,
  select: (value: T) => S,
): LighthouseValue<S>
export function useLighthouse(key: string, select?: (value: unknown) => unknown): LighthouseValue<unknown> {
  const mount = svelteMount()
  const read = follow(
    forApp(mount.app).lighthouse<unknown>(key),
    mount.hydrating ? serverValue(mount.app, key) : undefined,
  )
  return {
    get current() {
      const value = read()
      return select ? select(value) : value
    },
  }
}

/**
 * Whether a call of one of the beacon's tasks runs now, whichever app made it (`cart.pending`), as `.current`: for a
 * spinner or a disabled button. Call it while the component initialises. Never while the server renders
 */
export function useLighthousePending(key: keyof MarinerState | (string & {})): LighthouseValue<boolean> {
  const mount = svelteMount()
  const read = follow(pendingOf(forApp(mount.app), key), mount.hydrating ? { value: false } : undefined)
  return {
    get current() {
      return read() === true
    },
  }
}

/**
 * Calls `listener` for each `emit(name, …)` on the page while the component is mounted (from its mount on). Call it
 * while the component initialises (its `<script>`)
 */
export function useLighthouseEvent<N extends keyof MarinerEvents>(
  name: N,
  listener: (payload: MarinerEvents[N], meta: EventMeta) => void,
): void
export function useLighthouseEvent<T = unknown, N extends string = string>(
  name: UndeclaredEvent<N>,
  listener: (payload: T, meta: EventMeta) => void,
): void
export function useLighthouseEvent(name: string, listener: (payload: unknown, meta: EventMeta) => void): void {
  const { app } = svelteMount()
  onMount(() => forApp(app).on(name, listener))
}
