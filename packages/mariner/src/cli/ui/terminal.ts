type Terminal = {
  stdin: { isTTY?: boolean }
  stdout: { isTTY?: boolean }
  env: Record<string, string | undefined>
}

/** A CI service runs the command: `CI` set to anything but `''`, `0` or `false` (clack's `isCI()` only checks `true`) */
export const isCI = (env: Record<string, string | undefined> = process.env) => {
  const value = env.CI?.trim().toLowerCase()
  return value !== undefined && value !== '' && value !== '0' && value !== 'false'
}

/**
 * A person at a terminal: stdin and stdout are TTYs, outside CI and not a dumb terminal. Only then does
 * the CLI prompt, animate spinners and draw boxes; otherwise it prints plain lines and never waits for input.
 */
export const isInteractive = ({ stdin, stdout, env }: Terminal = process) =>
  !!stdin.isTTY && !!stdout.isTTY && !isCI(env) && env.TERM !== 'dumb'
