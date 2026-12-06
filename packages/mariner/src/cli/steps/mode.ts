import { SELECTED_MODE_MESSAGE } from '../messages'
import { ui } from '../ui'

/** Names the mode when one was asked for (`--mode`, `SAIL_MODE`) */
export const mode = (mode?: string) => {
  if (mode) ui.info(SELECTED_MODE_MESSAGE(mode))
}
