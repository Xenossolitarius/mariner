import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

// Bun and Deno for the integration tests (devDependencies). Each package's own bin is put in place by its postinstall,
// which this workspace does not run (`pnpm-workspace.yaml`): the binary is in the platform's package next to it

const require = createRequire(import.meta.url)

/** A file of the package a runtime's package keeps its binary in for this platform */
const binaryOf = (name: string, platformPackage: string, file: string) => {
  const home = fs.realpathSync(path.dirname(require.resolve(`${name}/package.json`)))
  const manifest = createRequire(path.join(home, 'package.json')).resolve(`${platformPackage}/package.json`)
  return path.join(path.dirname(manifest), file + (process.platform === 'win32' ? '.exe' : ''))
}

const bun = () => {
  const arch = process.arch === 'arm64' ? 'aarch64' : process.arch
  const platform = process.platform === 'win32' ? 'windows' : process.platform
  return binaryOf('bun', `@oven/bun-${platform}-${arch}`, 'bin/bun')
}
const deno = () => {
  const libc = process.platform === 'linux' ? '-glibc' : ''
  return binaryOf('deno', `@deno/${process.platform}-${process.arch}${libc}`, 'deno')
}

/** A JavaScript runtime besides Node: its name as Mariner writes it, and the command a script's path follows */
export type Runtime = { name: 'Bun' | 'Deno'; command: () => [string, ...string[]] }

export const BUN: Runtime = { name: 'Bun', command: () => [bun()] }
/** `-A`: every permission, as a server in a container runs */
export const DENO: Runtime = { name: 'Deno', command: () => [deno(), 'run', '-A'] }
