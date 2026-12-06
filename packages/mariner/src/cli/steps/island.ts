import { writeIslandRuntime } from '../../server/island'
import { ISLAND_NOT_WRITTEN, ISLAND_WRITTEN } from '../messages'
import { ui } from '../ui'

/**
 * `sail link` and `sail map`: a dist dir merged from separate builds keeps the `mariner-island.js` one of
 * them wrote (never rewritten: no app imports it); when none did, the running mariner-fe's is written
 */
export const ensureIsland = async (distRoot: string, dir: string) => {
  try {
    if (await writeIslandRuntime(distRoot, { ifMissing: true })) ui.info(ISLAND_WRITTEN(dir))
  } catch (error) {
    ui.warn(ISLAND_NOT_WRITTEN(dir, error instanceof Error ? error.message : String(error)))
  }
}
