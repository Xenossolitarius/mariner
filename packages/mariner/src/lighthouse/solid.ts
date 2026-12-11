// `mariner-fe/lighthouse/solid`: Lighthouse in Solid 2 components. Imports solid-js and the core by its package name
// (kept external in the build, so the app's copy of the core, or the page's shared one, is the one used), and the
// context `createSolidNavigator` provides the mount with (a chunk the adapter and the bindings share): what a
// component does is attributed to that mount's app
import { type Accessor, createSignal, onSettled } from 'solid-js'
import {
  type EventMeta,
  forApp,
  serverValue,
  type StateBeacon,
  type UndeclaredEvent,
  type UndeclaredKey,
  type ValueOf,
} from 'mariner-fe/lighthouse'
import { solidMount } from '../navigator/solid-app'

/**
 * The value of the beacon `key`, shared by the whole page (`select`: what the component shows of it), as an accessor:
 * what reads it (in JSX, a memo, an effect) follows it when it changes (`Object.is`; with `select`, only when the
 * selected result does). Call it while the component runs. Write through the beacon's actions
 * (`lighthouse(key).add(item)`, from `mariner-fe/lighthouse`), or its `set` for its owners. Hydrating, it starts from
 * what the app's server render read (`serverValue`), then shows the page's value once the component settled
 */
export function useLighthouse<K extends keyof MarinerState>(key: K): Accessor<ValueOf<StateBeacon<K>>>
export function useLighthouse<K extends keyof MarinerState, S>(
  key: K,
  select: (value: ValueOf<StateBeacon<K>>) => S,
): Accessor<S>
export function useLighthouse<T = unknown, K extends string = string>(key: UndeclaredKey<K>): Accessor<T>
export function useLighthouse<T = unknown, S = T, K extends string = string>(
  key: UndeclaredKey<K>,
  select: (value: T) => S,
): Accessor<S>
export function useLighthouse(key: string, select?: (value: unknown) => unknown): Accessor<unknown> {
  const mount = solidMount()
  const beacon = forApp(mount.app).lighthouse<unknown>(key)
  // The beacon's value the component shows: hydrating, what the server render read, else the page's
  const server = mount.hydrating ? serverValue(mount.app, key) : undefined
  let value = server ? server.value : beacon.peek()
  let shown = select ? select(value) : value
  // What reads it depends on this: a change of what it shows
  const [version, setVersion] = createSignal(0)

  // Subscribed once the component settled (its first call: the page's value now, which may differ from the
  // server's), following only a value whose selection differs from the one shown. Never on the server
  onSettled(() =>
    beacon.subscribe((next) => {
      if (Object.is(next, value)) return
      value = next
      const selected = select ? select(next) : next
      if (Object.is(selected, shown)) return
      shown = selected
      setVersion((count) => count + 1)
    }),
  )

  return () => {
    version()
    return shown
  }
}

/**
 * Calls `listener` for each `emit(name, …)` on the page while the component is in it (from when it settled). Call it
 * while the component runs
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
  const { app } = solidMount()
  onSettled(() => forApp(app).on(name, listener))
}
