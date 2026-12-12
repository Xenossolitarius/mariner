// `mariner-fe/lighthouse/vue`: Lighthouse in Vue components. Imports vue and the core by its package name (kept
// external in the build, so the app's copy of the core, or the page's shared one, is the one used), nothing else.
// What a component does is attributed to its app: the name `createVueNavigator` provides for each mount
import {
  computed,
  type ComputedRef,
  getCurrentInstance,
  getCurrentScope,
  hasInjectionContext,
  inject,
  onMounted,
  onScopeDispose,
  shallowRef,
} from 'vue'
import {
  type Beacon,
  type EventMeta,
  forApp,
  type Lighthouse,
  type Readable,
  serverValue,
  type StateBeacon,
  type Stop,
  type UndeclaredEvent,
  type UndeclaredKey,
  type ValueOf,
} from 'mariner-fe/lighthouse'

/** What `createVueNavigator` provides the mount's app name as (`Symbol.for`: the same key in every copy) */
const APP = Symbol.for('mariner.app')

/** The component's app: the name its Vue app provides (`createVueNavigator`), else null (the page's) */
const appOf = () => (hasInjectionContext() ? inject<string | null>(APP, null) : null)

/** Lighthouse as the component's app (see {@link appOf}) */
const attributed = (): Lighthouse => forApp(appOf())

/** Whether a task of the beacon runs; never, when the page's Lighthouse is an older copy that knows no tasks */
const pendingOf = (lighthouse: Lighthouse, key: string): Readable<unknown> =>
  (lighthouse.lighthouse<unknown>(key) as Partial<Beacon<unknown>>).pending ?? lighthouse.computed(() => false)

/**
 * Whether the component is hydrating: Vue adopted a server node for it (its vnode has one before it mounts), so it
 * starts from what the app's server render read, until it mounted
 */
const hydrating = () => !!getCurrentInstance()?.vnode.el

/**
 * What `source` holds, as a ref, until the component (or the effect scope) is gone. `server`: what it starts from
 * until the component mounted, then the page's value
 */
const follow = (source: Readable<unknown>, server: { value: unknown } | undefined) => {
  // A shallow ref: the value as the beacon holds it (never made reactive), set again for each change
  const value = shallowRef(server ? server.value : source.peek())
  // A server render (no document) renders the value once: no subscription, which nothing would end there
  if (typeof document !== 'undefined') {
    let held = !!server
    const stop = source.subscribe((next) => {
      if (!held) value.value = next
    })
    if (held)
      onMounted(() => {
        held = false
        value.value = source.peek()
      })
    if (getCurrentScope()) onScopeDispose(stop)
  }
  return value
}

/**
 * The value of the beacon `key` as a read-only ref (`select`: what the component uses of it, computed again only for
 * another value): reading `.value` makes it a dependency of the component's render, a `computed`, a `watch`. Write
 * through the beacon's actions (`lighthouse(key).add(item)`), or its `set` for its owners. The subscription ends with
 * the component (or the effect scope it was called in)
 */
export function useLighthouse<K extends keyof MarinerState>(key: K): ComputedRef<ValueOf<StateBeacon<K>>>
export function useLighthouse<K extends keyof MarinerState, S>(
  key: K,
  select: (value: ValueOf<StateBeacon<K>>) => S,
): ComputedRef<S>
export function useLighthouse<T = unknown, K extends string = string>(key: UndeclaredKey<K>): ComputedRef<T>
export function useLighthouse<T = unknown, S = T, K extends string = string>(
  key: UndeclaredKey<K>,
  select: (value: T) => S,
): ComputedRef<S>
export function useLighthouse(key: string, select?: (value: unknown) => unknown): ComputedRef<unknown> {
  const app = appOf()
  const value = follow(forApp(app).lighthouse<unknown>(key), hydrating() ? serverValue(app, key) : undefined)
  return computed(() => (select ? select(value.value) : value.value))
}

/**
 * Whether a call of one of the beacon's tasks runs now, whichever app made it (`cart.pending`), as a read-only ref: for
 * a spinner or a disabled button. Never while the server renders
 */
export function useLighthousePending(key: keyof MarinerState | (string & {})): ComputedRef<boolean> {
  const value = follow(pendingOf(attributed(), key), hydrating() ? { value: false } : undefined)
  return computed(() => value.value === true)
}

/**
 * Calls `listener` for each `emit(name, …)` on the page until the component (or the effect scope it was called in)
 * is gone. Returns the function that removes it sooner
 */
export function useLighthouseEvent<N extends keyof MarinerEvents>(
  name: N,
  listener: (payload: MarinerEvents[N], meta: EventMeta) => void,
): Stop
export function useLighthouseEvent<T = unknown, N extends string = string>(
  name: UndeclaredEvent<N>,
  listener: (payload: T, meta: EventMeta) => void,
): Stop
export function useLighthouseEvent(name: string, listener: (payload: unknown, meta: EventMeta) => void): Stop {
  const off = attributed().on(name, listener)
  if (getCurrentScope()) onScopeDispose(off)
  return off
}
