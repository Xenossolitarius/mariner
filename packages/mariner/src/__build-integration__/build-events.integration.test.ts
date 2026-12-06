import './production-env'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createBuildServer } from '../server/build/build'
import type { BuildEvent, BuildReport } from '../server/build/events'
import { getMarinerSetup } from '../setup'

// sail build's events and report, from a real build: the isolated apps on the built workers (dist/ of
// the package, so `pnpm build` first), in a workspace of its own (its own dist/, never the repo's).
// One app fails, one app's cargo fails (a warning), one builds cleanly.

let workspace: string
let originalCwd: string

const write = (file: string, content: string) => {
  fs.mkdirSync(path.dirname(path.join(workspace, file)), { recursive: true })
  fs.writeFileSync(path.join(workspace, file), content)
}

const app = (folder: string, name: string, navigator: string) => {
  write(`${folder}/package.json`, JSON.stringify({ name, private: true, type: 'module' }))
  // What defineMarinerConfig() sets (mariner-fe is not installed here): the navigator keeps its exports
  write(
    `${folder}/mariner.config.js`,
    `export default { mariner: '${name}', build: { rolldownOptions: { preserveEntrySignatures: 'exports-only' } } }\n`,
  )
  write(`${folder}/navigator.js`, navigator)
}

const build = async (names: string[]) => {
  const env = { command: 'build' as const, mode: 'production' }
  const setup = await getMarinerSetup(env)
  const projects = setup.projects.filter((project) => names.includes(project.mariner!))
  const events: BuildEvent[] = []
  const report = await createBuildServer({
    setup,
    projects,
    env,
    rootBase: '',
    threads: 2,
    onEvent: (event) => events.push(event),
  })
  return { events, report }
}

beforeAll(() => {
  originalCwd = process.cwd()
  workspace = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'mariner-build-events-')))
  app('ok', 'ok', `export const greeting = ${JSON.stringify('hello '.repeat(200))}\n`)
  app('broken', 'broken', "import { missing } from './src/missing.js'\nexport const value = missing\n")
  app('cargo', 'cargo-warn', 'export const data = useCargo()\n')
  write('cargo/cargo.js', "export default () => {\n  throw new Error('API down')\n}\n")
  process.chdir(workspace)
})

afterAll(() => {
  process.chdir(originalCwd)
  fs.rmSync(workspace, { recursive: true, force: true })
})

describe('createBuildServer events, from a real build', () => {
  let events: BuildEvent[]
  let report: BuildReport

  beforeAll(async () => {
    ;({ events, report } = await build(['ok', 'broken', 'cargo-warn']))
  }, 120_000)

  it('starts with the apps and the threads, and gives every task a start and an end', () => {
    expect(events[0]).toMatchObject({ type: 'start', threads: 2 })
    // In build order, as the report lists them
    expect(events[0].type === 'start' && events[0].apps).toEqual(report.apps.map(({ name }) => ({ name })))
    expect(report.apps.map(({ name }) => name).sort()).toEqual(['broken', 'cargo-warn', 'ok'])
    for (const name of ['ok', 'broken', 'cargo-warn']) {
      const start = events.findIndex((event) => event.type === 'task-start' && event.task === name)
      const end = events.findIndex((event) => event.type === 'task-end' && event.task === name)
      expect(start, name).toBeGreaterThan(0)
      expect(end, name).toBeGreaterThan(start)
    }
  })

  it("reports Vite's lines as the app's own, never printed", () => {
    const lines = events.filter((event) => event.type === 'log' && event.task === 'broken')
    expect(lines.some((event) => event.type === 'log' && event.message.includes('building client environment'))).toBe(
      true,
    )
  })

  it('measures the built apps: the entry module, its gzip size, its files', () => {
    const ok = report.apps.find((one) => one.name === 'ok')!
    expect(ok).toMatchObject({ status: 'built', warnings: [] })
    expect(ok.entry!.file).toMatch(/^navigator-[\w-]+\.js$/)
    expect(ok.entry!.bytes).toBeGreaterThan(1000)
    expect(ok.entry!.gzip).toBeGreaterThan(0)
    expect(ok.entry!.gzip).toBeLessThan(ok.entry!.bytes)
    expect(ok.files).toBeGreaterThanOrEqual(1)
  })

  it('gives the app whose cargo failed a warning, and fails the one that does not build (with the error)', () => {
    const cargo = report.apps.find((one) => one.name === 'cargo-warn')!
    expect(cargo.status).toBe('built')
    expect(cargo.warnings).toEqual([
      {
        code: 'cargo',
        message: expect.stringMatching(/^cargo failed in \d+ ms, useCargo\(\) returns null: .*API down/),
      },
    ])
    const broken = report.apps.find((one) => one.name === 'broken')!
    expect(broken).toMatchObject({ status: 'failed', entry: null })
    expect(broken.error).toContain('missing.js')
  })

  it('skips the shared dependencies and the import map, and is not ok', () => {
    expect(report.shared.status).toBe('skipped')
    expect(report.importMap.status).toBe('skipped')
    expect(fs.existsSync(path.join(workspace, 'dist', 'importmap.json'))).toBe(false)
    expect(report).toMatchObject({ ok: false, totals: { apps: 3, built: 2, failed: 1, warnings: 1, errors: 1 } })
    // What --json prints
    expect(JSON.parse(JSON.stringify(report))).toEqual(report)
  })

  it('builds the shared dependencies and writes the import map when every app builds', async () => {
    const { report: clean, events: cleanEvents } = await build(['ok', 'cargo-warn'])

    expect(clean.ok).toBe(true)
    expect(clean.shared).toMatchObject({ status: 'built', packages: [] })
    expect(clean.importMap).toMatchObject({ status: 'written', path: 'dist/importmap.json', apps: 2 })
    expect(clean.importMap.entries).toBeGreaterThan(0)
    expect(fs.existsSync(path.join(workspace, 'dist', 'importmap.json'))).toBe(true)
    expect(cleanEvents.map((event) => event.type).slice(-3)).toEqual(['shared-start', 'shared-end', 'import-map'])
  }, 120_000)
})
