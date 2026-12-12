import {
  type Component,
  flushSync,
  hydrate as svelteHydrate,
  mount as svelteMount,
  unmount as svelteUnmount,
} from 'svelte'
// Mariner's root component, shipped as Svelte source: the app's Svelte compiles it (an error boundary is a template's)
import MarinerRoot from 'mariner-fe/navigator/svelte/MarinerRoot.svelte'
import { appName, knownAppName, measure, nextInstance, now, reportError } from './instrument'
import { mountContext, type SvelteMount } from './svelte-app'
import { resolveTarget } from './target'
import type { AnyProps, MountErrorPhase, MountedNavigator, Navigator } from './types'

// The contract's types, from the adapter too: a navigator's declarations can name them by the module it imports
export type {
  AnyProps,
  MountErrorDetail,
  MountErrorPhase,
  MountedNavigator,
  Navigator,
  NavigatorErrorDetail,
  NavigatorErrorPhase,
  NavigatorProps,
  RenderContext,
  RenderResult,
} from './types'

// An island inside a Svelte app (client-only), the same on the server
export { default as MarinerIsland } from 'mariner-fe/navigator/svelte/MarinerIsland.svelte'
export type { MarinerIslandProps } from 'mariner-fe/navigator/svelte/MarinerIsland.svelte'
export type { IslandTagOptions } from './island-tag'

export type SvelteNavigatorOptions = {
  /**
   * The app's name in `mariner:error`, the performance measures (`mariner:{name}:mount`), Lighthouse and Helm.
   * Mariner's builds and `sail dev` give it the app's own name: set it only for another one. Without either, the
   * `name` of the `<mariner-island>` it mounts in, else `navigator`
   */
  name?: string
  /** Contexts every mount of the app starts with (`getContext(key)` in its components), as `mount`'s `context` */
  context?: ReadonlyMap<unknown, unknown>
}

/** What `MarinerRoot.svelte` takes and gives back */
type RootProps = { app: Component<AnyProps>; initial: AnyProps; onerror?: (error: unknown) => void }
type Root = { update(props: AnyProps): void }
const root = MarinerRoot as unknown as Component<RootProps, Root>
/** Svelte's `mount` or `hydrate`, as the adapter calls them */
type Start = (
  component: Component<RootProps, Root>,
  options: { target: Element; props: RootProps; context: Map<unknown, unknown> },
) => Root

/** Svelte's hydration markers: a block's start (the first of a component's HTML) */
const HYDRATION_START = '['

/** The first node of the server's HTML Svelte hydrates from: its `<!--[-->` */
const hydrationStart = (element: Element) =>
  [...element.childNodes].find((node) => node.nodeType === 8 && (node as Comment).data === HYDRATION_START)

/**
 * Svelte's effects, run at once (`flushSync`): what fails in them fails the mount or the update, as the app is on the
 * page when it returns. Not inside one of Svelte's own effects (a mount started there: a navigator mounting another
 * app), where Svelte runs them when its flush goes on
 */
const flush = () => {
  try {
    flushSync()
  } catch (error) {
    if (!(error instanceof Error && error.message.includes('flush_sync_in_effect'))) throw error
  }
}

/**
 * One instance of the app on `target`: `mount` renders it (`mount`), `hydrate` adopts the server's HTML (`hydrate`).
 * Everything else is the same
 */
const start = (
  component: Component<AnyProps>,
  options: SvelteNavigatorOptions,
  target: string | Element,
  props: AnyProps | undefined,
  hydrating: boolean,
): MountedNavigator<AnyProps> => {
  const element = resolveTarget(target)
  const name = appName(options.name, element)
  const instance = nextInstance(name)
  const first: MountErrorPhase = hydrating ? 'hydrate' : 'mount'
  const report = (phase: MountErrorPhase, error: unknown, info?: string) =>
    reportError(element, { app: name, instance, phase, error, ...(info && { info }) })
  // What the target holds (a fallback, server HTML): shown again when the app fails. Hydrating adopts the server's
  // nodes, so it keeps a copy of them as they were. Svelte mounts after what a target holds: a mount starts on an
  // empty target, the fallback's nodes kept
  const fallback = hydrating ? [...element.childNodes].map((node) => node.cloneNode(true)) : [...element.childNodes]
  if (!hydrating) element.replaceChildren()
  // Hydrating, Svelte starts from the server's first marker. A mismatch makes it clear the target and mount: the
  // marker is gone then
  const server = hydrating ? hydrationStart(element) : undefined
  const begin = now()
  // `starting` until the mount returned, `running` after it, `gone` once unmounted or failed
  let state: 'starting' | 'running' | 'gone' = 'starting'
  let failure: { error: unknown } | undefined
  let app: Root | undefined

  /** The app is broken: unmounted (once Svelte is done), the fallback back on the target */
  const takeDown = () => {
    const running = app
    app = undefined
    try {
      if (running) void svelteUnmount(running)
    } catch {
      // The fallback goes back either way
    }
    element.replaceChildren(...fallback)
  }

  // The boundary around the app: an error of a render, an effect or a lifecycle function once the app was created.
  // While it starts, the start fails with it; once it runs, it is a `render` error, and the app comes off the page
  const onerror = (error: unknown) => {
    if (state === 'starting') {
      failure ??= { error }
      return
    }
    if (state !== 'running') return
    state = 'gone'
    report('render', error)
    // Svelte is flushing: unmount the app once it is done
    queueMicrotask(takeDown)
  }

  const mount: SvelteMount = { app: knownAppName(options.name, element), hydrating }
  const context = mountContext(options.context, mount)
  /** One attempt: Svelte's `mount` or `hydrate` of Mariner's root, its effects run */
  const run = (attempt: Start) => {
    failure = undefined
    try {
      const rootProps: RootProps = { app: component, initial: { ...props }, onerror }
      app = attempt(root, { target: element, props: rootProps, context })
      flush()
    } catch (error) {
      failure ??= { error }
    }
  }

  // Why hydrating failed when a mount then worked: server HTML Svelte could not take
  let discarded: { error: unknown } | undefined
  if (hydrating) {
    run(svelteHydrate)
    // What Svelte creates from now on is mounted, not hydrated
    mount.hydrating = false
    if (failure) {
      // Svelte, hydrating inside Mariner's boundary, gives it what fails there: the app's error, or a DOM error of
      // HTML that does not match. As Svelte does when hydrating throws, the app is mounted again in its place: an
      // app that fails again failed
      discarded = failure
      const running = app
      app = undefined
      try {
        if (running) void svelteUnmount(running)
      } catch {
        // Mounted again either way
      }
      element.replaceChildren()
      run(svelteMount)
    }
  } else run(svelteMount)
  mount.hydrating = false

  if (failure) {
    state = 'gone'
    takeDown()
    report(first, failure.error)
    return { update() {}, unmount() {} }
  }
  state = 'running'
  measure(name, first, begin, instance, element)
  // The server's HTML did not match: Svelte threw it away and rendered the app again (the app runs on)
  if (hydrating && (discarded || !(server && element.contains(server)))) {
    report(
      'hydrate',
      new Error(
        server
          ? "Hydration mismatch: Svelte rendered the app again over the server's HTML"
          : "Hydration mismatch: the target holds no server HTML of Svelte's (no <!--[--> marker)",
        discarded && { cause: discarded.error },
      ),
      'mismatch',
    )
  }

  return {
    update(next) {
      if (state !== 'running' || !app) return
      const at = now()
      try {
        app.update({ ...next })
        flush()
      } catch (error) {
        report('update', error)
        return
      }
      if (state === 'running') measure(name, 'update', at, instance, element)
    },
    unmount() {
      if (state !== 'running') return
      state = 'gone'
      const at = now()
      const running = app
      app = undefined
      try {
        if (running) void svelteUnmount(running)
      } catch (error) {
        report('unmount', error)
      }
      measure(name, 'unmount', at, instance, element)
    },
  }
}

/**
 * A navigator rendering a Svelte 5 component. Each `mount` mounts the component on its target (Svelte's `mount`,
 * the target's content replaced), so a page can mount it several times; `update` gives it new props (as a whole: a
 * key left out is gone), and the component keeps its state. Svelte renders at once (its effects flushed: `flushSync`),
 * so the app is on the page when `mount()` returns.
 *
 * It never takes the page down: the component renders inside an error boundary (`<svelte:boundary>`, in Mariner's
 * root component, `MarinerRoot.svelte`, which the app's Svelte compiles). An error while it starts puts back what the
 * target held before `mount()` and dispatches a `mariner:error` event on the target (phase `mount`); a render, effect
 * or lifecycle error later is phase `render`, and the app comes off the page the same way. `mount()` throws only when
 * the target matches nothing. It measures `mariner:{name}:mount`, `:update` and `:unmount` (`performance.measure`).
 * `getContext(Symbol.for('mariner.app'))` is the mount (the Svelte bindings read it); `options.context` adds the app's
 * own contexts to every mount.
 *
 * Server rendering (experimental): `hydrate(target, props)` starts the app on a target holding the HTML the server
 * rendered for these props (Svelte's `hydrate`; `$props.id()` reads the ids the server wrote) and adopts it; it
 * measures `mariner:{name}:hydrate`. Svelte cannot take server HTML that does not match: it renders the app again in
 * its place, a `mariner:error` with `phase: 'hydrate'` and `info: 'mismatch'` (the app runs on). When hydrating
 * fails, the target gets the server's HTML back as it was. `render` is in `mariner-fe/navigator/svelte/server`, the
 * same navigator for the server.
 *
 * Props are the component's (`App.svelte`'s `$props()`), or given explicitly:
 * `createSvelteNavigator<{ title?: string }>(App)`. Svelte 5
 */
export function createSvelteNavigator<Props extends object = Record<string, never>>(
  component: Component<Props, Record<string, unknown>>,
  options: SvelteNavigatorOptions = {},
): Navigator<Props> {
  const app = component as unknown as Component<AnyProps>
  const navigator: Navigator<AnyProps> = {
    mount: (target, props) => start(app, options, target, props, false),
    hydrate: (target, props) => start(app, options, target, props, true),
  }
  return navigator as unknown as Navigator<Props>
}
