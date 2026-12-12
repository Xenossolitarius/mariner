import type { ReactElement } from 'react'
import { islandElements, type IslandView, runtimeElement } from './elements'

// `mariner-fe/next/pages` (server rendering, experimental): the Pages Router's components, which write what
// `pageIslands` (`mariner-fe/next`, in `getServerSideProps`) rendered. Only React: they are in the browser's bundle
// too, and render the same elements there (the island's HTML is never React's to hydrate)

export type { IslandView } from './elements'
export type { HeadTag } from './head'

/** An island `pageIslands` rendered: `<MarinerIsland island={mariner.islands[0]} />` */
export const MarinerIsland = ({ island }: { island: IslandView }): ReactElement[] => islandElements(island)

/** The island runtime's script (hoisted into `<head>`): `<MarinerRuntime data={mariner} />` */
export const MarinerRuntime = ({
  data,
  nonce,
}: {
  data: { runtime: string; dev?: boolean; nonce?: string }
  nonce?: string
}) => runtimeElement(data.runtime, nonce ?? data.nonce, data.dev)
