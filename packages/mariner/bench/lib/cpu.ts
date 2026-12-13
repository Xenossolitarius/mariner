import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

// The CPU a process tree has used, from `ps`: the bench's efficiency measure (the CPU a page view costs every process
// in its path) reads it before and after a window. Every load scenario uses it (lib/load-scenario.ts): keep the signature

const run = promisify(execFile)

/** `ps`'s `time` (user + system): `m:ss.ss` on macOS (minutes past 60 too), `[dd-]hh:mm:ss` on Linux, in ms */
export const cpuTimeMs = (text: string) => {
  const [days, clock] = text.includes('-') ? text.split('-') : ['0', text]
  const parts = clock!.split(':').map(Number)
  if (parts.some((part) => !Number.isFinite(part))) return 0
  const seconds = parts.reduce((sum, part) => sum * 60 + part, 0)
  return Math.round((Number(days) * 86_400 + seconds) * 1000)
}

type Row = { pid: number; ppid: number; cpuMs: number; rssKb: number }

/** Every process: pid, parent, CPU so far (ms), resident memory (KiB) */
export const processTable = async (): Promise<Row[]> => {
  const { stdout } = await run('ps', ['-A', '-o', 'pid=,ppid=,time=,rss='], { maxBuffer: 16 * 1024 * 1024 })
  const rows: Row[] = []
  for (const line of stdout.split('\n')) {
    const [pid, ppid, time, rss] = line.trim().split(/\s+/)
    if (!pid || !time) continue
    rows.push({ pid: Number(pid), ppid: Number(ppid), cpuMs: cpuTimeMs(time), rssKb: Number(rss) || 0 })
  }
  if (process.platform === 'linux') {
    await Promise.all(
      rows.map(async (row) => {
        row.cpuMs = (await procCpuMs(row.pid)) ?? row.cpuMs
      }),
    )
  }
  return rows
}

/**
 * Linux: a process's user + system time from `/proc/{pid}/stat` (its 14th and 15th fields, in clock ticks of 10 ms),
 * as `ps` gives it in whole seconds only there. Undefined once the process is gone
 */
export const procCpuMs = async (pid: number) => {
  try {
    const stat = await fs.readFile(`/proc/${pid}/stat`, 'utf8')
    // The fields after the command's name, which is in parentheses and may hold spaces: the 3rd field first
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
    const ticks = Number(fields[11]) + Number(fields[12])
    return Number.isFinite(ticks) ? ticks * 10 : undefined
  } catch {
    return undefined
  }
}

/** These processes and all their descendants, from a table */
export const treeOf = (rows: Row[], rootPids: number[]) => {
  const children = new Map<number, Row[]>()
  for (const row of rows) children.set(row.ppid, [...(children.get(row.ppid) ?? []), row])
  const byPid = new Map(rows.map((row) => [row.pid, row]))
  const tree: Row[] = []
  const seen = new Set<number>()
  const queue = rootPids.filter((pid) => byPid.has(pid))
  while (queue.length) {
    const pid = queue.shift()!
    if (seen.has(pid)) continue
    seen.add(pid)
    tree.push(byPid.get(pid)!)
    for (const child of children.get(pid) ?? []) queue.push(child.pid)
  }
  return tree
}

/**
 * The CPU (user + system, ms) and resident memory (KiB) of these processes and all their descendants, now. A process
 * that exited no longer counts: read it before and after a window of the same processes (10 ms resolution on macOS and,
 * through `/proc`, on Linux)
 */
export const processTreeCpu = async (rootPids: number[]): Promise<{ cpuMs: number; rssKb: number }> =>
  (await processTreesCpu([rootPids]))[0]!

/** `processTreeCpu` of several trees from one reading of the table (the same instant for all) */
export const processTreesCpu = async (groups: number[][]): Promise<Array<{ cpuMs: number; rssKb: number }>> => {
  const rows = await processTable()
  return groups.map((pids) => {
    const tree = treeOf(rows, pids)
    return {
      cpuMs: tree.reduce((sum, row) => sum + row.cpuMs, 0),
      rssKb: tree.reduce((sum, row) => sum + row.rssKb, 0),
    }
  })
}

/**
 * What a process tree did, from macOS's counters (lib/rusage.py): CPU time, the part on performance cores, the work;
 * `peakBytes` the most memory each process held in its life (its peak physical footprint), summed over the tree
 */
export type Usage = { cpuMs: number; pCpuMs: number; instructions: number; cycles: number; peakBytes: number }

const RUSAGE = path.join(import.meta.dirname, 'rusage.py')
/** Whether the counters can be read here (macOS with python3): known after the first try */
let counters: boolean | undefined

/** Each pid's counters (macOS: lib/rusage.py), or undefined where there are none */
export const processUsage = async (pids: number[]): Promise<Map<number, Usage> | undefined> => {
  if (process.platform !== 'darwin' || counters === false || !pids.length) return undefined
  try {
    const { stdout } = await run('python3', [RUSAGE, ...pids.map(String)])
    const read = JSON.parse(stdout) as Record<
      string,
      { cpuNs: number; pCpuNs: number; instructions: number; cycles: number; peakBytes: number }
    >
    counters = true
    return new Map(
      Object.entries(read).map(([pid, usage]) => [
        Number(pid),
        {
          cpuMs: usage.cpuNs / 1e6,
          pCpuMs: usage.pCpuNs / 1e6,
          instructions: usage.instructions,
          cycles: usage.cycles,
          peakBytes: usage.peakBytes,
        },
      ]),
    )
  } catch {
    counters = false
    return undefined
  }
}

/**
 * The counters of several process trees (each root and its descendants), from one table: summed per tree. Undefined
 * where they cannot be read (not macOS, no python3): CPU time from `ps` is all there is then
 */
export const processTreesUsage = async (groups: number[][]): Promise<Usage[] | undefined> => {
  const rows = await processTable()
  const trees = groups.map((roots) => treeOf(rows, roots).map((row) => row.pid))
  const usage = await processUsage(trees.flat())
  if (!usage) return undefined
  return trees.map((pids) =>
    pids.reduce<Usage>(
      (sum, pid) => {
        const one = usage.get(pid)
        if (!one) return sum
        return {
          cpuMs: sum.cpuMs + one.cpuMs,
          pCpuMs: sum.pCpuMs + one.pCpuMs,
          instructions: sum.instructions + one.instructions,
          cycles: sum.cycles + one.cycles,
          peakBytes: sum.peakBytes + one.peakBytes,
        }
      },
      { cpuMs: 0, pCpuMs: 0, instructions: 0, cycles: 0, peakBytes: 0 },
    ),
  )
}

type NamedRow = Row & { name: string }

/** Every process with its command's name (the executable's base name: `comm` is its path on macOS) */
export const namedProcessTable = async (): Promise<NamedRow[]> => {
  const { stdout } = await run('ps', ['-A', '-o', 'pid=,ppid=,time=,rss=,comm='], { maxBuffer: 16 * 1024 * 1024 })
  const rows: NamedRow[] = []
  for (const line of stdout.split('\n')) {
    const [pid, ppid, time, rss, ...command] = line.trim().split(/\s+/)
    if (!pid || !time) continue
    const name = command.join(' ')
    rows.push({
      pid: Number(pid),
      ppid: Number(ppid),
      cpuMs: cpuTimeMs(time),
      rssKb: Number(rss) || 0,
      name: name.slice(name.lastIndexOf('/') + 1) || name,
    })
  }
  return rows
}

/** The CPU of the processes outside the bench over a span: % of one core, and the busiest of them */
export type ForeignLoad = { cpu: number; top: Array<{ pid: number; name: string; cpu: number }> }

/**
 * What every process outside these trees used between two tables, as % of one core over `ms`. The kernel (pid 0,
 * `kernel_task`) is left out: it carries the bench's own loopback traffic. A process that started in between counts
 * whole, one that exited not at all
 */
export const foreignLoad = (before: NamedRow[], after: NamedRow[], ownRoots: number[], ms: number): ForeignLoad => {
  const own = new Set([...treeOf(before, ownRoots), ...treeOf(after, ownRoots)].map((row) => row.pid))
  const was = new Map(before.map((row) => [row.pid, row]))
  const used: ForeignLoad['top'] = []
  for (const row of after) {
    if (row.pid === 0 || own.has(row.pid)) continue
    const earlier = was.get(row.pid)
    // A pid used again by another process: its whole time
    const spent = earlier && earlier.name === row.name ? row.cpuMs - earlier.cpuMs : row.cpuMs
    if (spent > 0) used.push({ pid: row.pid, name: row.name, cpu: (spent / ms) * 100 })
  }
  used.sort((a, b) => b.cpu - a.cpu)
  const round = (value: number) => Math.round(value * 10) / 10
  return {
    cpu: round(used.reduce((sum, one) => sum + one.cpu, 0)),
    top: used.slice(0, 5).map((one) => ({ ...one, cpu: round(one.cpu) })),
  }
}

/** The busiest foreign processes, for a line: `dotnet 412% · VBCSCompiler 96% · …` */
export const foreignLine = (load: ForeignLoad) =>
  load.top
    .filter((one) => one.cpu >= 1)
    .map((one) => `${one.name} ${Math.round(one.cpu)}%`)
    .join(' · ') || 'none'
