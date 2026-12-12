// `mariner-fe/lighthouse/react`: Lighthouse in React components. Imports react and the core by its package name
// (kept external in the build, so the app's copy of the core, or the page's shared one, is the one used), and the
// context `createReactNavigator` provides the mount's app with (a chunk both entries share): what a component
// does is attributed to that app
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react'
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
import { AppContext } from '../navigator/react-app'

/** Lighthouse as the component's app: the one `createReactNavigator` names, else the page's */
const useAttributed = (): Lighthouse => forApp(useContext(AppContext))

/** Whether a task of the beacon runs; never, when the page's Lighthouse is an older copy that knows no tasks */
const pendingOf = (lighthouse: Lighthouse, key: string): Readable<unknown> =>
  (lighthouse.lighthouse<unknown>(key) as Partial<Beacon<unknown>>).pending ?? lighthouse.computed(() => false)

/** The server's value for `pending`: no task runs while it renders */
const notPending = () => ({ value: false })

/**
 * What `source` holds (`select`: of it), the component rendering again when that changes. `server`: what it hydrates
 * with, if not the page's value. Each the same function until what it reads is another
 */
const useFollowed = (
  source: Readable<unknown>,
  server: () => { value: unknown } | undefined,
  select?: (value: unknown) => unknown,
): unknown => {
  // React hears of a change a microtask later, once per microtask: a write during a render (another app's, an
  // action called while React renders) never updates another component while React renders
  const subscribe = useCallback(
    (changed: () => void) => {
      let first = true
      let live = true
      let queued = false
      const stop = source.subscribe(() => {
        if (first) return void (first = false)
        if (queued) return
        queued = true
        queueMicrotask(() => {
          queued = false
          if (live) changed()
        })
      })
      return () => {
        live = false
        stop()
      }
    },
    [source],
  )

  // The selected value, computed again only for another value: the same snapshot while the beacon holds the same one
  const snapshot = useMemo(() => {
    let read = false
    let input: unknown
    let output: unknown
    return () => {
      const value = source.peek()
      if (!read || !Object.is(value, input)) {
        read = true
        input = value
        output = select ? select(value) : value
      }
      return output
    }
  }, [source, select])

  // Hydrating (and on the server): what the app's server render read (`serverValue`: its state script's), else the
  // page's value. React hydrates with it, then renders the page's value; a mount never asks for it
  const serverSnapshot = useMemo(() => {
    let found: { value: unknown } | undefined | null = null
    let output: unknown
    return () => {
      if (found === null) {
        found = server()
        if (found) output = select ? select(found.value) : found.value
      }
      return found ? output : snapshot()
    }
  }, [server, select, snapshot])

  return useSyncExternalStore(subscribe, snapshot, serverSnapshot)
}

/**
 * The value of the beacon `key`, shared by the whole page (`select`: what the component renders of it): the
 * component renders again when it changes (`Object.is`), with `select` only when the selected result does. Write
 * through the beacon's actions (`lighthouse(key).add(item)`, from `mariner-fe/lighthouse`), or its `set` for its
 * owners
 */
export function useLighthouse<K extends keyof MarinerState>(key: K): ValueOf<StateBeacon<K>>
export function useLighthouse<K extends keyof MarinerState, S>(key: K, select: (value: ValueOf<StateBeacon<K>>) => S): S
export function useLighthouse<T = unknown, K extends string = string>(key: UndeclaredKey<K>): T
export function useLighthouse<T = unknown, S = T, K extends string = string>(
  key: UndeclaredKey<K>,
  select: (value: T) => S,
): S
export function useLighthouse(key: string, select?: (value: unknown) => unknown): unknown {
  const app = useContext(AppContext)
  const lighthouse = forApp(app)
  // Once per app and key, not each render
  const beacon = useMemo(() => lighthouse.lighthouse<unknown>(key), [lighthouse, key])
  const server = useCallback(() => serverValue(app, key), [app, key])
  return useFollowed(beacon, server, select)
}

/**
 * Whether a call of one of the beacon's tasks runs now, whichever app made it (`cart.pending`): for a spinner or a
 * disabled button. Never while the server renders
 */
export function useLighthousePending(key: keyof MarinerState | (string & {})): boolean {
  const lighthouse = useAttributed()
  const pending = useMemo(() => pendingOf(lighthouse, key), [lighthouse, key])
  return useFollowed(pending, notPending) === true
}

/**
 * Calls `listener` for each `emit(name, …)` on the page while the component is mounted: always the listener of the
 * last render (no re-subscription when it changes), subscribed in an effect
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
  const lighthouse = useAttributed()
  const latest = useRef(listener)
  useLayoutEffect(() => {
    latest.current = listener
  })
  useEffect(
    () => lighthouse.on(name, (payload: unknown, meta: EventMeta) => latest.current(payload, meta)),
    [lighthouse, name],
  )
}
