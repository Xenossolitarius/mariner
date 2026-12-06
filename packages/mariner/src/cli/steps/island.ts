import { readAppManifests } from '../../server/shared/shared-dir'
import { compareVersions } from '../../server/shared/packages'
import { appsNewerThanIsland, writeIslandRuntime } from '../../server/island'
import { writeBuildOverlay } from '../../server/preview/panel-file'
import { marinerPackage } from '../../utils/package-root'
import {
  ISLAND_KEPT_NEWER,
  ISLAND_NOT_WRITTEN,
  ISLAND_OLDER_THAN_APPS,
  ISLAND_WRITTEN,
  OVERLAY_NOT_WRITTEN,
  OVERLAY_REMOVED,
  OVERLAY_WRITTEN,
} from '../messages'
import { ui } from '../ui'

/**
 * `sail link` and `sail map`: a dist dir merged from separate builds gets the newest island runtime of the ones
 * the builds brought (`mariner-island-[hash].js`) and this sail's, by version (`ISLAND_WRITTEN` when that
 * changed the dir, `ISLAND_KEPT_NEWER` when the dir's is newer than this sail's). Warns about apps built by a
 * newer mariner-fe than the runtime, and when it cannot write
 */
export const ensureIsland = async (distRoot: string, dir: string) => {
  try {
    const result = await writeIslandRuntime(distRoot)
    if (result.written.length > 0)
      ui.info(ISLAND_WRITTEN(dir, result.record.mariner, result.record.file, result.previous))
    else if (!result.own) ui.info(ISLAND_KEPT_NEWER(dir, result.record.mariner, ownVersion()))
    const newer = appsNewerThanIsland(result.record.mariner, readAppManifests(distRoot))
    if (newer.length > 0) {
      const newest = newer
        .map(({ mariner }) => mariner)
        .sort(compareVersions)
        .at(-1)!
      ui.warn(ISLAND_OLDER_THAN_APPS(dir, result.record.mariner, newer, newest))
    }
  } catch (error) {
    ui.warn(ISLAND_NOT_WRITTEN(dir, error instanceof Error ? error.message : String(error)))
  }
}

const ownVersion = () => {
  try {
    return marinerPackage().json.version
  } catch {
    return 'unknown'
  }
}

/**
 * `sail link` and `sail map`: the overlay file as the map has it (`--overlay`/`--no-overlay`, else as the dir's
 * map did): written or removed, said when that changed the dir
 */
export const ensureOverlay = async (distRoot: string, dir: string, on: boolean) => {
  try {
    if (await writeBuildOverlay(distRoot, on)) ui.info(on ? OVERLAY_WRITTEN(dir) : OVERLAY_REMOVED(dir))
  } catch (error) {
    ui.warn(OVERLAY_NOT_WRITTEN(dir, error instanceof Error ? error.message : String(error)))
  }
}
