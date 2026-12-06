import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../ui/terminal', () => ({ isInteractive: vi.fn(() => false) }))

import { CliError } from '../errors'
import { check } from './check'

let dist: string
let logs: string[]

const app = (name: string, exports: string[], imports?: Record<string, string[]>) => {
  fs.mkdirSync(path.join(dist, name), { recursive: true })
  fs.writeFileSync(
    path.join(dist, name, 'mariner-manifest.json'),
    JSON.stringify({
      version: 1,
      name,
      entry: 'navigator.js',
      exports,
      files: [],
      integrity: {},
      navigators: [],
      shared: {},
      cargo: null,
      ...(imports && { imports }),
    }),
  )
}

beforeEach(() => {
  dist = fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-sail-check-'))
  logs = []
  const record = (...args: unknown[]) => {
    logs.push(args.join(' '))
  }
  vi.spyOn(console, 'log').mockImplementation(record)
  vi.spyOn(console, 'warn').mockImplementation(record)
  vi.spyOn(console, 'error').mockImplementation(record)
  process.exitCode = 0
})

afterEach(() => {
  fs.rmSync(dist, { recursive: true, force: true })
  vi.restoreAllMocks()
  process.exitCode = 0
})

describe('sail check', () => {
  it('passes when every import is exported (exit code 0)', async () => {
    app('shared', ['pinia', 'useCounter'], {})
    app('app1', ['navigator'], { shared: ['pinia'] })

    const report = await check({ dist, rootBase: '' })

    expect(report.ok).toBe(true)
    expect(process.exitCode).toBe(0)
    expect(logs.join('\n')).toContain('Every import is exported: 1 pair of 2 apps checked')
  })

  it('names each import that is not exported, and exits with 1', async () => {
    app('shared', ['pinia'], {})
    app('app1', ['navigator'], { shared: ['pinia', 'useCounter'] })

    const report = await check({ dist, rootBase: '' })

    expect(report.ok).toBe(false)
    expect(process.exitCode).toBe(1)
    expect(logs.join('\n')).toContain('app1 imports useCounter from navigator:shared, which shared does not export')
  })

  it('--json: the report on stdout, the lines on stderr', async () => {
    app('app1', ['navigator'], { missing: ['x'] })
    const stdout: string[] = []
    const stderr: string[] = []
    vi.spyOn(process.stdout, 'write').mockImplementation((text) => stdout.push(String(text)) > 0)
    vi.spyOn(process.stderr, 'write').mockImplementation((text) => stderr.push(String(text)) > 0)

    await check({ dist, rootBase: '', json: true })

    expect(JSON.parse(stdout.join(''))).toMatchObject({
      ok: true,
      unknown: [{ consumer: 'app1', provider: 'missing' }],
    })
    expect(stderr.join('')).toContain('app1 imports navigator:missing, which is not here')
  })

  it('--against: a deployed dist dir, both ways', async () => {
    const deployed = fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-sail-check-deployed-'))
    try {
      fs.mkdirSync(path.join(deployed, 'app2'))
      fs.writeFileSync(
        path.join(deployed, 'app2', 'mariner-manifest.json'),
        JSON.stringify({ version: 1, name: 'app2', exports: ['navigator'], imports: { shared: ['useCounter'] } }),
      )
      app('shared', ['pinia'], {})

      const report = await check({ dist, rootBase: '', against: deployed })

      expect(report.problems).toEqual([expect.objectContaining({ consumer: 'app2', consumerOrigin: 'deployed' })])
      expect(logs.join('\n')).toContain('app2 (deployed) imports useCounter from navigator:shared')
    } finally {
      fs.rmSync(deployed, { recursive: true, force: true })
    }
  })

  it('fails without a build, and on an --against that is neither a dir nor a URL', async () => {
    await expect(check({ dist: path.join(dist, 'none'), rootBase: '' })).rejects.toThrow(CliError)
    await expect(check({ dist, rootBase: '' })).rejects.toThrow('nothing to check')
    app('app1', ['navigator'], {})
    await expect(check({ dist, rootBase: '', against: path.join(dist, 'nowhere') })).rejects.toThrow(
      'is neither a dist dir nor an http(s) URL',
    )
  })
})
