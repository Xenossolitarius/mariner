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
  // A plain config (mariner-fe is not installed here): the build applies Mariner's options itself
  write(`${folder}/mariner.config.js`, `export default { mariner: '${name}' }\n`)
  write(`${folder}/navigator.js`, navigator)
}

const build = async (names: string[], importMap?: boolean) => {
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
    importMap,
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
  app('empty', 'empty', "import './src/side-effect.js'\n")
  write('empty/src/side-effect.js', 'globalThis.loaded = true\n')
  app('lazy', 'lazy', "export const load = () => import('./src/later.js')\n")
  write('lazy/src/later.js', "export const later = 'later'\n")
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
    // navigator.js is the code (linked, the default)
    expect(ok.entry!.file).toBe('navigator.js')
    expect(ok.entry!.bytes).toBeGreaterThan(1000)
    expect(ok.entry!.gzip).toBeGreaterThan(0)
    expect(ok.entry!.gzip).toBeLessThan(ok.entry!.bytes)
    expect(ok.files).toBeGreaterThanOrEqual(1)
    // A plain config keeps the navigator's exports: navigator.js exports what navigator.js does
    expect(fs.readFileSync(path.join(workspace, 'dist', 'ok', 'navigator.js'), 'utf8')).toMatch(/export\s*\{/)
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

  it('skips the shared dependencies, links the apps that built, and is not ok', () => {
    expect(report.shared.status).toBe('skipped')
    expect(report.links).toBe('pinned')
    expect(report.link).toMatchObject({ status: 'linked', mode: 'pinned', pinned: 0, apps: 2, packages: 0 })
    expect(report.importMap).toBeNull()
    expect(fs.existsSync(path.join(workspace, 'dist', 'importmap.json'))).toBe(false)
    expect(report).toMatchObject({ ok: false, totals: { apps: 3, built: 2, failed: 1, warnings: 1, errors: 1 } })
    // The apps that built are released: they are live, linked to what the dir has
    expect(events.map((event) => event.type).slice(-3)).toEqual(['shared-end', 'link', 'releases'])
    expect(report.releases).toMatchObject({ status: 'recorded', promoted: true })
    expect(report.releases!.apps.map((one) => one.name).sort()).toEqual(['cargo-warn', 'ok'])
    // What --json prints
    expect(JSON.parse(JSON.stringify(report))).toEqual(report)
  })

  it('fails an app whose navigator exports nothing, naming it', async () => {
    const { report: empty } = await build(['empty'])

    expect(empty.ok).toBe(false)
    expect(empty.apps).toEqual([
      expect.objectContaining({
        name: 'empty',
        status: 'failed',
        error: expect.stringContaining(
          'empty: navigator.js exports nothing, so its navigator.js would be an empty module',
        ),
      }),
    ])
  }, 120_000)

  it("warns about a file another app's manifest lists that the dist dir lost, naming that app", async () => {
    const { report: lazy } = await build(['lazy'])
    expect(lazy.ok).toBe(true)
    const manifest = JSON.parse(fs.readFileSync(path.join(workspace, 'dist', 'lazy', 'mariner-manifest.json'), 'utf8'))
    const chunk = (manifest.files as string[]).find((file) => file.startsWith('later-'))!
    fs.rmSync(path.join(workspace, 'dist', 'lazy', chunk))

    const { report: other, events: otherEvents } = await build(['ok'])

    const warning = {
      source: 'lazy',
      code: 'missing-file',
      message: `its manifest lists lazy/${chunk}, which is not in the dist dir (build lazy again)`,
    }
    expect(other.warnings).toContainEqual(warning)
    expect(other.ok).toBe(true)
    const link = otherEvents.find((event) => event.type === 'link')
    expect(link?.type === 'link' && link.warnings).toContainEqual({
      app: 'lazy',
      warning: { code: warning.code, message: warning.message },
    })
    fs.rmSync(path.join(workspace, 'dist', 'lazy'), { recursive: true, force: true })
  }, 120_000)

  it('builds the shared dependencies and links when every app builds; --import-map writes the import map', async () => {
    const { report: clean, events: cleanEvents } = await build(['ok', 'cargo-warn'])

    expect(clean.ok).toBe(true)
    expect(clean.shared).toMatchObject({ status: 'built', packages: [] })
    expect(clean.link).toMatchObject({ status: 'linked', mode: 'pinned' })
    expect(cleanEvents.map((event) => event.type).slice(-4)).toEqual(['shared-start', 'shared-end', 'link', 'releases'])

    const { report: mapped, events: mappedEvents } = await build(['ok', 'cargo-warn'], true)

    expect(mapped.ok).toBe(true)
    expect(mapped.links).toBe('pointer')
    expect(mapped.apps.find((one) => one.name === 'ok')!.entry!.file).toMatch(/^navigator-[\w-]+\.js$/)
    expect(mapped.importMap).toMatchObject({ status: 'written', path: 'dist/importmap.json', apps: 2 })
    expect(mapped.importMap!.entries).toBeGreaterThan(0)
    expect(fs.existsSync(path.join(workspace, 'dist', 'importmap.json'))).toBe(true)
    expect(mappedEvents.map((event) => event.type).slice(-5)).toEqual([
      'shared-start',
      'shared-end',
      'link',
      'releases',
      'import-map',
    ])
  }, 120_000)
})
