import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { CONNECTIONS_DIR } from './config'
import { processTable, treeOf } from './cpu'

// The connections a server under test accepted and opened, as its preloaded counter (servers/connections.mjs) keeps
// them: each process of its tree asked with SIGWINCH, its file read and the counts summed. A CPU window reads them
// before and after it: the new connections a view made (Laravel in front: PHP's render calls to Mariner; Mariner in
// front: its calls to nginx). The system cannot say: on macOS 27 a process pnpm 12 started gets no socket from netstat
// (its counters read 0 too), and lsof sees no connection once closed

/** The connections accepted and opened; `renders`: the island renders, counted where asked (BENCH_COUNT_RENDERS) */
export type ConnectionCounts = { accepted: number; opened: number; renders: number }

/**
 * The counts of every process in the trees of `roots`, summed; undefined when one did not answer within `timeout` ms
 * (a server started without the counter, or gone)
 */
export const connectionCounts = async (
  roots: number[],
  { dir = CONNECTIONS_DIR, timeout = 2000 }: { dir?: string; timeout?: number } = {},
): Promise<ConnectionCounts | undefined> => {
  const pids = treeOf(await processTable(), roots).map((row) => row.pid)
  if (!pids.length) return undefined
  fs.mkdirSync(dir, { recursive: true })
  const files = pids.map((pid) => path.join(dir, `${pid}.json`))
  for (const file of files) fs.rmSync(file, { force: true })
  try {
    for (const pid of pids) process.kill(pid, 'SIGWINCH')
  } catch {
    return undefined
  }
  const until = Date.now() + timeout
  while (!files.every((file) => fs.existsSync(file))) {
    if (Date.now() > until) return undefined
    await sleep(10)
  }
  const counts = files.map((file) => JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<ConnectionCounts>)
  for (const file of files) fs.rmSync(file, { force: true })
  return counts.reduce<ConnectionCounts>(
    (sum, one) => ({
      accepted: sum.accepted + (one.accepted ?? 0),
      opened: sum.opened + (one.opened ?? 0),
      renders: sum.renders + (one.renders ?? 0),
    }),
    { accepted: 0, opened: 0, renders: 0 },
  )
}
