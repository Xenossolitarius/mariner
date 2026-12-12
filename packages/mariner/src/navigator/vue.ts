import {
  type AllowedComponentProps,
  type App,
  type Component,
  type ComponentCustomProps,
  createApp,
  createSSRApp,
  defineComponent,
  getCurrentInstance,
  h,
  nextTick,
  shallowReactive,
  type VNodeProps,
} from 'vue'
import { appName, knownAppName, measure, nextInstance, now, reportError } from './instrument'
import { ISLAND_ELEMENT, islandAttributes, type IslandTagOptions } from './island-tag'
import { instanceId, resolveTarget, vueIdPrefix } from './target'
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

export type { IslandTagOptions } from './island-tag'

// `MarinerIsland`: an island inside a Vue app (client-only), the same component on the server (the server entry
// re-exports it). Here, not a module of its own: the adapter stays the `navigator/vue` entry's own code, which the
// server entry imports, instead of a chunk the entry re-exports. The app owns the element and its attributes, the
// island runtime its children:
// - hydrating, the element has no children in Vue's tree, so Vue leaves the DOM's alone (the server's fallback, or the
//   app the island already mounted). Not `innerHTML`: Vue hydrates every prop of a custom element, `innerHTML` too
// - mounting (and on the server), its one child is the fallback's text, read once: Vue writes a text child again only
//   when the string changes, and it never does
// - `props` is the attribute (`^props`), the JSON of the props: hydrating, Vue sets each prop again, and the same
//   attribute value changes nothing; a new value is the island's update

/**
 * `<MarinerIsland name="cart" :props="{ currency }" fallback="Loading the cart…" />`: a `<mariner-island>` the app
 * renders, which the island runtime on the page mounts (client-only: the server renders its fallback). New props
 * update the app in it; removing the component removes it. Other attributes (`class`, `style`) fall through
 */
export const MarinerIsland = /* @__PURE__ */ defineComponent(
  <Name extends string = string>(options: IslandTagOptions<Name>) => {
    // Hydrating: Vue gives the component's vnode its server node before setup runs
    const hydrating = !!getCurrentInstance()?.vnode.el
    const { fallback } = options
    return () => {
      const { props, ...attributes } = islandAttributes(options as IslandTagOptions)
      return h(
        ISLAND_ELEMENT,
        props === undefined ? attributes : { ...attributes, '^props': props },
        hydrating ? undefined : fallback,
      )
    }
  },
  { name: 'MarinerIsland', props: ['name', 'src', 'props', 'loading', 'timeout', 'id', 'fallback'] },
)

export type VueNavigatorOptions = {
  /**
   * Runs for each app the navigator creates (one per mount), before it mounts: install plugins and set
   * app-level config there (`(app) => app.use(pinia)`). An `app.config.errorHandler` it sets keeps running
   */
  setup?: (app: App<Element>) => void
  /**
   * The app's name in `mariner:error`, the performance measures (`mariner:{name}:mount`), Lighthouse and Helm.
   * Mariner's builds and `sail dev` give it the app's own name: set it only for another one. Without either, the
   * `name` of the `<mariner-island>` it mounts in, else `navigator`
   */
  name?: string
}

/** What Vue lets every component take (`key`, `ref`, `class`, `style`, …): not part of a navigator's props */
type VuePublicProps = VNodeProps & AllowedComponentProps & ComponentCustomProps

type IsAny<T> = 0 extends 1 & T ? true : false

/**
 * The props a Vue component declares: its instance's `$props` (a component made with `defineComponent`,
 * an SFC) without Vue's own, or a functional component's first parameter. Anything else (an untyped
 * component, a `.vue` file a shim types as `any`) takes any object
 */
export type VueComponentProps<C> =
  IsAny<C> extends true
    ? AnyProps
    : C extends abstract new (...args: never) => { $props: infer P }
      ? DeclaredProps<P>
      : C extends (props: infer P extends object, ...args: never) => unknown
        ? P
        : AnyProps

/**
 * `$props` without Vue's own. `$props` that says nothing (`any` or `unknown`: the shim Vue's templates
 * write, `DefineComponent<{}, {}, any>`) is any object
 */
type DeclaredProps<P> = unknown extends P
  ? AnyProps
  : { [K in keyof P as K extends keyof VuePublicProps ? never : K]: P[K] }

/** A navigator's props: the ones given explicitly, else the component's */
type PropsOf<Props, C> = [Props] extends [never] ? VueComponentProps<C> : Props

/** Replaces `state`'s keys with `next`'s: a key `next` does not have is deleted, so the component sees it gone */
const replaceProps = (state: AnyProps, next: AnyProps) => {
  for (const key of Object.keys(state)) {
    if (!Object.hasOwn(next, key)) Reflect.deleteProperty(state, key)
  }
  Object.assign(state, next)
}

/** Vue's own console line for a warning, when the app has no `warnHandler` of its own */
const vueWarning = (message: string, trace: string) =>
  console.warn(`[Vue warn]: ${message}${trace ? `\n${trace}` : ''}`)

/** What the adapter reads of an app's vue-router: its first navigation, the link `createHelmHistory()` puts on its history */
type AppRouter = {
  isReady?: () => Promise<unknown>
  options?: { history?: Record<symbol, { use?(router: object): void } | undefined> }
}

/**
 * One instance of the app on `target`: `mount` renders it (`createApp`), `hydrate` adopts the server's HTML
 * (`createSSRApp`, whose `mount` hydrates a target with children). Everything else is the same
 */
const start = (
  component: Component,
  options: VueNavigatorOptions,
  target: string | Element,
  props: AnyProps | undefined,
  hydrating: boolean,
): MountedNavigator<AnyProps> => {
  const element = resolveTarget(target)
  const name = appName(options.name, element)
  const instance = nextInstance(name)
  const first: MountErrorPhase = hydrating ? 'hydrate' : 'mount'
  const report = (phase: MountErrorPhase, error: unknown, info?: string) =>
    reportError(element, { app: name, instance, phase, error, ...(info !== undefined && { info }) })
  // What the target holds (a fallback, server HTML): shown again when the first render fails. Hydrating adopts
  // the server's nodes (and fixes what does not match), so it keeps a copy of them as they were
  const fallback = hydrating ? [...element.childNodes].map((node) => node.cloneNode(true)) : [...element.childNodes]
  const state = shallowReactive<AnyProps>({ ...props })
  const begin = now()
  let app: App<Element> | undefined
  let mounting = true
  let failed: { error: unknown; info?: string } | undefined
  let mounted = false
  /** Unmounted before it mounted (while its router got ready) */
  let stopped = false
  /** Its router's first navigation, which hydrating waits for: the route the server rendered */
  let routing: Promise<unknown> | undefined

  try {
    app = (hydrating ? createSSRApp : createApp)({ render: () => h(component, state) })
    // The app's name, for `mariner-fe/lighthouse/vue` (`inject`): what its components do is attributed to it.
    // Only a name the page gave (`name`, the island's): `navigator` is no app, so a mount without one is the
    // page's (unattributed), never another app writing a beacon its own app owns.
    // `Symbol.for`: the same key in every copy of mariner-fe on the page
    app.provide(Symbol.for('mariner.app'), knownAppName(options.name, element))
    options.setup?.(app)
    // A vue-router on Helm's history is handed to it (`HistoryLink.use`): the page's commit waits for what it renders
    const { $router } = app.config.globalProperties as Record<string, unknown> as { $router?: AppRouter }
    $router?.options?.history?.[Symbol.for('mariner.helm.history')]?.use?.($router)
    // `useId`'s prefix with the target's id: two instances on a page give other ids, and the server (given the
    // island's id) gave these
    app.config.idPrefix = vueIdPrefix(app.config.idPrefix, instanceId(element))
    const own = app.config.errorHandler
    app.config.errorHandler = (error, vm, info) => {
      // During the mount, the first error fails it (reported once the mount is undone)
      if (!mounting) report('render', error, info)
      else failed ??= { error, info }
      if (own) own(error, vm, info)
      else console.error(`[mariner] ${name}: ${info}`, error)
    }
    if (hydrating) {
      // Vue's development build says what did not match ("Hydration node mismatch: …"), then fixes it. Not
      // after the app threw while hydrating: what it then finds is that error's, which fails the hydration
      const ownWarning = app.config.warnHandler
      app.config.warnHandler = (message, vm, trace) => {
        if (message.startsWith('Hydration') && !failed) report('hydrate', new Error(message), 'mismatch')
        if (ownWarning) ownWarning(message, vm, trace)
        else vueWarning(message, trace)
      }
      // Its router's first navigation, and its pinia (`app.use(pinia)`) given the stores the server rendered it with
      // that it does not hold yet (`constants/render.ts` `EMBEDDED_PINIA`)
      const { $pinia } = app.config.globalProperties as {
        $pinia?: { state: { value: Record<string, unknown> } }
      }
      routing = $router?.isReady?.()
      try {
        const script = document.querySelector(`script[data-mariner=pinia][data-app="${name}"]`)!
        for (const [id, value] of Object.entries(JSON.parse(script.textContent!) as object))
          $pinia!.state.value[id] ??= value
      } catch {
        // No pinia or no state script (or not the server's JSON): the stores start from their own state
      }
    }
  } catch (error) {
    failed ??= { error }
  }

  /** Mounts it (unless it failed already); a failure puts the target back and is reported */
  const finish = () => {
    try {
      if (!failed) {
        app!.mount(element)
        mounted = true
      }
    } catch (error) {
      failed ??= { error }
    }
    mounting = false
    if (!failed) return measure(name, first, begin, instance, element)
    try {
      if (mounted) app?.unmount()
    } catch {
      // Unmounting what failed to mount: the target is put back below either way
    }
    mounted = false
    element.replaceChildren(...fallback)
    report(first, failed.error, failed.info)
  }

  // Hydrating a routed app waits for its router (as the server did): `ready` settles once it mounted, rejects when
  // that failed (caught: an unawaited `ready` never warns)
  const ready = routing
    ?.then(
      () => stopped,
      (error: unknown) => void (failed ??= { error }),
    )
    .then((gone) => {
      if (gone) return
      finish()
      if (failed) throw failed.error
    })
  ready?.catch(() => {})
  if (!routing) finish()

  /** When the update Vue has yet to render was asked for (one measure for the updates of one tick) */
  let updating: number | undefined
  return {
    ready,
    update(next) {
      // While its router gets ready too: it mounts with the props it has then
      if (stopped || failed) return
      try {
        replaceProps(state, next ?? {})
      } catch (error) {
        report('update', error)
        return
      }
      if (updating !== undefined) return
      updating = now()
      void nextTick(() => {
        if (updating !== undefined) measure(name, 'update', updating, instance, element)
        updating = undefined
      })
    },
    unmount() {
      stopped = true
      if (!mounted) return
      mounted = false
      const at = now()
      try {
        app?.unmount()
      } catch (error) {
        report('unmount', error)
      }
      measure(name, 'unmount', at, instance, element)
    },
  }
}

/**
 * A navigator rendering a Vue component. Each `mount` creates its own Vue app (`createApp`), with
 * `options.setup` run on it before it mounts, so a page can mount the component several times. Its props
 * are a `shallowReactive` object the app renders the component with: `update` replaces them, and the
 * component re-renders with its state kept.
 *
 * It never takes the page down: an error of the app goes to `app.config.errorHandler` (the one `setup` set,
 * else the console) and to a `mariner:error` event on the target. When the first render fails, the app is
 * unmounted and the target shows what it held before; `mount()` throws only when the target matches nothing.
 * It measures `mariner:{name}:mount`, `:update` (until Vue rendered) and `:unmount` (`performance.measure`).
 *
 * Server rendering (experimental): `hydrate(target, props)` starts the app on a target holding the HTML the
 * server rendered for these props (`createSSRApp`, `setup` run on it as for `mount`) and adopts it (`useId`: each
 * instance adds its target's `id` to `app.config.idPrefix`, as `render` adds its context's `id`); it measures
 * `mariner:{name}:hydrate`. A mismatch Vue's development build warns about is a `mariner:error` with
 * `phase: 'hydrate'` and `info: 'mismatch'` (the app runs on, Vue fixed the DOM; the warning still goes to the
 * app's `warnHandler`, else the console). When hydrating fails, the target gets the server's HTML back as it was.
 * `render` is in `mariner-fe/navigator/vue/server`, the same navigator for the server.
 *
 * Props are inferred from the component where TypeScript sees its type; give them explicitly where it
 * does not (a `.vue` file typed by a `declare module '*.vue'` shim): `createVueNavigator<{ title?: string }>(App)`
 */
export function createVueNavigator<Props extends object = never, C extends Component = Component>(
  component: C,
  options: VueNavigatorOptions = {},
): Navigator<PropsOf<Props, C>> {
  const navigator: Navigator<AnyProps> = {
    mount: (target, props) => start(component, options, target, props, false),
    hydrate: (target, props) => start(component, options, target, props, true),
  }
  return navigator as Navigator<PropsOf<Props, C>>
}
