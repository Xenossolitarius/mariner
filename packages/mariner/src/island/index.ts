// `mariner-fe/island`, and `mariner-island.js` as `sail dev` and `sail build` serve it: importing it defines
// <mariner-island>. A browser module with no imports, so a page loads it by URL from any origin
import { defineIsland } from './element'

export {
  ISLAND_TAG,
  MarinerIslandElement,
  islandBase,
  mountIsland,
  setIslandBase,
  type IslandErrorDetail,
  type IslandErrorPhase,
  type IslandEventDetail,
  type IslandLoading,
  type IslandProps,
  type MountedIsland,
  type MountIslandOptions,
  type MountIslandResult,
} from './element'

// What the adapters dispatch on an island's element (and the island relays as `mariner-island:error`)
export type {
  LighthouseErrorDetail,
  MountErrorDetail,
  MountErrorPhase,
  NavigatorErrorDetail,
  NavigatorErrorPhase,
  HelmErrorDetail,
} from '../navigator/types'

defineIsland()
