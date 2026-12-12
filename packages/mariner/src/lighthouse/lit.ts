// `mariner-fe/lighthouse/lit`: Lighthouse in Lit elements, as reactive controllers. Imports the core by its package
// name (kept external in the build, so the app's copy of the core, or the page's shared one, is the one used), Lit's
// types only, and the mount lookup the adapter shares (a chunk of its own): what an element does is attributed to the
// app of the mount it is in (found up the composed tree from the element, through shadow roots)
import type { ReactiveController, ReactiveControllerHost } from 'lit'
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
import { litMount } from '../navigator/lit-app'

/** A Lit element: a controller's host */
export type LitHost = ReactiveControllerHost & object

/** What `useLighthouse` gives: the beacon's value (or the selection) the element shows, read in its `render` */
export type LighthouseValue<T> = { readonly value: T }

/** Whether the host's next render adopts the server's shadow DOM (Lit's hydration support notes it) */
const hydrating = (host: LitHost) => (host as { _$needsHydration?: boolean })._$needsHydration === true

/** Whether the host rendered once already (a host connected again: what a controller follows starts again at once) */
const updated = (host: LitHost) => (host as { hasUpdated?: boolean }).hasUpdated === true

/** Whether a task of the beacon runs; never, when the page's Lighthouse is an older copy that knows no tasks */
const pendingOf = (lighthouse: Lighthouse, key: string): Readable<unknown> =>
  (lighthouse.lighthouse<unknown>(key) as Partial<Beacon<unknown>>).pending ?? lighthouse.computed(() => false)

/** What a controller follows, found once its element's app is known */
type Followed = {
  source(lighthouse: Lighthouse): Readable<unknown>
  /** What the app's server render read, which a hydrating element starts from */
  server(app: string | null): { value: unknown } | undefined
}

class LighthouseController implements ReactiveController, LighthouseValue<unknown> {
  readonly #host: LitHost
  readonly #followed: Followed
  readonly #select: ((value: unknown) => unknown) | undefined
  #source: Readable<unknown> | undefined
  #value: unknown
  #shown: unknown
  /** Showing what the app's server render read (the first render hydrating), until it is in the page */
  #server = false
  #stop: (() => void) | undefined

  constructor(host: LitHost, followed: Followed, select?: (value: unknown) => unknown) {
    this.#host = host
    this.#followed = followed
    this.#select = select
    host.addController(this)
  }

  /** What it follows and its value, once: when the element first renders (its mount is known by then) */
  #attach(): Readable<unknown> {
    if (this.#source) return this.#source
    const { app } = litMount(this.#host)
    const source = this.#followed.source(forApp(app))
    this.#source = source
    const server = hydrating(this.#host) ? this.#followed.server(app) : undefined
    this.#server = server !== undefined
    this.#value = server ? server.value : source.peek()
    this.#shown = this.#select ? this.#select(this.#value) : this.#value
    return source
  }

  get value() {
    this.#attach()
    return this.#shown
  }

  /** Follows its source (from the first update on: never on the server), showing what changed meanwhile */
  #follow() {
    const source = this.#attach()
    this.#stop ??= source.subscribe((next) => this.#show(next))
    this.#show(source.peek())
  }

  /** The source's value now: the element updates when what it shows changes */
  #show(next: unknown) {
    if (Object.is(next, this.#value)) return
    this.#value = next
    if (this.#server) return
    this.#selected(true)
  }

  #selected(request: boolean) {
    const selected = this.#select ? this.#select(this.#value) : this.#value
    if (Object.is(selected, this.#shown)) return
    this.#shown = selected
    if (request) this.#host.requestUpdate()
  }

  hostConnected() {
    if (updated(this.#host)) this.#follow()
  }

  hostUpdate() {
    this.#follow()
  }

  hostUpdated() {
    if (!this.#server) return
    // Hydrated: the page's value from now on (an update after this one, not inside it)
    this.#server = false
    queueMicrotask(() => this.#selected(true))
  }

  hostDisconnected() {
    this.#stop?.()
    this.#stop = undefined
  }
}

/**
 * The value of the beacon `key`, shared by the whole page (`select`: what the element shows of it), as a controller
 * of the element `host`: read `.value` in its `render`; the element updates when it changes (`Object.is`; with
 * `select`, only when the selected result does). Make it as the element is made
 * (`#cart = useLighthouse(this, 'cart')`). Write through the beacon's actions (`lighthouse(key).add(item)`, from
 * `mariner-fe/lighthouse`), or its `set` for its owners. Hydrating, it starts from what the app's server render read
 * (`serverValue`), then shows the page's value
 */
export function useLighthouse<K extends keyof MarinerState>(
  host: LitHost,
  key: K,
): LighthouseValue<ValueOf<StateBeacon<K>>>
export function useLighthouse<K extends keyof MarinerState, S>(
  host: LitHost,
  key: K,
  select: (value: ValueOf<StateBeacon<K>>) => S,
): LighthouseValue<S>
export function useLighthouse<T = unknown, K extends string = string>(
  host: LitHost,
  key: UndeclaredKey<K>,
): LighthouseValue<T>
export function useLighthouse<T = unknown, S = T, K extends string = string>(
  host: LitHost,
  key: UndeclaredKey<K>,
  select: (value: T) => S,
): LighthouseValue<S>
export function useLighthouse(
  host: LitHost,
  key: string,
  select?: (value: unknown) => unknown,
): LighthouseValue<unknown> {
  return new LighthouseController(
    host,
    { source: (lighthouse) => lighthouse.lighthouse<unknown>(key), server: (app) => serverValue(app, key) },
    select,
  )
}

/**
 * Whether a call of one of the beacon's tasks runs now, whichever app made it (`cart.pending`), as a controller of the
 * element `host` (its `.value`): for a spinner or a disabled button. Never while the server renders
 */
export function useLighthousePending(host: LitHost, key: keyof MarinerState | (string & {})): LighthouseValue<boolean> {
  return new LighthouseController(
    host,
    { source: (lighthouse) => pendingOf(lighthouse, key), server: () => ({ value: false }) },
    (pending) => pending === true,
  ) as LighthouseValue<boolean>
}

class EventController implements ReactiveController {
  readonly #host: LitHost
  readonly #listen: () => () => void
  #stop: (() => void) | undefined

  constructor(host: LitHost, listen: (app: string | null) => () => void) {
    this.#host = host
    this.#listen = () => listen(litMount(host).app)
    host.addController(this)
  }

  hostConnected() {
    if (updated(this.#host)) this.#stop ??= this.#listen()
  }

  hostUpdate() {
    this.#stop ??= this.#listen()
  }

  hostDisconnected() {
    this.#stop?.()
    this.#stop = undefined
  }
}

/**
 * Calls `listener` for each `emit(name, …)` on the page while the element `host` is in it (from its first update):
 * make it as the element is made
 */
export function useLighthouseEvent<N extends keyof MarinerEvents>(
  host: LitHost,
  name: N,
  listener: (payload: MarinerEvents[N], meta: EventMeta) => void,
): void
export function useLighthouseEvent<T = unknown, N extends string = string>(
  host: LitHost,
  name: UndeclaredEvent<N>,
  listener: (payload: T, meta: EventMeta) => void,
): void
export function useLighthouseEvent(
  host: LitHost,
  name: string,
  listener: (payload: unknown, meta: EventMeta) => void,
): void {
  new EventController(host, (app) => forApp(app).on(name, listener))
}
