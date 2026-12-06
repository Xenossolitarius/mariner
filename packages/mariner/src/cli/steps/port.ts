import net from 'node:net'
import { CliError } from '../errors'
import { NO_FREE_PORT, PORT_HINT, PORT_IN_USE, USE_NEXT_PORT, USING_NEXT_PORT } from '../messages'
import type { Session } from '../prompt/session'
import { ui } from '../ui'

/**
 * Whether a server can listen on the port: false when another one does (EADDRINUSE). Other errors (a
 * hostname that does not resolve, a privileged port) are left for the server itself to report.
 */
export const isPortFree = (port: number, hostname: string) =>
  new Promise<boolean>((resolve) => {
    const server = net.createServer()
    server.once('error', (error: NodeJS.ErrnoException) => resolve(error.code !== 'EADDRINUSE'))
    server.listen(port, hostname, () => server.close(() => resolve(true)))
  })

/** The first free port after `port`, trying up to `tries` of them */
export const findFreePort = async (port: number, hostname: string, tries = 20) => {
  for (let next = port + 1; next <= Math.min(port + tries, 65535); next++) {
    if (await isPortFree(next, hostname)) return next
  }
  return undefined
}

/**
 * The port to listen on: the one asked for when it is free. When it is in use: in a terminal, asks to
 * take the next free one; with `--yes`, takes it; otherwise fails, naming `--port` and a free port.
 */
export const resolvePort = async (session: Session, port: number, hostname: string): Promise<number> => {
  if (await isPortFree(port, hostname)) return port

  const next = await findFreePort(port, hostname)
  if (next === undefined) throw new CliError(NO_FREE_PORT(port), PORT_HINT(session.command))

  if (session.canPrompt) {
    if (!(await session.confirm({ message: USE_NEXT_PORT(port, next), initialValue: true }))) {
      throw new CliError(PORT_IN_USE(port, hostname), PORT_HINT(session.command))
    }
    session.answer({ port: next })
    return next
  }
  if (session.yes) {
    ui.warn(USING_NEXT_PORT(port, next))
    session.assume({ port: next })
    return next
  }
  throw new CliError(PORT_IN_USE(port, hostname), PORT_HINT(session.command, next))
}
