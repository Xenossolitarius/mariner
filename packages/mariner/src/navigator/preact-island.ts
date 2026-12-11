// `MarinerIsland` for Preact: an island inside a Preact app, the same component on the server and in the browser (the
// server entry re-exports it). The app owns the element and its attributes, the island runtime its children: the
// fallback is the element's `dangerouslySetInnerHTML`, so Preact treats it as a leaf, hydrates none of its children
// and writes `innerHTML` again only for another HTML string, which it never gets. `props` is the JSON of the props:
// Preact sets it on the element's `props` property when the element is defined (which takes the attribute's JSON),
// else (and on the server) as the attribute; hydrating, it sets neither (the server's attribute is there)
import { h } from 'preact'
import { useState } from 'preact/hooks'
import { escapeHtml } from './escape'
import { ISLAND_ELEMENT, islandAttributes, type IslandTagOptions } from './island-tag'

/** `MarinerIsland`'s props: the island's, and a `class` for the element (`className` too) */
export type MarinerIslandProps<Name extends string = string> = IslandTagOptions<Name> & {
  class?: string
  className?: string
}

/**
 * `<MarinerIsland name="cart" props={{ currency }} fallback="Loading the cart…" />`: a `<mariner-island>` the app
 * renders, which the island runtime on the page mounts (client-only: the server renders its fallback). New props
 * update the app in it; removing the component removes it
 */
export function MarinerIsland<Name extends string = string>(options: MarinerIslandProps<Name>) {
  // Read once, the same object on every render
  const [content] = useState(() => ({ __html: escapeHtml(options.fallback) }))
  return h(ISLAND_ELEMENT, {
    ...islandAttributes(options as IslandTagOptions),
    class: options.class ?? options.className,
    dangerouslySetInnerHTML: content,
  })
}
