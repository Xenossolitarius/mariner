import fs from 'node:fs'
import path from 'node:path'
import { AB_BEFORE_DIR, PKG_DIR, WORKSPACE } from './config'

// `--profile <cell>` and `bench:ab --profile`: the `.cpuprofile` and `.heapprofile` files the profiling agent
// (lib/profile-agent.mjs) writes for every process of the server over the measured window, read back as where the CPU
// and the allocations went, so optimizing starts from the hot spots:
//
// - self time: the function on top of the stack, grouped by package (mariner-fe, an app's server module or cargo,
//   Node's internals, a dependency, GC, V8). Most of a request's time is Node's own (building a `Request`, writing
//   headers, `stat`), which self time alone leaves in one opaque bucket;
// - owned time: each sample charged to the nearest Mariner or app function on its stack (its own code and the Node and
//   library code it called), so that bucket is split by the Mariner function that caused it. A sample with neither on
//   its stack stays with its package (`node internals, not under Mariner`: the HTTP parser, the socket, timers); GC and
//   V8's own time have no stack;
// - total time: every Mariner function with everything under it (apps included), each sample counted once per function;
// - allocations: the bytes sampled (objects already collected included), charged to owners the same way: what makes
//   the GC's work.
//
// Per view: the window's views divide each figure, so two profiles of the same scenario compare (`diffProfiles`).

type CallFrame = { functionName: string; url: string; lineNumber: number }
type ProfileNode = { id: number; callFrame: CallFrame; children?: number[] }
type CpuProfile = { nodes: ProfileNode[]; samples: number[]; timeDeltas: number[] }
type HeapNode = { callFrame: CallFrame; selfSize: number; children?: HeapNode[] }
type HeapProfile = { head: HeapNode; samplingInterval?: number }

/** A function as the summaries name it: its name, `file:line` (Mariner's as `dist/…`, the same in both copies) and package */
export type Fn = { name: string; where: string; group: string }
export type HotSpot = Fn & { selfMs: number; share: number }
/** `ms`: its own time and the Node and library code it called (up to the next Mariner or app function) */
export type Owned = Fn & { ms: number; selfMs: number; share: number }
/** `ms`: every sample with this function on the stack */
export type Total = Fn & { ms: number; share: number }
export type Allocated = Fn & { bytes: number; share: number }

/** One process's event loop over the window (the agent's `.loop.json`) */
export type LoopStats = {
  pid: number
  role: string
  windowMs: number
  delay: { p50: number; p99: number; max: number; mean: number }
  utilization: number
  activeMs: number
}

export type Allocations = {
  /** Bytes sampled over the window, every process */
  bytes: number
  /** The heap sampler's mean interval, bytes */
  interval?: number
  byOwner: Record<string, number>
  /** Owners by bytes, highest first */
  spots: Allocated[]
}

export type ProfileSummary = {
  files: string[]
  /** Sampled time, ms, idle left out */
  busyMs: number
  /** The views the window completed (per-view figures, a comparison of two profiles) */
  views?: number
  /** Self time by package (mariner-fe, an app's server module, node internals, GC, a dependency, V8), ms */
  byGroup: Record<string, number>
  /** Owned time by the owner's package (`…, not under Mariner` for a sample with no Mariner or app frame), ms */
  byOwner: Record<string, number>
  /** Every function by self time, highest first */
  spots: HotSpot[]
  /** Mariner's and the apps' functions by owned time, highest first */
  owned: Owned[]
  /** Mariner's functions by total time, highest first */
  totals: Total[]
  allocations?: Allocations
  loops: LoopStats[]
}

export const MARINER = 'mariner-fe'
/** The package's `dist/` and the A/B's saved copy of it (`bench:ab save`): both are mariner-fe */
const MARINER_DISTS = [path.join(PKG_DIR, 'dist'), path.join(AB_BEFORE_DIR, 'dist')].map((dir) => `${dir}/`)
const IDLE = new Set(['(idle)'])
const NO_STACK = new Set(['GC', 'V8', 'V8 (program)'])

/** A frame's file (macOS's temp dir is under /private: the workspace's path without it) */
const fileOf = (url: string) =>
  (url.startsWith('file://') ? decodeURIComponent(new URL(url).pathname) : url).replace(/^\/private\/var\//, '/var/')

const marinerDist = (file: string) => MARINER_DISTS.find((dir) => file.startsWith(dir))

/** Which package a function's code is in */
export const groupOf = (url: string, name: string) => {
  const file = fileOf(url)
  if (name === '(garbage collector)') return 'GC'
  if (name === '(program)') return 'V8 (program)'
  if (marinerDist(file)) return MARINER
  // A server module bundles everything its app imports (Vue, React, Lighthouse): its app's name. Its cargo apart
  const app = /\/mariner-bench\/dist\/bench\/([^/]+)\/([^/]+)$/.exec(file)
  if (app) return `${app[1]} ${/^cargo\.m?js$/.test(app[2]!) ? 'cargo' : 'server module'}`
  if (file.startsWith('node:') || (!file && !name.startsWith('('))) return 'node internals'
  const pkg = /.*\/node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(file)
  if (pkg) return pkg[1]!
  return file ? 'other' : 'V8'
}

const whereOf = (url: string, line: number) => {
  const file = fileOf(url)
  if (!file) return ''
  const dist = marinerDist(file)
  const short = dist
    ? `dist/${file.slice(dist.length)}`
    : file.startsWith(PKG_DIR)
      ? path.relative(PKG_DIR, file)
      : file.startsWith(WORKSPACE)
        ? path.relative(WORKSPACE, file)
        : file.replace(/^.*\/node_modules\//, '')
  return `${short}:${line + 1}`
}

const frameFn = ({ functionName, url, lineNumber }: CallFrame): Fn => {
  const name = functionName || '(anonymous)'
  return { name, where: whereOf(url, lineNumber), group: groupOf(url, name) }
}

/** Mariner's and the apps' functions own the samples under them */
const owns = (group: string) => group === MARINER || / (server module|cargo)$/.test(group)

/** Where a sample with no Mariner or app frame goes: its own package, marked (GC and V8 have no stack: as they are) */
const unowned = (fn: Fn): Fn => (NO_STACK.has(fn.group) ? fn : { ...fn, group: `${fn.group}, not under Mariner` })

const keyOf = (fn: Fn) => `${fn.name} ${fn.where}`

type Tally<T> = Map<string, T>
const add = <T extends Fn>(tally: Tally<T>, fn: Fn, make: () => T, update: (entry: T) => void) => {
  const key = keyOf(fn)
  let entry = tally.get(key)
  if (!entry) tally.set(key, (entry = make()))
  update(entry)
}

/** One `.cpuprofile`'s samples into the tallies */
const readCpu = (
  profile: CpuProfile,
  tallies: {
    self: Tally<Omit<HotSpot, 'share'>>
    owned: Tally<Omit<Owned, 'share'>>
    totals: Tally<Omit<Total, 'share'>>
    byGroup: Record<string, number>
    byOwner: Record<string, number>
  },
) => {
  const nodes = new Map(profile.nodes.map((node) => [node.id, node]))
  const parent = new Map<number, number>()
  for (const node of profile.nodes) for (const child of node.children ?? []) parent.set(child, node.id)
  const fns = new Map<number, Fn>()
  const fnOf = (id: number) => {
    let fn = fns.get(id)
    if (!fn) fns.set(id, (fn = frameFn(nodes.get(id)!.callFrame)))
    return fn
  }
  // The nearest owning frame above or at a node, and the Mariner functions on its path (each once)
  const owners = new Map<number, Fn | null>()
  const ownerOf = (id: number): Fn | null => {
    if (owners.has(id)) return owners.get(id)!
    const fn = fnOf(id)
    const up = parent.get(id)
    const owner = owns(fn.group) ? fn : up === undefined ? null : ownerOf(up)
    owners.set(id, owner)
    return owner
  }
  const chains = new Map<number, Fn[]>()
  const chainOf = (id: number): Fn[] => {
    let chain = chains.get(id)
    if (chain) return chain
    const up = parent.get(id)
    const above = up === undefined ? [] : chainOf(up)
    const fn = fnOf(id)
    chain = fn.group === MARINER && !above.some((other) => keyOf(other) === keyOf(fn)) ? [...above, fn] : above
    chains.set(id, chain)
    return chain
  }
  let busy = 0
  profile.samples.forEach((id, index) => {
    const fn = fnOf(id)
    if (IDLE.has(fn.name)) return
    const ms = (profile.timeDeltas[index] ?? 0) / 1000
    busy += ms
    tallies.byGroup[fn.group] = (tallies.byGroup[fn.group] ?? 0) + ms
    add(
      tallies.self,
      fn,
      () => ({ ...fn, selfMs: 0 }),
      (entry) => (entry.selfMs += ms),
    )
    const owner = ownerOf(id) ?? unowned(fn)
    tallies.byOwner[owner.group] = (tallies.byOwner[owner.group] ?? 0) + ms
    add(
      tallies.owned,
      owner,
      () => ({ ...owner, ms: 0, selfMs: 0 }),
      (entry) => {
        entry.ms += ms
        if (owner === fn) entry.selfMs += ms
      },
    )
    for (const marinerFn of chainOf(id))
      add(
        tallies.totals,
        marinerFn,
        () => ({ ...marinerFn, ms: 0 }),
        (entry) => (entry.ms += ms),
      )
  })
  return busy
}

/** One `.heapprofile`'s sampled bytes, charged to owners as the CPU is */
const readHeap = (profile: HeapProfile, spots: Tally<Omit<Allocated, 'share'>>, byOwner: Record<string, number>) => {
  let bytes = 0
  const walk = (node: HeapNode, owner: Fn | null) => {
    const fn = frameFn(node.callFrame)
    const own = owns(fn.group) ? fn : owner
    if (node.selfSize > 0) {
      bytes += node.selfSize
      const to = own ?? unowned(fn)
      byOwner[to.group] = (byOwner[to.group] ?? 0) + node.selfSize
      add(
        spots,
        to,
        () => ({ ...to, bytes: 0 }),
        (entry) => (entry.bytes += node.selfSize),
      )
    }
    for (const child of node.children ?? []) walk(child, own)
  }
  walk(profile.head, null)
  return bytes
}

const ranked = <T extends object>(tally: Tally<T>, by: (entry: T) => number, whole: number) =>
  [...tally.values()].map((entry) => ({ ...entry, share: whole ? by(entry) / whole : 0 })).sort((a, b) => by(b) - by(a))

/**
 * Every function's self, owned and total time in these `.cpuprofile` files (summed across them), the allocations of
 * their `.heapprofile`s and the loops of their `.loop.json`s; `views`: the views the window completed
 */
export const summarizeProfiles = (files: string[], { views }: { views?: number } = {}): ProfileSummary => {
  const self: Tally<Omit<HotSpot, 'share'>> = new Map()
  const owned: Tally<Omit<Owned, 'share'>> = new Map()
  const totals: Tally<Omit<Total, 'share'>> = new Map()
  const byGroup: Record<string, number> = {}
  const byOwner: Record<string, number> = {}
  const allocated: Tally<Omit<Allocated, 'share'>> = new Map()
  const allocatedByOwner: Record<string, number> = {}
  const loops: LoopStats[] = []
  let busyMs = 0
  let bytes = 0
  let heaps = 0
  let interval: number | undefined
  for (const file of files) {
    busyMs += readCpu(JSON.parse(fs.readFileSync(file, 'utf8')) as CpuProfile, {
      self,
      owned,
      totals,
      byGroup,
      byOwner,
    })
    const heap = file.replace(/\.cpuprofile$/, '.heapprofile')
    if (fs.existsSync(heap)) {
      const profile = JSON.parse(fs.readFileSync(heap, 'utf8')) as HeapProfile
      interval ??= profile.samplingInterval
      bytes += readHeap(profile, allocated, allocatedByOwner)
      heaps++
    }
    const loop = file.replace(/\.cpuprofile$/, '.loop.json')
    if (fs.existsSync(loop)) loops.push(JSON.parse(fs.readFileSync(loop, 'utf8')) as LoopStats)
  }
  return {
    files,
    busyMs,
    ...(views !== undefined && { views }),
    byGroup,
    byOwner,
    spots: ranked(self, (entry) => entry.selfMs, busyMs),
    owned: ranked(owned, (entry) => entry.ms, busyMs).filter((entry) => owns(entry.group)),
    totals: ranked(totals, (entry) => entry.ms, busyMs),
    ...(heaps && {
      allocations: {
        bytes,
        ...(interval && { interval }),
        byOwner: allocatedByOwner,
        spots: ranked(allocated, (entry) => entry.bytes, bytes),
      },
    }),
    loops,
  }
}

/** A summary as written to `{cell}-summary.json`: the long lists cut */
export const storedSummary = (summary: ProfileSummary, keep = 200): ProfileSummary => ({
  ...summary,
  spots: summary.spots.slice(0, keep),
  owned: summary.owned.slice(0, keep),
  totals: summary.totals.slice(0, keep),
  ...(summary.allocations && {
    allocations: { ...summary.allocations, spots: summary.allocations.spots.slice(0, keep) },
  }),
})

const share = (part: number, whole: number) => `${((part / (whole || 1)) * 100).toFixed(1).padStart(5)}%`
const sizeOf = (bytes: number) =>
  bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${(bytes / 1024).toFixed(1)} KB`
const groups = (byGroup: Record<string, number>, whole: number) =>
  Object.entries(byGroup)
    .sort(([, a], [, b]) => b - a)
    .filter(([, value]) => value / (whole || 1) >= 0.001)
    .map(([group, value]) => `${group} ${share(value, whole).trim()}`)
    .join(' · ')

/** The summary as lines: the packages, Mariner's functions by owned and total time, allocations, then the event loops */
export const profileLines = (summary: ProfileSummary, top = 15) => {
  const { busyMs, views } = summary
  const perView = (ms: number) => (views ? `${((ms * 1000) / views).toFixed(1).padStart(7)} µs` : '')
  const name = (fn: Fn) => `${fn.name.slice(0, 40).padEnd(40)}  ${fn.where}`
  const lines = [
    `  ${summary.files.length} process${summary.files.length > 1 ? 'es' : ''}, ${busyMs.toFixed(0)} ms of CPU sampled ` +
      `in the window (idle left out)${views ? `, ${views} views: ${((busyMs * 1000) / views).toFixed(0)} µs a view` : ''}`,
    `  By package, self time (the function on top of the stack):`,
    `    ${groups(summary.byGroup, busyMs)}`,
    `  By owner (each sample charged to the nearest Mariner or app function on its stack):`,
    `    ${groups(summary.byOwner, busyMs)}`,
    `  ${MARINER} by owned time (its own and the Node and library code it called)${views ? ', per view' : ''}:`,
    ...summary.owned
      .filter((entry) => entry.group === MARINER)
      .slice(0, top)
      .map(
        (entry) =>
          `    ${perView(entry.ms)} ${share(entry.ms, busyMs)}  (self ${share(entry.selfMs, busyMs).trim()})  ${name(entry)}`,
      ),
    `  ${MARINER} by total time (everything under it, the apps' renders included):`,
    ...summary.totals
      .slice(0, 10)
      .map((entry) => `    ${perView(entry.ms)} ${share(entry.ms, busyMs)}  ${name(entry)}`),
  ]
  const allocations = summary.allocations
  if (allocations) {
    lines.push(
      `  Allocations: ${sizeOf(allocations.bytes)} sampled${views ? `, ${sizeOf(allocations.bytes / views)} a view` : ''}` +
        ` (every ${allocations.interval ? sizeOf(allocations.interval) : '?'} on average, collected objects included), by owner:`,
      `    ${groups(allocations.byOwner, allocations.bytes)}`,
      ...allocations.spots
        .slice(0, 10)
        .map(
          (entry) =>
            `    ${(views ? sizeOf(entry.bytes / views) : sizeOf(entry.bytes)).padStart(9)} ${share(entry.bytes, allocations.bytes)}  ${name(entry)}  [${entry.group}]`,
        ),
    )
  }
  lines.push(
    `  Everything, by self time:`,
    ...summary.spots
      .slice(0, 10)
      .map((spot) => `    ${perView(spot.selfMs)} ${share(spot.selfMs, busyMs)}  ${name(spot)}  [${spot.group}]`),
    `  Event loop over the window:`,
    ...summary.loops
      .sort((a, b) => a.role.localeCompare(b.role) || a.pid - b.pid)
      .map(
        (loop) =>
          `    ${`${loop.role} ${loop.pid}`.padEnd(14)} used ${(loop.utilization * 100).toFixed(0).padStart(3)}%  ` +
          `delay p50 ${loop.delay.p50.toFixed(1)} ms, p99 ${loop.delay.p99.toFixed(1)} ms, max ${loop.delay.max.toFixed(1)} ms`,
      ),
  )
  return lines
}

/**
 * A function's identity across two builds: its name and file (a change moves lines); an anonymous one's line too.
 * Two named functions of one name in one file are one row
 */
const diffKey = (fn: Fn) =>
  fn.name === '(anonymous)' ? `${fn.name} ${fn.where}` : `${fn.name} ${fn.where.replace(/:\d+$/, '')}`

export type DiffRow = {
  name: string
  where: string
  group: string
  /** Per view: µs of CPU, or bytes allocated */
  before: number
  after: number
  /** Its share of the profile: of the CPU sampled, or of the bytes allocated */
  beforeShare: number
  afterShare: number
}
export type ProfileDiff = {
  /** CPU sampled per view, µs */
  busy: { before: number; after: number }
  /** Owned time per view by the owner's package, µs, with its share of the CPU sampled */
  byOwner: DiffRow[]
  /**
   * Mariner's and the apps' functions by owned time, by how much their share of the CPU moved: a sample's time is
   * wall time, so a window on slower cores samples everything longer, its shares the same
   */
  rows: DiffRow[]
  /** Bytes allocated per view, when both have heap profiles (bytes do not depend on the cores): by bytes moved */
  allocated?: { before: number; after: number; rows: DiffRow[] }
}

/** Two profiles of one scenario at one rate, per view: what moved (each needs its views) */
export const diffProfiles = (before: ProfileSummary, after: ProfileSummary, top = 15): ProfileDiff => {
  const perView = (summary: ProfileSummary, scale: number) => (value: number) => (value * scale) / (summary.views || 1)
  const rowsOf = <T extends Fn>(
    entries: [T[], T[]],
    value: (entry: T) => number,
    scale: number,
    whole: [number, number],
    by: 'share' | 'amount',
  ) => {
    const rows = new Map<string, DiffRow>()
    const sides = [
      ['before', 'beforeShare', perView(before, scale), whole[0]],
      ['after', 'afterShare', perView(after, scale), whole[1]],
    ] as const
    sides.forEach(([side, shareSide, per, total], index) => {
      for (const entry of entries[index]!) {
        const key = diffKey(entry)
        const row = rows.get(key) ?? {
          name: entry.name,
          where: entry.where,
          group: entry.group,
          before: 0,
          after: 0,
          beforeShare: 0,
          afterShare: 0,
        }
        row[side] += per(value(entry))
        row[shareSide] += total ? value(entry) / total : 0
        if (side === 'after') row.where = entry.where
        rows.set(key, row)
      }
    })
    const moved = (row: DiffRow) =>
      by === 'share' ? Math.abs(row.afterShare - row.beforeShare) : Math.abs(row.after - row.before)
    return [...rows.values()].sort((x, y) => moved(y) - moved(x)).slice(0, top)
  }
  const owners = (summary: ProfileSummary) =>
    Object.entries(summary.byOwner).map(([group, ms]) => ({ name: group, where: '', group, ms }))
  const allocated =
    before.allocations && after.allocations
      ? {
          before: before.allocations.bytes / (before.views || 1),
          after: after.allocations.bytes / (after.views || 1),
          rows: rowsOf(
            [before.allocations.spots, after.allocations.spots],
            (entry) => entry.bytes,
            1,
            [before.allocations.bytes, after.allocations.bytes],
            'amount',
          ),
        }
      : undefined
  return {
    busy: { before: perView(before, 1000)(before.busyMs), after: perView(after, 1000)(after.busyMs) },
    byOwner: rowsOf([owners(before), owners(after)], (entry) => entry.ms, 1000, [before.busyMs, after.busyMs], 'share'),
    rows: rowsOf([before.owned, after.owned], (entry) => entry.ms, 1000, [before.busyMs, after.busyMs], 'share'),
    ...(allocated && { allocated }),
  }
}

/** A diff as lines: per view `before → after`, and for the CPU each row's share of the profile */
export const diffLines = (diff: ProfileDiff, top = 12) => {
  const µs = (value: number) => `${value.toFixed(1)} µs`
  const kb = (value: number) => `${(value / 1024).toFixed(1)} KB`
  const change = (before: number, after: number, unit: (value: number) => string) =>
    `${unit(before).padStart(10)} → ${unit(after).padStart(10)}`
  const pct = (share: number) => `${(share * 100).toFixed(1)}%`
  const points = (row: DiffRow) => {
    const moved = (row.afterShare - row.beforeShare) * 100
    return `${pct(row.beforeShare).padStart(6)} → ${pct(row.afterShare).padStart(6)} ${`(${moved >= 0 ? '+' : '−'}${Math.abs(moved).toFixed(1)} pt)`.padStart(10)}`
  }
  const fn = (row: DiffRow) => `${row.name.slice(0, 36).padEnd(36)}  ${row.where}`
  const lines = [
    `  Profiles (one window each: where the change went; the A/B's counts are the measure), per view and as a ` +
      `share of each profile (CPU time moves with the cores, shares do not):`,
    `    CPU sampled ${change(diff.busy.before, diff.busy.after, µs)}`,
    `    By owner:`,
    ...diff.byOwner
      .filter((row) => Math.abs(row.afterShare - row.beforeShare) >= 0.001)
      .slice(0, 8)
      .map((row) => `      ${change(row.before, row.after, µs)}  ${points(row)}  ${row.group}`),
    `    Functions by owned time, by how much their share moved:`,
    ...diff.rows.slice(0, top).map((row) => `      ${change(row.before, row.after, µs)}  ${points(row)}  ${fn(row)}`),
  ]
  if (diff.allocated)
    lines.push(
      `    Allocated   ${change(diff.allocated.before, diff.allocated.after, kb)}`,
      ...diff.allocated.rows
        .slice(0, 8)
        .map((row) => `      ${change(row.before, row.after, kb)}  ${fn(row)}  [${row.group}]`),
    )
  return lines
}
