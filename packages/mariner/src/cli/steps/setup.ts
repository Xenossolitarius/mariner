import ora from 'ora'
import type { ConfigEnv } from 'vite'
import {
  ENLISTING_NAVIGATORS,
  FOUND_FLEET_CONFIG,
  MARINER_LOADED,
  NAVIGATORS_FOUND,
  NO_NAVIGATORS_FOUND,
} from '../messages'
import { exit } from './exit'
import { getMarinerSetup } from '../../setup'

export const setup = async ({ mode, command }: ConfigEnv) => {
  const spinner = ora({ text: ENLISTING_NAVIGATORS }).start()

  const config = await getMarinerSetup({ mode, command })

  spinner.succeed(MARINER_LOADED)
  if (config.global.fleet) spinner.succeed(FOUND_FLEET_CONFIG)

  if (config.projects.length === 0) {
    spinner.fail(NO_NAVIGATORS_FOUND)
    exit()
  } else {
    spinner.succeed(NAVIGATORS_FOUND(config.projects))
  }

  return config
}
