// `mariner-fe/lighthouse/react`: Lighthouse in React components. Imports react and the core by its package name
// (kept external in the build, so the app's copy of the core, or the page's shared one, is the one used), and the
// context `createReactNavigator` provides the mount's app with (a chunk both entries share): what a component
// does is attributed to that app
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import {
  type EventMeta,
  forApp,
  type Lighthouse,
  type UndeclaredEvent,
  type UndeclaredKey,
} from 'mariner-fe/lighthouse'
import { AppContext } from '../navigator/react-app'

/** Sets the slice, as `useState`'s setter: a value, or a function of the current one (so a function value cannot be set) */
export type SetLighthouse<T> = (value: T | ((current: T) => T)) => void

/**
 * `useLighthouse`'s options: `init` gives the slice its first value when it has none, `owner` claims it, `select`
 * picks what the component renders from the value: it renders again only when that changes (`Object.is`)
 */
export type UseLighthouseOptions<T, S = T> = { init?: () => T; owner?: true | string; select?: (value: T) => S }

/** Lighthouse as the component's app: the one `createReactNavigator` names, else the page's */
const useAttributed = (): Lighthouse => forApp(useContext(AppContext))

/**
 * The slice `key` as `[value, set]`, like `useState`, shared by the whole page: the component renders again when
 * the value changes (`Object.is`), or with `select` when the selected value does. Shallow, as the slice: set a new
 * value, never change the one it holds
 */
export function useLighthouse<K extends keyof MarinerState, S = MarinerState[K]>(
  key: K,
  options: UseLighthouseOptions<MarinerState[K], S> & { init: () => MarinerState[K] },
): [S, SetLighthouse<MarinerState[K]>]
export function useLighthouse<K extends keyof MarinerState, S = MarinerState[K] | undefined>(
  key: K,
  options?: UseLighthouseOptions<MarinerState[K] | undefined, S>,
): [S, SetLighthouse<MarinerState[K] | undefined>]
export function useLighthouse<T = unknown, S = T, K extends string = string>(
  key: UndeclaredKey<K>,
  options: UseLighthouseOptions<T, S> & { init: () => T },
): [S, SetLighthouse<T>]
export function useLighthouse<T = unknown, S = T | undefined, K extends string = string>(
  key: UndeclaredKey<K>,
  options?: UseLighthouseOptions<T | undefined, S>,
): [S, SetLighthouse<T | undefined>]
export function useLighthouse(
  key: string,
  options: UseLighthouseOptions<unknown> = {},
): [unknown, SetLighthouse<unknown>] {
  const lighthouse = useAttributed()
  const { init, owner, select } = options
  // Once per app, key and owner (not each render: a refused claim is reported once); `init` applies when the slice
  // has no value yet, whoever created it
  const slice = useMemo(
    () => lighthouse.lighthouse(key, init, owner === undefined ? undefined : { owner }),
    // Not `init`: it gives the first value only (an inline function is new on every render)
    [lighthouse, key, owner],
  )

  // React hears of a change a microtask later, once per microtask: a write during a render (an `init`, another
  // app's) never updates another component while React renders
  const subscribe = useCallback(
    (changed: () => void) => {
      let first = true
      let live = true
      let queued = false
      const stop = slice.subscribe(() => {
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
    [slice],
  )

  // The selected value, computed again only for another value: the same snapshot while the slice holds the same one
  const snapshot = useMemo(() => {
    let read = false
    let input: unknown
    let output: unknown
    return () => {
      const value = slice.peek()
      if (!read || !Object.is(value, input)) {
        read = true
        input = value
        output = select ? select(value) : value
      }
      return output
    }
  }, [slice, select])

  const value = useSyncExternalStore(subscribe, snapshot, snapshot)
  const set = useCallback<SetLighthouse<unknown>>(
    (next) => {
      if (typeof next === 'function') slice.update(next as (current: unknown) => unknown)
      else slice.set(next)
    },
    [slice],
  )
  return [value, set]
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
