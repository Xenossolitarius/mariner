// `MarinerIsland` for Preact: an island inside a Preact app, the same component on the server and in the browser (the
// server entry re-exports it). The app owns the element and its attributes, the island runtime its children. On the
// server and hydrating, the fallback is the element's `dangerouslySetInnerHTML`, so Preact treats it as a leaf and
// hydrates none of its children; an element Preact creates has it as its `textContent` property, set once, so nothing
// goes through `innerHTML`, which a Trusted Types policy refuses. `props` is the JSON of the props: Preact sets it on
// the element's `props` property when the element is defined (which takes the attribute's JSON), else (and on the
// server) as the attribute; hydrating, it sets neither (the server's attribute is there)
import { h } from 'preact'
import { useContext, useState } from 'preact/hooks'
import { escapeHtml } from './escape'
import { ISLAND_ELEMENT, islandAttributes, type IslandTagOptions } from './island-tag'
import { AppContext } from './preact-app'

/** `MarinerIsland`'s props: the island's, and a `class` for the element (`className` too) */
export type MarinerIslandProps<Name extends string = string> = IslandTagOptions<Name> & {
  class?: string
  className?: string
}

/**
 * The element's content, read once, the same on every render: text for an element Preact creates; HTML on the server,
 * outside a mount of the adapter, and while an island of the server's HTML waits for its component (this one, or one
 * in a part that suspended: Preact would take the app in it for nodes to remove), which the ref says it adopted
 */
const useFallback = (fallback: string | undefined) => {
  const { islands } = useContext(AppContext)
  const [content] = useState(() =>
    islands && ![...islands].some((island) => island.isConnected)
      ? { textContent: fallback ?? '' }
      : {
          dangerouslySetInnerHTML: { __html: escapeHtml(fallback) },
          ref: (element: Element | null) => {
            if (element) islands?.delete(element)
          },
        },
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
  return h(ISLAND_ELEMENT, {
    ...islandAttributes(options as IslandTagOptions),
    ...content,
    class: options.class ?? options.className,
  })
}
