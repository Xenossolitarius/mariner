import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import { machineDifferences, networkDifferences, type Machine, type NetworkLimits } from './compare'
import { REPO_ROOT } from './config'

/**
 * PHP's version, or null when there is no `php`; with `BENCH_PHP_REUSE=0` marked so (Laravel's connections to Mariner
 * not kept: its scenarios are compared only with a run that did the same, compare.ts)
 */
export const phpVersion = () => {
  try {
    const version = execFileSync('php', ['-r', 'echo PHP_VERSION;'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    return process.env.BENCH_PHP_REUSE === '0' ? `${version}, connections not reused` : version
  } catch {
    return null
  }
}

/** A number from a command or a file, or null */
const numberOf = (read: () => string) => {
  try {
    const value = Number.parseInt(read().trim(), 10)
    return Number.isFinite(value) ? value : null
  } catch {
    return null
  }
}

/** The TCP limits a capacity runs into, as the system has them now (`sysctl` on macOS, `/proc` on Linux) */
export const networkLimits = (): NetworkLimits => {
  if (process.platform === 'darwin') {
    const sysctl = (name: string) => () => execFileSync('sysctl', ['-n', name], { encoding: 'utf8' })
    const msl = numberOf(sysctl('net.inet.tcp.msl'))
    const first = numberOf(sysctl('net.inet.ip.portrange.first'))
    const last = numberOf(sysctl('net.inet.ip.portrange.last'))
    return {
      somaxconn: numberOf(sysctl('kern.ipc.somaxconn')),
      timeWait: msl === null ? null : (2 * msl) / 1000,
      ports: first === null || last === null ? null : last - first + 1,
    }
  }
  if (process.platform === 'linux') {
    const proc = (file: string) => () => fs.readFileSync(file, 'utf8')
    const range = proc('/proc/sys/net/ipv4/ip_local_port_range')
    return {
      somaxconn: numberOf(proc('/proc/sys/net/core/somaxconn')),
      // TCP_TIMEWAIT_LEN, fixed in the kernel
      timeWait: 60,
      ports: numberOf(() => {
        const [first, last] = range().trim().split(/\s+/).map(Number)
        return String(last! - first! + 1)
      }),
    }
  }
  return { somaxconn: null, timeWait: null, ports: null }
}

/** Below this listen queue, a capacity past a few thousand requests a second per listener is the system's limit */
export const SOMAXCONN_LOW = 1024

/** Below this much available memory, MB, the run warns: a server paging measures the disk */
export const MEMORY_LOW = 1024

const MB = 1024 * 1024

/**
 * The machine's memory now, MB: its total, what is available to a new process without paging (macOS: `vm_stat`'s free,
 * inactive, speculative and purgeable pages; Linux: MemAvailable), and the swap in use (`vm.swapusage`, /proc/meminfo)
 */
export const memory = (): NonNullable<Machine['memory']> => {
  const total = Math.round(os.totalmem() / MB)
  try {
    if (process.platform === 'darwin') {
      const stat = execFileSync('vm_stat', { encoding: 'utf8' })
      const page = Number(/page size of (\d+) bytes/.exec(stat)?.[1] ?? 16384)
      const pages = (name: string) => Number(new RegExp(`Pages ${name}:\\s+(\\d+)`).exec(stat)?.[1] ?? 0)
      const available = (pages('free') + pages('inactive') + pages('speculative') + pages('purgeable')) * page
      const swap = execFileSync('sysctl', ['-n', 'vm.swapusage'], { encoding: 'utf8' })
      const used = Number(/used = ([\d.]+)M/.exec(swap)?.[1] ?? 0)
      return { total, available: Math.round(available / MB), swapUsed: Math.round(used) }
    }
    if (process.platform === 'linux') {
      const info = fs.readFileSync('/proc/meminfo', 'utf8')
      const kb = (name: string) => Number(new RegExp(`^${name}:\\s+(\\d+) kB`, 'm').exec(info)?.[1] ?? 0)
      return {
        total,
        available: Math.round(kb('MemAvailable') / 1024),
        swapUsed: Math.round((kb('SwapTotal') - kb('SwapFree')) / 1024),
      }
    }
  } catch {
    // no vm_stat or /proc: what Node knows
  }
  return { total, available: Math.round(os.freemem() / MB), swapUsed: 0 }
}

export const machine = (): Machine => ({
  cpu: os.cpus()[0]?.model.trim() ?? 'unknown',
  cores: os.availableParallelism(),
  platform: os.platform(),
  os: `${os.platform()} ${os.release()}`,
  arch: os.arch(),
  node: process.version,
  php: phpVersion(),
  network: networkLimits(),
  memory: memory(),
})

/** The commit the run measured (`+dirty` with changes not committed) */
export const commit = () => {
  try {
    const hash = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim()
    const dirty = execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    }).trim()
    return dirty ? `${hash}+dirty` : hash
  } catch {
    return 'unknown'
  }
}

/** Whether a baseline was taken on this machine: its CPU readings apply here */
export const sameMachine = (base: Machine, current: Machine) => machineDifferences(base, current).length === 0

/** Whether a baseline was taken on this machine with the same TCP limits: its capacities apply here too */
export const sameNetwork = (base: Machine, current: Machine) => networkDifferences(base, current).length === 0
