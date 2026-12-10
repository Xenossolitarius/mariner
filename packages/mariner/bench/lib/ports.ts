import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { PORTS } from './config'

/** The bench's ports by number, for naming a connection's ends */
const NAMES = new Map<number, string>(Object.entries(PORTS).map(([name, port]) => [port, name]))

/** The first port the system hands out to clients (macOS's and IANA's; Linux's starts at 32768) */
const EPHEMERAL = process.platform === 'darwin' ? 49152 : 32768

/**
 * A connection end's port as the bench knows it: a server of its own (`capacity:4978`; 4970–4999 are the bench's),
 * another listening port (`port 5037`), else `ephemeral`
 */
const endOf = (address: string) => {
  const port = Number(address.slice(address.lastIndexOf('.') + 1))
  const name = NAMES.get(port) ?? (port >= 4970 && port <= 4999 ? 'bench' : undefined)
  if (name) return `${name}:${port}`
  return port < EPHEMERAL ? `port ${port}` : 'ephemeral'
}

/**
 * TCP sockets in TIME_WAIT on the machine, and how many per pair of ends (`local → remote`). The end in TIME_WAIT is
 * the one that closed first: `ephemeral → site:4970` is a client of the site that closed its connection (the proxy),
 * `capacity:4978 → ephemeral` the server under test closing one of its clients'. Each holds its port pair for 2 × MSL
 * (on macOS 30 s, of 16,384 ephemeral ports). `listed` false where netstat or ss cannot tell: none there, or none
 * listed (macOS 27 lists no socket to a process pnpm 12 started, not even its header)
 */
export const timeWaits = async () => {
  const byEnds: Record<string, number> = {}
  let total = 0
  let listed = false
  try {
    if (process.platform === 'darwin') {
      const { stdout } = await promisify(execFile)('netstat', ['-an', '-p', 'tcp'], { maxBuffer: 64 << 20 })
      listed = stdout.includes('Proto')
      for (const line of stdout.split('\n')) {
        if (!line.includes('TIME_WAIT')) continue
        const [, , , local, remote] = line.trim().split(/\s+/)
        if (!local || !remote) continue
        total++
        const ends = `${endOf(local)} → ${endOf(remote)}`
        byEnds[ends] = (byEnds[ends] ?? 0) + 1
      }
    } else {
      const { stdout } = await promisify(execFile)('ss', ['-Htan', 'state', 'time-wait'], { maxBuffer: 64 << 20 })
      listed = true
      for (const line of stdout.split('\n')) {
        const [, , local, remote] = line.trim().split(/\s+/)
        if (!local || !remote) continue
        total++
        // ss writes host:port
        const ends = `${endOf(local.replace(/:(\d+)$/, '.$1'))} → ${endOf(remote.replace(/:(\d+)$/, '.$1'))}`
        byEnds[ends] = (byEnds[ends] ?? 0) + 1
      }
    }
  } catch {
    // no netstat or ss: nothing known
  }
  return { total, byEnds, listed }
}

/** The pairs of ends, most first: `ephemeral → site:4970 6012 · …` */
export const timeWaitLine = ({ byEnds }: { byEnds: Record<string, number> }) =>
  Object.entries(byEnds)
    .sort((a, b) => b[1] - a[1])
    .map(([ends, count]) => `${ends} ${count}`)
    .join(' · ')
