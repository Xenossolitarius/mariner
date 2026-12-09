// `MarinerIsland` for React: an island inside a React app, the same component on the server and in the browser
// (the server entry re-exports it). The app owns the element and its attributes, the island runtime its children:
// the fallback is the element's `dangerouslySetInnerHTML`, so React treats it as a leaf, hydrates none of its
// children and writes `innerHTML` again only for another object, which it never gets. `props` is the JSON of the
// props: React 19 sets it on the element's `props` property (which takes the attribute's JSON), React 18 and the
// server as the attribute
import { createElement, useState } from 'react'
import { escapeHtml } from './escape'
import { ISLAND_ELEMENT, islandAttributes, type IslandTagOptions } from './island-tag'

/** `MarinerIsland`'s props: the island's, and a `className` for the element */
export type MarinerIslandProps<Name extends string = string> = IslandTagOptions<Name> & { className?: string }

/**
 * `<MarinerIsland name="cart" props={{ currency }} fallback="Loading the cart…" />`: a `<mariner-island>` the app
 * renders, which the island runtime on the page mounts (client-only: the server renders its fallback). New props
 * update the app in it; removing the component removes it
 */
export function MarinerIsland<Name extends string = string>(options: MarinerIslandProps<Name>) {
  // Read once, the same object on every render
  const [content] = useState(() => ({ __html: escapeHtml(options.fallback) }))
  return createElement(ISLAND_ELEMENT, {
    ...islandAttributes(options as IslandTagOptions),
    className: options.className,
    dangerouslySetInnerHTML: content,
    // The island's content is the app the runtime mounted, not the server's fallback
    suppressHydrationWarning: true,
  })
}
