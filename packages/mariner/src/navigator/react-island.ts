// `MarinerIsland` for React: an island inside a React app, the same component on the server and in the browser
// (the server entry re-exports it). The app owns the element and its attributes, the island runtime its children:
// React treats the element as a leaf, hydrates none of its children and never writes them again. On the server and
// hydrating, the fallback is the element's `dangerouslySetInnerHTML` (React 18 writes a text child again when the app
// the island mounted is there in its place); an element React creates in the browser has it as a text child, so nothing
// goes through `innerHTML`, which a Trusted Types policy refuses. `props` is the JSON of the props: React 19 sets it on
// the element's `props` property (which takes the attribute's JSON), React 18 and the server as the attribute
import { createElement, useState, useSyncExternalStore } from 'react'
import { escapeHtml } from './escape'
import { ISLAND_ELEMENT, islandAttributes, type IslandTagOptions } from './island-tag'

/** `MarinerIsland`'s props: the island's, and a `className` for the element */
export type MarinerIslandProps<Name extends string = string> = IslandTagOptions<Name> & { className?: string }

/** A store that never changes */
const unchanging = () => () => {}

/**
 * The element's content, read once, the same on every render: HTML for the server's render and the render hydrating it,
 * which React reads through the server's snapshot, text for an element React creates
 */
const useFallback = (fallback: string | undefined) => {
  const [first] = useState(() => ({ html: false }))
  // The browser's snapshot stays what the first render read: no second render once hydrated
  const html = useSyncExternalStore(
    unchanging,
    () => first.html,
    () => (first.html = true),
  )
  const [content] = useState(() =>
    html ? { dangerouslySetInnerHTML: { __html: escapeHtml(fallback) } } : { children: fallback ?? '' },
  )
  return content
}

/**
 * `<MarinerIsland name="cart" props={{ currency }} fallback="Loading the cart…" />`: a `<mariner-island>` the app
 * renders, which the island runtime on the page mounts (client-only: the server renders its fallback). New props
 * update the app in it; removing the component removes it
 */
export function MarinerIsland<Name extends string = string>(options: MarinerIslandProps<Name>) {
  const content = useFallback(options.fallback)
  return createElement(ISLAND_ELEMENT, {
    ...islandAttributes(options as IslandTagOptions),
    ...content,
    className: options.className,
    // The island's content is the app the runtime mounted, not the server's fallback
    suppressHydrationWarning: true,
  })
}
