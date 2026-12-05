import type { MarinerGlobal, MarinerProject } from './setup'
import type { FleetMode } from './fleet'

export type MarinerOptions = {
  projects: MarinerProject[]
  global: MarinerGlobal
}

/** Apps that run (dev) or build together: one Vite instance for a shared fleet, one per app otherwise */
export type ResolvedFleetGroup = {
  name: string
  mode: FleetMode
  projects: MarinerProject[]
}
