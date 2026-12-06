import { ui } from './ui'

/** A mistake the user can fix: printed without a stack trace, with what to run next */
export class CliError extends Error {
  constructor(
    message: string,
    readonly hint?: string,
    options?: ErrorOptions,
  ) {
    super(message, options)
    this.name = 'CliError'
  }
}

/** Prints an error: a CliError as its message and hint, anything else (a bug, a build failure) with its stack */
export const reportError = (error: unknown) => {
  if (error instanceof CliError) {
    ui.error(error.message, error.hint)
  } else if (error instanceof Error) {
    ui.error(error.stack ?? error.message)
  } else {
    ui.error(String(error))
  }
}
