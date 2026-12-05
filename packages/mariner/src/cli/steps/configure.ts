import type { ConfigEnv } from 'vite'
import { mode as showMode } from './mode'
import { setup } from './setup'
import { select } from './select'
import { resolveFleetGroups } from '../../setup/fleet'
import type { AppSelection } from '../../server/options'
import type { SelectionOptions } from '../commands/options'

/** Discovers the apps, selects the ones to run and groups them by the selected fleet */
export const configure = async (env: ConfigEnv, selection: SelectionOptions): Promise<AppSelection> => {
  showMode(env.mode)

  const setupData = await setup(env)
  const { projects, fleet } = await select(setupData, selection)

  // A fleet's apps run with its mode (one Vite instance when shared); the other apps run isolated
  const fleetGroups = fleet ? resolveFleetGroups(setupData.global.fleet, projects, fleet) : undefined

  return { setup: setupData, projects, fleetGroups }
}
