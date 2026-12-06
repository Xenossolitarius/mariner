import type { ConfigEnv } from 'vite'
import { mode as showMode } from './mode'
import { setup } from './setup'
import { select } from './select'
import { resolveFleetGroups } from '../../setup/fleet'
import type { AppSelection } from '../../server/options'
import type { SelectionOptions } from '../commands/options'
import type { Session } from '../prompt/session'

/** Discovers the apps, selects the ones to run (asking in the session when needed) and groups them by the selected fleet */
export const configure = async (
  env: ConfigEnv,
  selection: SelectionOptions,
  session: Session,
): Promise<AppSelection> => {
  showMode(selection.mode)

  const setupData = await setup(env)
  const { projects, fleet } = await select(setupData, selection, session)

  // A fleet's apps run with its mode (one Vite instance when shared); the other apps run isolated
  const fleetGroups = fleet ? resolveFleetGroups(setupData.global.fleet, projects, fleet) : undefined

  return { setup: setupData, projects, fleetGroups }
}
