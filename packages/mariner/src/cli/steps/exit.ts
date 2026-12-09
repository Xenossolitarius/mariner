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

let interrupt: (() => void) | undefined

/**
 * Makes the next Ctrl+C call `stop` instead of exiting at once: a command whose servers stop gracefully ends the
 * process itself (`sail serve --workers`: the workers finish the requests they are answering). A second Ctrl+C exits
 * at once. Returns a function that removes it
 */
export const onInterrupt = (stop: () => void) => {
  interrupt = stop
  return () => {
    if (interrupt === stop) interrupt = undefined
  }
}

/** Ctrl+C on a running server (or `q`): stops every server and worker this process started */
export const exit = () => {
  if (interrupt) {
    const stop = interrupt
    interrupt = undefined
    stop()
    return
  }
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
