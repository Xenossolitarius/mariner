// The tree every Solid mount, hydration and server render renders: the mount (`AppContext`), an error boundary
// (`Errored`), the component with its props. The adapter (`mariner-fe/navigator/solid`) and its server entry
// (`/solid/server`) render the same tree: Solid's hydration keys follow the owners, so what the server rendered is
// what hydrating finds
import { type Accessor, type Component, createComponent, Errored } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { AppContext, type SolidMount } from './solid-app'
import type { AnyProps } from './types'

/**
 * Solid's `renderId` for one instance (its hydration keys and `createUniqueId`s: `{renderId}{n}`; hydrating claims the
 * nodes whose key starts with it): `solid-`, the instance's id and a dash. None without an id (the keys `0`, `1`, …)
 */
export const solidRenderId = (id: string | undefined) => (id ? `solid-${id}-` : undefined)

/**
 * The props a component gets: read through, so a component reading `props.title` follows `update` (the props
 * replaced as a whole: a key left out is gone). The same object for the instance's life
 */
export const liveProps = (current: Accessor<AnyProps>): AnyProps =>
  new Proxy({} as AnyProps, {
    get: (_, key) => (typeof key === 'string' ? current()[key] : undefined),
    has: (_, key) => typeof key === 'string' && key in current(),
    ownKeys: () => Reflect.ownKeys(current()),
    getOwnPropertyDescriptor: (_, key) =>
      typeof key === 'string' && key in current()
        ? { configurable: true, enumerable: true, get: () => current()[key] }
        : undefined,
  })

/**
 * The tree of one mount: the mount around it (the bindings attribute what it does to its app and know whether it
 * hydrates), `Errored` around the component (an error no boundary takes would halt the page's Solid: `onError`
 * hears it, and the boundary renders nothing), the component with the props
 */
export const appTree =
  (component: Component<AnyProps>, props: Accessor<AnyProps>, mount: SolidMount, onError?: (error: unknown) => void) =>
  (): JSX.Element =>
    createComponent(AppContext, {
      value: mount,
      get children() {
        return createComponent(Errored, {
          fallback: (error: () => unknown) => {
            onError?.(error())
            return undefined
          },
          get children() {
            return createComponent(component, liveProps(props))
          },
        })
      },
    })
