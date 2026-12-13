import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'

vi.mock('../ui', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ui')>()),
  isInteractive: vi.fn(() => false),
}))

import { createTaskList } from '../progress/task-list'
import type { DoctorSettings } from './checks'
import { doctor, doctorJson, doctorReport, rememberedDevSelection, runDoctor } from './doctor'
import { createDoctorPrinter } from './printer'
import type { DoctorCheck, DoctorReport } from './types'

/** A stream that records what is written to it */
const recorder = () => {
  let text = ''
  const output = new PassThrough()
  output.write = ((chunk: string | Uint8Array) => {
    text += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString()
    return true
  }) as typeof output.write
  return { output, text: () => text }
}

const ok: DoctorCheck = { id: 'node', group: 'environment', status: 'ok', title: 'Node 26.14.0', details: [] }
const skipped: DoctorCheck = {
  id: 'typescript',
  group: 'environment',
  status: 'skip',
  title: 'No TypeScript',
  details: [],
}
const warned: DoctorCheck = {
  id: 'types',
  group: 'types',
  status: 'warn',
  title: '.mariner/mariner.d.ts is out of date',
  details: ['b: not in it'],
  fix: 'sail generate --all',
}
const failed: DoctorCheck = {
  id: 'vite',
  group: 'workspace',
  status: 'fail',
  title: 'Apps without a Vite',
  details: ['a: no vite installed'],
  fix: 'pnpm add -D vite',
}

beforeEach(() => {
  vi.stubEnv('FORCE_COLOR', undefined)
  vi.stubEnv('NO_COLOR', undefined)
})

describe('doctorReport', () => {
  it('counts the checks; ok unless one failed', () => {
    expect(doctorReport('/w', [ok, skipped, warned])).toEqual({
      version: 1,
      ok: true,
      cwd: '/w',
      totals: { ok: 1, warn: 1, fail: 0, skip: 1 },
      checks: [ok, skipped, warned],
    })
    expect(doctorReport('/w', [ok, failed]).ok).toBe(false)
    expect(JSON.parse(doctorJson(doctorReport('/w', [ok])))).toMatchObject({ version: 1, ok: true })
  })
})

describe('createDoctorPrinter', () => {
  it('plain: a group per block, a status word per check, details and fix under problems', () => {
    const out = recorder()
    const err = recorder()
    const printer = createDoctorPrinter({ live: false, stdout: out.output, stderr: err.output })
    printer.start('environment')
    printer.end('environment', [ok, skipped])
    printer.end('workspace', [failed])
    printer.end('types', [warned])
    printer.finish(doctorReport('/w', [ok, skipped, failed, warned]))

    expect(out.text()).toBe(
      [
        'Environment',
        '  ok    Node 26.14.0',
        '  skip  No TypeScript',
        'Workspace',
        '  fail  Apps without a Vite',
        '        a: no vite installed',
        '        fix: pnpm add -D vite',
        'Types',
        '  warn  .mariner/mariner.d.ts is out of date',
        '        b: not in it',
        '        fix: sail generate --all',
        '',
      ].join('\n'),
    )
    // The summary of a failed run goes to stderr
    expect(err.text()).toBe('1 problem · 1 warning\n')
  })

  it('plain: the settings in effect are listed, though nothing is wrong with them', () => {
    const out = recorder()
    const settings = { ...ok, id: 'settings', title: 'Settings: 1 from fleet.config.ts', details: ['dev.port: 3100'] }
    createDoctorPrinter({ live: false, stdout: out.output, stderr: recorder().output }).end('workspace', [
      settings,
      { ...ok, details: ['more about Node'] },
    ])
    expect(out.text()).toBe(
      'Workspace\n  ok    Settings: 1 from fleet.config.ts\n        dev.port: 3100\n  ok    Node 26.14.0\n',
    )
  })

  it('prints a skipped line once per group: two checks with nothing to check say it once, the report keeps both', () => {
    const none = (id: string): DoctorCheck => ({
      id,
      group: 'shared',
      status: 'skip',
      title: 'No app shares a dependency (each bundles its own)',
      details: [],
    })
    const checks = [none('shared-installed'), none('shared-ranges')]
    const out = recorder()
    createDoctorPrinter({ live: false, stdout: out.output, stderr: recorder().output }).end('shared', checks)
    expect(out.text()).toBe('Shared dependencies\n  skip  No app shares a dependency (each bundles its own)\n')

    const live = recorder()
    const list = createTaskList({ output: live.output, capture: false, interval: 80, now: () => 0 })
    const printer = createDoctorPrinter({ live: true, stdout: live.output, list })
    printer.start('shared')
    printer.end('shared', checks)
    printer.stop()
    expect(live.text().match(/No app shares a dependency/g)).toHaveLength(1)

    expect(doctorReport('/w', checks).checks.map((check) => check.id)).toEqual(['shared-installed', 'shared-ranges'])
  })

  it('plain: the summary of a run without problems goes to stdout', () => {
    const out = recorder()
    const printer = createDoctorPrinter({ live: false, stdout: out.output, stderr: recorder().output })
    printer.finish(doctorReport('/w', [ok, warned]))
    expect(out.text()).toBe('No problems · 1 warning\n')
  })

  it('live: a group per step, a symbol per check, and the summary closing the frame', () => {
    const out = recorder()
    const list = createTaskList({ output: out.output, capture: false, interval: 80, now: () => 0 })
    const printer = createDoctorPrinter({ live: true, stdout: out.output, list })
    printer.start('environment')
    printer.end('environment', [ok, skipped])
    printer.start('workspace')
    printer.end('workspace', [failed])
    printer.finish(doctorReport('/w', [ok, skipped, failed]))

    // eslint-disable-next-line no-control-regex
    const text = out.text().replace(/\x1b\[[\d;?]*[A-Za-z]/g, '')
    expect(text).toContain(['│', '◇  Environment', '│  ✔ Node 26.14.0', '│  – No TypeScript'].join('\n'))
    expect(text).toContain(
      ['◇  Workspace', '│  ✖ Apps without a Vite', '│      a: no vite installed', '│      fix: pnpm add -D vite'].join(
        '\n',
      ),
    )
    expect(text.trimEnd().endsWith('└  1 problem')).toBe(true)
  })
})

describe('runDoctor / doctor', () => {
  let cwd: string
  const write = (file: string, content: string) => {
    fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true })
    fs.writeFileSync(path.join(cwd, file), content)
  }
  /** An app with a plain config (mariner-fe is not installed here), in `apps/{folder}` */
  const app = (name: string, folder = name) => {
    write(`apps/${folder}/package.json`, JSON.stringify({ name, type: 'module' }))
    write(`apps/${folder}/mariner.config.js`, `export default { mariner: '${name}' }`)
    write(`apps/${folder}/navigator.js`, 'export const navigator = {}')
    write(`apps/${folder}/node_modules/vite/package.json`, JSON.stringify({ name: 'vite', version: '8.4.1' }))
  }
  const settings = (): DoctorSettings => ({
    node: '26.14.0',
    cli: { engines: { node: '>=22' }, peerDependencies: { vite: '^8.0.0' } },
    port: 3000,
    hostname: 'localhost',
    distRoot: path.join(cwd, 'dist'),
    rootBase: '',
    now: Date.now(),
    portFree: async () => true,
  })

  beforeEach(() => {
    cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-doctor-run-')))
  })
  afterEach(() => {
    fs.rmSync(cwd, { recursive: true, force: true })
    vi.restoreAllMocks()
    process.exitCode = undefined
  })

  it('loads every config on its own and runs the checks group by group', async () => {
    app('good')
    app('plain')
    write('apps/broken/mariner.config.js', "throw new Error('boom')\nexport default {}")
    write('apps/broken/package.json', JSON.stringify({ name: 'broken', type: 'module' }))
    const groups: string[] = []

    const report = await runDoctor(cwd, settings(), {
      start: (group) => groups.push(`start ${group}`),
      end: (group) => groups.push(`end ${group}`),
    })

    expect(groups).toEqual(
      ['environment', 'workspace', 'shared', 'dev', 'types', 'build'].flatMap((group) => [
        `start ${group}`,
        `end ${group}`,
      ]),
    )
    const byId = Object.fromEntries(report.checks.map((check) => [check.id, check]))
    expect(byId.apps.title).toBe('3 apps: broken, good, plain')
    expect(byId.configs).toMatchObject({
      status: 'fail',
      details: [expect.stringMatching(/^apps\/broken\/mariner.config.js: .*boom/)],
    })
    expect(byId.navigators).toMatchObject({ status: 'warn', details: [expect.stringMatching(/^broken: no navigator/)] })
    // A plain config (no defineMarinerConfig()) is no problem: sail build applies Mariner's build options itself
    expect(report).toMatchObject({ ok: false, totals: { fail: 1 } })
  }, 30_000)

  it('--json prints the report on stdout and the checklist on stderr; exit code 1 when a check fails', async () => {
    app('good')
    vi.spyOn(process, 'cwd').mockReturnValue(cwd)
    let stdout = ''
    let stderr = ''
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => ((stdout += String(chunk)), true))
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => ((stderr += String(chunk)), true))

    await doctor({ port: 3000, hostname: 'localhost', dist: 'dist', rootBase: '', json: true })

    const report = JSON.parse(stdout) as DoctorReport
    expect(report).toMatchObject({ version: 1, cwd })
    expect(report.checks.find((check) => check.id === 'names')?.status).toBe('ok')
    expect(stderr).toContain('Workspace\n')
    // A busy dev port is a warning: nothing fails here
    expect(report.checks.filter((check) => check.status === 'fail')).toEqual([])
    expect(process.exitCode).toBe(0)

    // Two apps named good: one URL for both
    app('good', 'good-copy')
    stdout = ''
    await doctor({ port: 3000, hostname: 'localhost', dist: 'dist', rootBase: '', json: true })
    expect((JSON.parse(stdout) as DoctorReport).ok).toBe(false)
    expect(process.exitCode).toBe(1)
  }, 30_000)
})

describe('rememberedDevSelection', () => {
  it('reads the selection sail dev remembered: its fleet, --all and apps, nothing else', () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-doctor-choices-'))
    try {
      expect(rememberedDevSelection(cwd)).toBeUndefined()
      const file = path.join(cwd, 'node_modules', '.mariner', 'sail-choices.json')
      fs.mkdirSync(path.dirname(file), { recursive: true })
      const write = (dev: Record<string, unknown>) => fs.writeFileSync(file, JSON.stringify({ commands: { dev } }))
      write({ fleet: 'vue', all: true, port: 3001 })
      expect(rememberedDevSelection(cwd)).toEqual({ fleet: 'vue', all: true })
      write({ navigator: ['a', 3, 'b'] })
      expect(rememberedDevSelection(cwd)).toEqual({ navigator: ['a', 'b'] })
      write({ port: 3001 })
      expect(rememberedDevSelection(cwd)).toBeUndefined()
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true })
    }
  })
})
