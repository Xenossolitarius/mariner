import fs from 'node:fs'
import path from 'node:path'
import { PKG_DIR, WORKSPACE } from './config'

// `--profile <cell>`: the `.cpuprofile` files the profiling agent (lib/profile-agent.mjs) writes for every process of
// the server over the measured window, read back as the functions that took the most CPU themselves (self time),
// grouped by package, with each process's event loop, so optimizing starts from the hot spots

type CallFrame = { functionName: string; url: string; lineNumber: number }
type ProfileNode = { id: number; callFrame: CallFrame }
type CpuProfile = { nodes: ProfileNode[]; samples: number[]; timeDeltas: number[] }

export type HotSpot = { name: string; where: string; group: string; selfMs: number; share: number }

/** One process's event loop over the window (the agent's `.loop.json`) */
export type LoopStats = {
  pid: number
  role: string
  windowMs: number
  delay: { p50: number; p99: number; max: number; mean: number }
  utilization: number
  activeMs: number
}

export type ProfileSummary = {
  files: string[]
  /** Sampled time, ms, idle left out */
  busyMs: number
  /** Self time by package (mariner-fe, an app's server module, node internals, GC, a dependency, V8), ms */
  byGroup: Record<string, number>
  /** Every function by self time, highest first */
  spots: HotSpot[]
  loops: LoopStats[]
}

export const MARINER = 'mariner-fe'
const MARINER_DIST = `${path.join(PKG_DIR, 'dist')}/`
const IDLE = new Set(['(idle)'])

/** A frame's file (macOS's temp dir is under /private: the workspace's path without it) */
const fileOf = (url: string) =>
  (url.startsWith('file://') ? decodeURIComponent(new URL(url).pathname) : url).replace(/^\/private\/var\//, '/var/')

/** Which package a function's code is in */
const groupOf = (url: string, name: string) => {
  const file = fileOf(url)
  if (name === '(garbage collector)') return 'GC'
  if (name === '(program)') return 'V8 (program)'
  if (file.startsWith(MARINER_DIST)) return MARINER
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
  const short = file.startsWith(PKG_DIR)
    ? path.relative(PKG_DIR, file)
    : file.startsWith(WORKSPACE)
      ? path.relative(WORKSPACE, file)
      : file.replace(/^.*\/node_modules\//, '')
  return `${short}:${line + 1}`
}

/** The self time of every function in these `.cpuprofile` files, summed across them, and the loops' `.loop.json` */
export const summarizeProfiles = (files: string[]): ProfileSummary => {
  const bySpot = new Map<string, Omit<HotSpot, 'share'>>()
  const byGroup: Record<string, number> = {}
  const loops: LoopStats[] = []
  let busyMs = 0
  for (const file of files) {
    const profile = JSON.parse(fs.readFileSync(file, 'utf8')) as CpuProfile
    const nodes = new Map(profile.nodes.map((node) => [node.id, node]))
    profile.samples.forEach((id, i) => {
      const { functionName, url, lineNumber } = nodes.get(id)!.callFrame
      const name = functionName || '(anonymous)'
      if (IDLE.has(name)) return
      const ms = (profile.timeDeltas[i] ?? 0) / 1000
      busyMs += ms
      const group = groupOf(url, name)
      byGroup[group] = (byGroup[group] ?? 0) + ms
      const where = whereOf(url, lineNumber)
      const key = `${name} ${where}`
      const spot = bySpot.get(key) ?? { name, where, group, selfMs: 0 }
      spot.selfMs += ms
      bySpot.set(key, spot)
    })
    const loop = file.replace(/\.cpuprofile$/, '.loop.json')
    if (fs.existsSync(loop)) loops.push(JSON.parse(fs.readFileSync(loop, 'utf8')) as LoopStats)
  }
  const spots = [...bySpot.values()]
    .map((spot) => ({ ...spot, share: busyMs ? spot.selfMs / busyMs : 0 }))
    .sort((a, b) => b.selfMs - a.selfMs)
  return { files, busyMs, byGroup, spots, loops }
}

/** The summary as lines: the time by package, Mariner's top functions, everything's, then each process's loop */
export const profileLines = (summary: ProfileSummary, top = 15) => {
  const percent = (ms: number) => `${((ms / (summary.busyMs || 1)) * 100).toFixed(1).padStart(5)}%`
  const line = (spot: HotSpot, group = false) =>
    `    ${spot.selfMs.toFixed(0).padStart(6)} ms ${percent(spot.selfMs)}  ${spot.name.slice(0, 44).padEnd(44)}  ` +
    `${spot.where}${group ? `  [${spot.group}]` : ''}`
  return [
    `  ${summary.files.length} processes, ${summary.busyMs.toFixed(0)} ms of CPU sampled in the window (idle left out), by package:`,
    `    ${Object.entries(summary.byGroup)
      .sort(([, a], [, b]) => b - a)
      .map(([group, ms]) => `${group} ${percent(ms).trim()}`)
      .join(' · ')}`,
    `  ${MARINER}, by self time:`,
    ...summary.spots
      .filter((spot) => spot.group === MARINER)
      .slice(0, top)
      .map((spot) => line(spot)),
    `  Everything, by self time:`,
    ...summary.spots.slice(0, top).map((spot) => line(spot, true)),
    `  Event loop over the window:`,
    ...summary.loops
      .sort((a, b) => a.role.localeCompare(b.role) || a.pid - b.pid)
      .map(
        (loop) =>
          `    ${`${loop.role} ${loop.pid}`.padEnd(14)} used ${(loop.utilization * 100).toFixed(0).padStart(3)}%  ` +
          `delay p50 ${loop.delay.p50.toFixed(1)} ms, p99 ${loop.delay.p99.toFixed(1)} ms, max ${loop.delay.max.toFixed(1)} ms`,
      ),
  ]
}
