import { EXITING } from '../messages'

const cleanups = new Set<() => void>()

/**
 * Runs `cleanup` when the process exits through `exit()` (Ctrl+C, the dev console's `q`), before the
 * exiting line: what a command changed about the terminal (raw mode) goes back first. Returns a
 * function that unregisters it.
 */
export const onExit = (cleanup: () => void) => {
  cleanups.add(cleanup)
  return () => {
    cleanups.delete(cleanup)
  }
}

/** Ctrl+C on a running server (or `q`): stops every server and worker this process started */
export const exit = () => {
  for (const cleanup of cleanups) {
    try {
      cleanup()
    } catch {
      // Exiting anyway
    }
  }
  cleanups.clear()
  console.log(EXITING)
  // Reset styles and show the cursor again (a spinner hides it)
  if (process.stdout.isTTY) process.stdout.write('\x1b[0m\x1b[?25h')
  process.exit()
}
