// `MarinerIsland` for Svelte (`mariner-fe/navigator/svelte`): a `<mariner-island>` of another app, client-only
import type { Component } from 'svelte'
import type { IslandTagOptions } from 'mariner-fe/navigator'

/** `MarinerIsland`'s props: the island's, and a `class` for the element */
export type MarinerIslandProps<Name extends string = string> = IslandTagOptions<Name> & { class?: string }

declare const MarinerIsland: Component<MarinerIslandProps>
export default MarinerIsland
