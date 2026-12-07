import {
  type AllowedComponentProps,
  type App,
  type Component,
  type ComponentCustomProps,
  createApp,
  h,
  nextTick,
  shallowReactive,
  type VNodeProps,
} from 'vue'
import { appName, knownAppName, measure, nextInstance, now, reportError } from './instrument'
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
} from './types'

export type VueNavigatorOptions = {
  /**
   * Runs for each app the navigator creates (one per mount), before it mounts: install plugins and set
   * app-level config there (`(app) => app.use(pinia)`). An `app.config.errorHandler` it sets keeps running
   */
  setup?: (app: App<Element>) => void
  /**
   * The app's name in `mariner:error` and the performance measures (`mariner:{name}:mount`). Without it,
   * the `name` of the `<mariner-island>` it mounts in, else `navigator`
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
 * Props are inferred from the component where TypeScript sees its type; give them explicitly where it
 * does not (a `.vue` file typed by a `declare module '*.vue'` shim): `createVueNavigator<{ title?: string }>(App)`
 */
export function createVueNavigator<Props extends object = never, C extends Component = Component>(
  component: C,
  options: VueNavigatorOptions = {},
): Navigator<PropsOf<Props, C>> {
  const navigator: Navigator<AnyProps> = {
    mount(target, props) {
      const element = resolveTarget(target)
      const name = appName(options.name, element)
      const instance = nextInstance(name)
      const report = (phase: MountErrorPhase, error: unknown, info?: string) =>
        reportError(element, { app: name, instance, phase, error, ...(info !== undefined && { info }) })
      // What the target holds (a fallback, server HTML): shown again when the first render fails
      const fallback = [...element.childNodes]
      const state = shallowReactive<AnyProps>({ ...props })
      const start = now()
      let app: App<Element> | undefined
      let mounting = true
      let failed: { error: unknown; info?: string } | undefined
      let mounted = false

      try {
        app = createApp({ render: () => h(component as Component, state) })
        // The app's name, for `mariner-fe/lighthouse/vue` (`inject`): what its components do is attributed to it.
        // Only a name the page gave (`name`, the island's): `navigator` is no app, so a mount without one is the
        // page's (unattributed), never another app writing a beacon its own app owns.
        // `Symbol.for`: the same key in every copy of mariner-fe on the page
        app.provide(Symbol.for('mariner.app'), knownAppName(options.name, element))
        options.setup?.(app)
        const own = app.config.errorHandler
        app.config.errorHandler = (error, vm, info) => {
          // During the mount, the first error fails it (reported once the mount is undone)
          if (!mounting) report('render', error, info)
          else failed ??= { error, info }
          if (own) own(error, vm, info)
          else console.error(`[mariner] ${name}: ${info}`, error)
        }
        app.mount(element)
        mounted = true
      } catch (error) {
        failed ??= { error }
      }
      mounting = false

      if (failed) {
        try {
          if (mounted) app?.unmount()
        } catch {
          // Unmounting what failed to mount: the target is put back below either way
        }
        mounted = false
        element.replaceChildren(...fallback)
        report('mount', failed.error, failed.info)
      } else {
        measure(name, 'mount', start, instance, element)
      }

      /** When the update Vue has yet to render was asked for (one measure for the updates of one tick) */
      let updating: number | undefined
      const handle: MountedNavigator<AnyProps> = {
        update(next) {
          if (!mounted) return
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
          if (!mounted) return
          mounted = false
          const begin = now()
          try {
            app?.unmount()
          } catch (error) {
            report('unmount', error)
          }
          measure(name, 'unmount', begin, instance, element)
        },
      }
      return handle
    },
  }
  return navigator as Navigator<PropsOf<Props, C>>
}
