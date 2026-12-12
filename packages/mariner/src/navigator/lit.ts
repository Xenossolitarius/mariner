// `mariner-fe/navigator/lit`: the Lit adapter. Lit's hydration support first: it patches LitElement as Lit's module
// evaluates, so it must come before it (an app's navigator imports this module before its own components)
import '@lit-labs/ssr-client/lit-element-hydrate-support.js'
import { hydrate as litHydrate } from '@lit-labs/ssr-client'
import { LitElement, nothing, render as litRender } from 'lit'
import { appName, knownAppName, measure, nextInstance, now, reportError } from './instrument'
import type { LitMount } from './lit-app'
import {
  INPUT,
  type LitComponent,
  type LitRoot,
  type LitRootInput,
  ownTag,
  rootAt,
  rootTagBase,
  rootTemplate,
} from './lit-root'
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
export type { LitComponent } from './lit-root'

// An island inside a Lit app (client-only), the same on the server
export { MarinerIsland, type MarinerIslandProps } from './lit-island'
export type { IslandTagOptions } from './island-tag'

export type LitNavigatorOptions = {
  /**
   * The app's name in `mariner:error`, the performance measures (`mariner:{name}:mount`), Lighthouse and Helm, and
   * in its root element's tag (`mariner-{name}`). Mariner's builds and `sail dev` give it the app's own name: set it
   * only for another one. Without either, the `name` of the `<mariner-island>` it mounts in, else `navigator`
   */
  name?: string
}

/** The reactive properties a component declares (its `static properties`), when its type says them */
type DeclaredProperties<C> = C extends { properties: infer P } ? (string extends keyof P ? never : P) : never

/** The keys of the reactive properties a component's type declares: not `state: true` ones, nor private or protected ones */
type DeclaredKeys<C, Element> = {
  [K in keyof DeclaredProperties<C>]-?: DeclaredProperties<C>[K] extends { state: true }
    ? never
    : K extends keyof Element
      ? K
      : never
}[keyof DeclaredProperties<C>]

/** The keys of an element's public properties that are not functions, LitElement's own left out */
type PublicKeys<Element> = {
  [K in Exclude<keyof Element, keyof LitElement>]-?: Element[K] extends (...args: never[]) => unknown ? never : K
}[Exclude<keyof Element, keyof LitElement>]

/**
 * A component's props: the reactive properties its `static properties` declare (not `state: true` ones, nor
 * private or protected ones), each optional (an element has a value for each, its default); for a component whose
 * type does not say them (decorators), its public properties that are not functions, LitElement's own left out.
 * Mapped over the keys (never `keyof` the declarations with `as`): a declaration emitted from it (`sail generate`)
 * then says each property's type, not the type of its entry in `static properties`
 */
export type LitProps<C> = C extends abstract new (...args: never[]) => infer Element
  ? [DeclaredProperties<C>] extends [never]
    ? { [K in PublicKeys<Element>]?: Element[K] }
    : { [K in DeclaredKeys<C, Element>]?: Element[K] }
  : AnyProps

/** A container lit-html rendered into: its part (`render` and `hydrate` keep it there) */
type Container = HTMLElement & { _$litPart$?: unknown }

/**
 * Whether Lit's hydration support patched LitElement (it adds `observedAttributes` to it as Lit's module evaluates):
 * imported after Lit (an app's component first), it did not, and elements cannot adopt their server shadow DOM
 */
const hydrationSupported = () => Object.hasOwn(LitElement, 'observedAttributes')

/**
 * The server's root element in `element`, when it holds Lit's server HTML: a root part (`<!--lit-part …-->`) and an
 * element of Mariner's (`mariner-…`)
 */
const serverRoot = (element: Element) => {
  const part = [...element.childNodes].some(
    (node) => node.nodeType === 8 && (node as Comment).data.startsWith('lit-part'),
  )
  return part ? [...element.children].find((child) => child.localName.startsWith('mariner-')) : undefined
}

/**
 * Runs `run`, throwing the first error the page reported meanwhile: an element's constructor or `connectedCallback`
 * that threw while lit-html cloned or inserted it (the browser reports it, the element left undefined)
 */
const throwing = (run: () => void) => {
  let reported: { error: unknown } | undefined
  const listen = (event: ErrorEvent) => {
    reported ??= { error: event.error }
  }
  const page = typeof window === 'undefined' ? undefined : window
  page?.addEventListener('error', listen)
  try {
    run()
  } finally {
    page?.removeEventListener('error', listen)
  }
  if (reported) throw reported.error
}

/**
 * One instance of the app on `target`: `mount` renders it (lit-html's `render`), `hydrate` adopts the server's HTML
 * (`@lit-labs/ssr-client`'s `hydrate`, then Lit's hydration of each element's shadow DOM). Everything else is the same
 */
const start = (
  component: LitComponent,
  options: LitNavigatorOptions,
  target: string | Element,
  props: AnyProps | undefined,
  hydrating: boolean,
): MountedNavigator<AnyProps> => {
  const element = resolveTarget(target) as Container
  const name = appName(options.name, element)
  const instance = nextInstance(name)
  const first: MountErrorPhase = hydrating ? 'hydrate' : 'mount'
  const report = (phase: MountErrorPhase, error: unknown, info?: string) =>
    reportError(element, { app: name, instance, phase, error, ...(info && { info }) })
  // What the target holds (a fallback, server HTML): shown again when the app fails. Hydrating adopts the server's
  // nodes, so it keeps a copy of them as they were (the server's shadow roots are clonable: the copy keeps them).
  // lit-html renders after what a target holds: a mount starts on an empty target, the fallback's nodes kept
  const fallback = hydrating ? [...element.childNodes].map((node) => node.cloneNode(true)) : [...element.childNodes]
  const begin = now()
  // `starting` until its first update ended, `running` after it, `gone` once unmounted or failed
  let state: 'starting' | 'running' | 'gone' = 'starting'
  let failure: { error: unknown } | undefined
  let root: LitRoot | undefined
  const mount: LitMount = { app: knownAppName(options.name, element) }
  const base = rootTagBase(options.name ?? mount.app)

  // An update's error (Lit's updates are the element's own, after `mount` returned): while it starts the start fails
  // with it; once it runs, it is a `render` error, and the app runs on (its element keeps what it last rendered)
  const onError = (error: unknown) => {
    if (state === 'starting') failure ??= { error }
    else if (state === 'running') report('render', error)
  }
  /** The root's input for `given`: its errors heard while it is the latest (a root taken off is not the app's) */
  const inputOf = (given: AnyProps | undefined): LitRootInput => {
    const own: LitRootInput = {
      props: { ...given },
      mount,
      onError: (error) => {
        if (own === input) onError(error)
      },
    }
    return own
  }
  let input = inputOf(props)

  /** Takes the app off the target (lit-html's part cleared and dropped: a later render or hydration starts afresh) */
  const clear = () => {
    try {
      if (element._$litPart$) litRender(nothing, element)
    } finally {
      delete element._$litPart$
      element.replaceChildren()
      root = undefined
    }
  }

  /** The app is broken: taken off, the fallback back on the target */
  const takeDown = () => {
    try {
      clear()
    } catch {
      // The fallback goes back either way
    }
    element.replaceChildren(...fallback)
  }

  /** One attempt: the root template rendered (or hydrated) under `tag`, the root element it made */
  const attempt = (tag: string, how: 'render' | 'hydrate') => {
    failure = undefined
    input = inputOf(input.props)
    try {
      throwing(() => (how === 'render' ? litRender : litHydrate)(rootTemplate(tag, input), element))
      const made = [...element.children].find((child) => child.localName === tag)
      const defined = customElements.get(tag)
      // An element left undefined (its constructor threw) took the input as a property of its own
      if (!made || !defined || !(made instanceof defined)) throw new Error(`mariner: <${tag}> was not upgraded`)
      root = made as LitRoot
    } catch (error) {
      failure ??= { error }
    }
  }

  /** A mount: the target emptied, the root rendered under a tag of this component's */
  const fresh = () => {
    clear()
    attempt(ownTag(component, base), 'render')
  }

  // Hydrating: why hydrating was given up (the app mounted in its place: a mismatch when that worked)
  let discarded: { error?: unknown; message: string } | undefined
  if (hydrating) {
    const server = serverRoot(element)
    if (!hydrationSupported()) {
      discarded = {
        message:
          "Hydration mismatch: Lit's hydration support was not installed before Lit (import mariner-fe/navigator/lit before the app's components), the app was rendered again",
      }
    } else if (!server) {
      discarded = {
        message: "Hydration mismatch: the target holds no server HTML of Lit's, the app was rendered again",
      }
    } else if (!rootAt(component, server.localName)) {
      discarded = {
        message: `Hydration mismatch: the server's root element (${server.localName}) is another element's, the app was rendered again`,
      }
    } else {
      delete element._$litPart$
      attempt(server.localName, 'hydrate')
      if (failure) {
        discarded = {
          error: failure.error,
          message: "Hydration mismatch: Lit could not hydrate the server's HTML, the app was rendered again",
        }
      }
    }
    if (discarded) fresh()
  } else fresh()

  /** The first update ended: the app runs, or failed (the fallback back) */
  const started = async (): Promise<void> => {
    if (!failure && root) await root.updateComplete
    if (state !== 'starting') return
    // Hydrating, an update that failed (a structural mismatch Lit throws, or the app's error): mounted again in its
    // place, as when hydrating threw. An app that fails again failed
    if (failure && hydrating && !discarded) {
      discarded = {
        error: failure.error,
        message: "Hydration mismatch: Lit could not hydrate the server's HTML, the app was rendered again",
      }
      fresh()
      return started()
    }
    if (failure) {
      state = 'gone'
      const { error } = failure
      takeDown()
      report(first, error)
      throw error
    }
    state = 'running'
    measure(name, first, begin, instance, element)
    if (hydrating && discarded) {
      report(
        'hydrate',
        new Error(discarded.message, discarded.error === undefined ? undefined : { cause: discarded.error }),
        'mismatch',
      )
    }
  }
  const ready = started()
  // A failed start is reported as `mariner:error`: an unawaited `ready` never warns
  ready.catch(() => {})

  return {
    ready,
    update(next) {
      if (state === 'gone' || !root) return
      const at = now()
      input = inputOf(next)
      try {
        root[INPUT] = input
      } catch (error) {
        report('update', error)
        return
      }
      if (state !== 'running') return
      const updating = root
      void updating.updateComplete.then(() => {
        if (state === 'running' && root === updating) measure(name, 'update', at, instance, element)
      })
    },
    unmount() {
      if (state === 'gone') return
      const was = state
      state = 'gone'
      const at = now()
      try {
        clear()
      } catch (error) {
        report('unmount', error)
      }
      if (was === 'running') measure(name, 'unmount', at, instance, element)
    },
  }
}

/**
 * A navigator rendering a Lit component (a LitElement class). Each `mount` renders the component into its target
 * under a tag of Mariner's (`mariner-{name}`: the class is defined there by the adapter, a subclass taking the props),
 * so a page can mount it several times; `update` gives it new props (as a whole: a key left out goes back to the
 * element's own default), and the element keeps its state. Lit updates asynchronously: the handle's `ready` resolves
 * once the first update ended (and the island waits for it).
 *
 * It never takes the page down: an error of the root element's update while it starts (its constructor, its first
 * render) puts back what the target held before `mount()` and dispatches a `mariner:error` event on the target (phase
 * `mount`, `ready` rejecting); an error of a later update is phase `render` (the app runs on). `mount()` throws only
 * when the target matches nothing. It measures `mariner:{name}:mount`, `:update` and `:unmount`
 * (`performance.measure`). The mount (the app's name) is on the root element, where the Lit bindings find it.
 *
 * Server rendering (experimental): `hydrate(target, props)` starts the app on a target holding the HTML the server
 * rendered for these props (`@lit-labs/ssr`'s, its declarative shadow roots) and adopts it (`@lit-labs/ssr-client`'s
 * `hydrate`, then Lit's hydration of each element); it measures `mariner:{name}:hydrate`. Server HTML Lit cannot
 * take (no root part, another element's tag, an update that throws while hydrating, Lit's hydration support imported
 * after Lit) is rendered again in its place: a `mariner:error` with `phase: 'hydrate'` and `info: 'mismatch'` (the
 * app runs on); a value that differs Lit keeps as the server wrote it until the element updates. When hydrating
 * fails, the target gets the server's HTML back as it was. `render` is in `mariner-fe/navigator/lit/server`, the same
 * navigator for the server.
 *
 * Props are the component's reactive properties (`LitProps`: its `static properties`), or given explicitly:
 * `createLitNavigator<{ title?: string }>(App)`. Lit 3
 */
export function createLitNavigator<Props extends object = never, C extends LitComponent = LitComponent>(
  component: C,
  options: LitNavigatorOptions = {},
): Navigator<[Props] extends [never] ? LitProps<C> : Props> {
  const navigator: Navigator<AnyProps> = {
    mount: (target, props) => start(component, options, target, props, false),
    hydrate: (target, props) => start(component, options, target, props, true),
  }
  return navigator as unknown as Navigator<[Props] extends [never] ? LitProps<C> : Props>
}
