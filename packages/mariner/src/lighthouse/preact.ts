// `mariner-fe/lighthouse/preact`: Lighthouse in Preact components. Imports preact and the core by its package name
// (kept external in the build, so the app's copy of the core, or the page's shared one, is the one used), and the
// context `createPreactNavigator` provides the mount with (a chunk the adapter and the bindings share): what a
// component does is attributed to that mount's app
import { useContext, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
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
import { AppContext } from '../navigator/preact-app'

/** Whether a task of the beacon runs; never, when the page's Lighthouse is an older copy that knows no tasks */
const pendingOf = (lighthouse: Lighthouse, key: string): Readable<unknown> =>
  (lighthouse.lighthouse<unknown>(key) as Partial<Beacon<unknown>>).pending ?? lighthouse.computed(() => false)

/**
 * What `source` holds (`select`: of it), the component rendering again when that changes. `server`: what it starts
 * from while hydrating
 */
const useFollowed = (
  source: Readable<unknown>,
  server: { value: unknown } | undefined,
  select?: (value: unknown) => unknown,
): unknown => {
  const latest = useRef(select)
  latest.current = select
  // The value the component shows: hydrating, what the server render read, else the page's
  const shown = useRef<{ source: unknown; value: unknown } | null>(null)
  if (shown.current?.source !== source) {
    const first = shown.current === null ? server : undefined
    shown.current = { source, value: first ? first.value : source.peek() }
  }
  const [, rendered] = useState(0)

  // Subscribed once the component is in the page (its first call: the page's value now, which may differ from the
  // server's), rendering again only for a value whose selection differs from the one shown
  useLayoutEffect(
    () =>
      source.subscribe((value) => {
        const current = shown.current!
        const before = current.value
        current.value = value
        if (Object.is(before, value)) return
        const pick = latest.current
        if (pick && Object.is(pick(before), pick(value))) return
        rendered((count) => count + 1)
      }),
    [source],
  )

  const value = shown.current.value
  return select ? select(value) : value
}

/**
 * The value of the beacon `key`, shared by the whole page (`select`: what the component renders of it): the
 * component renders again when it changes (`Object.is`), with `select` only when the selected result does. Write
 * through the beacon's actions (`lighthouse(key).add(item)`, from `mariner-fe/lighthouse`), or its `set` for its
 * owners. Hydrating, it starts from what the app's server render read (`serverValue`), then shows the page's value
 */
export function useLighthouse<K extends keyof MarinerState>(key: K): ValueOf<StateBeacon<K>>
export function useLighthouse<K extends keyof MarinerState, S>(key: K, select: (value: ValueOf<StateBeacon<K>>) => S): S
export function useLighthouse<T = unknown, K extends string = string>(key: UndeclaredKey<K>): T
export function useLighthouse<T = unknown, S = T, K extends string = string>(
  key: UndeclaredKey<K>,
  select: (value: T) => S,
): S
export function useLighthouse(key: string, select?: (value: unknown) => unknown): unknown {
  const mount = useContext(AppContext)
  // Once per app and key, not each render
  const beacon = useMemo(() => forApp(mount.app).lighthouse<unknown>(key), [mount.app, key])
  return useFollowed(beacon, mount.hydrating ? serverValue(mount.app, key) : undefined, select)
}

/**
 * Whether a call of one of the beacon's tasks runs now, whichever app made it (`cart.pending`): for a spinner or a
 * disabled button. Never while the server renders
 */
export function useLighthousePending(key: keyof MarinerState | (string & {})): boolean {
  const mount = useContext(AppContext)
  const pending = useMemo(() => pendingOf(forApp(mount.app), key), [mount.app, key])
  return useFollowed(pending, mount.hydrating ? { value: false } : undefined) === true
}

/**
 * Calls `listener` for each `emit(name, …)` on the page while the component is mounted: always the listener of the
 * last render (no re-subscription when it changes), subscribed in a layout effect (Preact runs `useEffect` after the
 * next frame): it hears what is emitted once the render that subscribed it committed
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
  const { app } = useContext(AppContext)
  const latest = useRef(listener)
  latest.current = listener
  useLayoutEffect(
    () => forApp(app).on(name, (payload: unknown, meta: EventMeta) => latest.current(payload, meta)),
    [app, name],
  )
}
