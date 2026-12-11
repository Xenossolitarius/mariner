// `MarinerIsland` for Solid: an island inside a Solid app, the same component on the server and in the browser (the
// server entry re-exports it). The app owns the element and its attributes, the island runtime its children: the
// fallback is the element's `textContent`, which Solid writes on a mount (the server as escaped text) and never while
// hydrating, and writes again only for another string, which it never gets. Its attributes are Solid's: `props` the
// JSON of the props (the island parses it and updates its app), each set again as it changes. Plain TypeScript (no
// JSX): Solid's `dynamic` with the tag's name hydrates the server's element as its compiled templates do
import { type Component, createComponent, untrack } from 'solid-js'
import { dynamic, type JSX } from '@solidjs/web'
import { ISLAND_ELEMENT, islandAttributes, type IslandTagOptions } from './island-tag'

/** `MarinerIsland`'s props: the island's, and a `class` for the element */
export type MarinerIslandProps<Name extends string = string> = IslandTagOptions<Name> & { class?: string }

/** The element: no computation per instance (the tag never changes) */
const IslandElement = /* @__PURE__ */ dynamic(() => ISLAND_ELEMENT, { static: true }) as unknown as Component<
  Record<string, unknown>
>

/**
 * `<MarinerIsland name="cart" props={{ currency }} fallback="Loading the cart…" />`: a `<mariner-island>` the app
 * renders, which the island runtime on the page mounts (client-only: the server renders its fallback). New props
 * update the app in it; removing the component removes it
 */
export function MarinerIsland<Name extends string = string>(options: MarinerIslandProps<Name>): JSX.Element {
  /** One attribute as a string (`islandAttributes`'), undefined when not given: Solid removes it */
  const attribute = (name: string) => islandAttributes(options as IslandTagOptions)[name]
  return createComponent(IslandElement, {
    get id() {
      return attribute('id')
    },
    get name() {
      return attribute('name')
    },
    get src() {
      return attribute('src')
    },
    get loading() {
      return attribute('loading')
    },
    get timeout() {
      return attribute('timeout')
    },
    get props() {
      return attribute('props')
    },
    get class() {
      return options.class
    },
    // Read once: the island's content is the runtime's from then on
    textContent: untrack(() => options.fallback) ?? '',
  }) as JSX.Element
}
