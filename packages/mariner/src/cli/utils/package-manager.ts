import fs from 'node:fs'
import path from 'node:path'

export type PackageManager = 'pnpm' | 'yarn' | 'npm' | 'bun'

/** Lock files (and pnpm's workspace file) that name the workspace's package manager, in the order they win */
const MARKERS: [file: string, manager: PackageManager][] = [
  ['pnpm-workspace.yaml', 'pnpm'],
  ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'],
  ['bun.lock', 'bun'],
  ['bun.lockb', 'bun'],
  ['package-lock.json', 'npm'],
]

/**
 * The package manager of the workspace in `cwd`: its lock file, else the one that runs sail
 * (`npm_config_user_agent`: `pnpm/12.0.0 npm/? node/v26.0.0`), else npm
 */
export const packageManager = (cwd = process.cwd(), env: Record<string, string | undefined> = process.env) => {
  for (const [file, manager] of MARKERS) {
    if (fs.existsSync(path.join(cwd, file))) return manager
  }
  const agent = /^(pnpm|yarn|bun|npm)\//.exec(env.npm_config_user_agent ?? '')?.[1] as PackageManager | undefined
  return agent ?? 'npm'
}

/** `pnpm add pinia`, `npm install pinia`: the command that adds a dependency */
export const addCommand = (manager: PackageManager, name: string, dev = false) =>
  `${manager} ${manager === 'npm' ? 'install' : 'add'}${dev ? ' -D' : ''} ${name}`
