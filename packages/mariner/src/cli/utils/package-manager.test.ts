import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { addCommand, packageManager } from './package-manager'

let cwd: string

beforeEach(() => {
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-pm-'))
})
afterEach(() => {
  fs.rmSync(cwd, { recursive: true, force: true })
})

describe('packageManager', () => {
  it("names the workspace's package manager by its lock file", () => {
    const touch = (file: string) => fs.writeFileSync(path.join(cwd, file), '')
    touch('package-lock.json')
    expect(packageManager(cwd, {})).toBe('npm')
    touch('bun.lock')
    expect(packageManager(cwd, {})).toBe('bun')
    touch('yarn.lock')
    expect(packageManager(cwd, {})).toBe('yarn')
    touch('pnpm-workspace.yaml')
    expect(packageManager(cwd, {})).toBe('pnpm')
  })

  it('without one: the package manager running sail, else npm', () => {
    expect(packageManager(cwd, { npm_config_user_agent: 'pnpm/12.0.0 npm/? node/v26.14.0 darwin arm64' })).toBe('pnpm')
    expect(packageManager(cwd, { npm_config_user_agent: 'yarn/4.9.0 npm/? node/v26.14.0' })).toBe('yarn')
    expect(packageManager(cwd, { npm_config_user_agent: 'deno/2' })).toBe('npm')
    expect(packageManager(cwd, {})).toBe('npm')
  })
})

describe('addCommand', () => {
  it("is each package manager's add command", () => {
    expect(addCommand('pnpm', 'pinia')).toBe('pnpm add pinia')
    expect(addCommand('npm', 'typescript', true)).toBe('npm install -D typescript')
    expect(addCommand('yarn', 'vite@^8.0.0', true)).toBe('yarn add -D vite@^8.0.0')
  })
})
