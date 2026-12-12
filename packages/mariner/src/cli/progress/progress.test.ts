import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { PassThrough } from 'node:stream'
import type {
  AppBuildReport,
  BuildEvent,
  BuildReport,
  PrerenderedFileReport,
  PrerenderReport,
} from '../../server/build/events'
import type { GenerateEvent, GenerateReport } from '../../server/generate-types/events'
import { appColumns, createBuildPrinter, serverColumn, sizeColumns } from './build'
import { createGeneratePrinter } from './generate'
import { createTaskList } from './task-list'

/** A stream that records what is written to it, synchronously */
const recorder = (extra: { columns?: number; rows?: number } = {}) => {
  let raw = ''
  const output = Object.assign(new PassThrough(), extra)
  output.write = ((chunk: string | Uint8Array) => {
    raw += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString()
    return true
  }) as typeof output.write
  return { output, raw: () => raw }
}

const ESC = '\x1b'
/** An escape sequence (its count and command), a line break, or text */
const SCREEN_TOKENS = new RegExp(`${ESC}\\[\\??(\\d*)([A-Za-z])|\\n|[^${ESC}\\n]+`, 'g')

/**
 * A terminal: what is on screen once the live list's redraws are applied (`ESC[nF`: n lines up, to
 * their start; `ESC[J`: clear to the end), without cursor visibility and colors
 */
const terminal = (columns = 100, rows = 40) => {
  const { output, raw } = recorder({ columns, rows })
  const screen = () => {
    const lines = ['']
    let row = 0
    for (const [token, count, command] of raw().matchAll(SCREEN_TOKENS)) {
      if (token === '\n') lines[++row] ??= ''
      else if (command === 'F') row = Math.max(0, row - Number(count || 1))
      else if (command === 'J') {
        lines.length = row + 1
        lines[row] = ''
      } else if (!command) lines[row] += token
    }
    return lines.join('\n').trimEnd()
  }
  return { output, raw, screen }
}

// Colors follow the stream (none here), as they do without these set
beforeEach(() => {
  vi.stubEnv('FORCE_COLOR', undefined)
  vi.stubEnv('NO_COLOR', undefined)
})
afterEach(() => {
  vi.unstubAllEnvs()
})

describe('createTaskList', () => {
  const list = (columns = 100, rows = 40) => {
    const term = terminal(columns, rows)
    let time = 0
    const tasks = createTaskList({ output: term.output, capture: false, interval: 60_000, now: () => time })
    return { ...term, tasks, at: (ms: number) => (time = ms) }
  }

  it('prints lines for good above a live part: each running task, its time and its last lines, then the footer', () => {
    const { tasks, screen, at } = list()
    tasks.print('│\n◇  Building 3 apps on 2 threads')
    tasks.start('app1', 'app1')
    tasks.log('app1', 'vite v8 building client environment for production...')
    for (const line of ['transforming', 'rendering chunks', '\x1b[2mcomputing gzip size\x1b[22m', ''])
      tasks.log('app1', line)
    at(1200)
    tasks.footer('waiting: app3')
    expect(screen()).toBe(
      [
        '│',
        '◇  Building 3 apps on 2 threads',
        '│  ◒ app1  1.2 s',
        '│    transforming',
        '│    rendering chunks',
        '│    computing gzip size',
        '│  waiting: app3',
      ].join('\n'),
    )
    tasks.stop()
  })

  it('leaves the outcome of a task that ends where its live rows were, above the ones still running', () => {
    const { tasks, screen } = list()
    tasks.start('app1', 'app1')
    tasks.start('app2', 'app2')
    tasks.log('app2', 'building')
    tasks.end('app1', '│  ✔ app1')
    expect(screen()).toBe(['│  ✔ app1', '│  ◒ app2  0 ms', '│    building'].join('\n'))
    tasks.end('app2', '│  ✔ app2')
    tasks.stop()
    expect(screen()).toBe(['│  ✔ app1', '│  ✔ app2'].join('\n'))
  })

  it('cuts every live line to the width, so a redraw knows how many lines it moves up', () => {
    const { tasks, screen, raw } = list(20)
    tasks.start('app1', 'a-very-long-title-for-a-task')
    // 19 columns: one is left free, so a full line never wraps
    expect(screen()).toBe('│  ◒ a-very-long-tit')
    tasks.end('app1')
    // The one live line drawn is erased: one line up, then cleared
    expect(raw()).toContain('\x1b[1F\x1b[J')
    tasks.stop()
  })

  it('shows as many tasks as the terminal has rows for, and how many more run', () => {
    const { tasks, screen } = list(100, 6)
    for (const app of ['app1', 'app2', 'app3', 'app4', 'app5', 'app6']) tasks.start(app, app)
    expect(screen().split('\n')).toEqual(['│  ◒ app1  0 ms', '│  ◒ app2  0 ms', '│  ◒ app3  0 ms', '│  … 3 more'])
    tasks.stop()
  })

  it('hides the cursor while it draws, and shows it again once stopped; later lines print directly', () => {
    const { tasks, raw, screen } = list()
    expect(raw().startsWith('\x1b[?25l')).toBe(true)
    tasks.start('app1', 'app1')
    tasks.stop()
    tasks.stop()
    expect(raw().endsWith('\x1b[?25h')).toBe(true)
    expect(raw().split('\x1b[?25h')).toHaveLength(2)
    tasks.print('Mariner exiting...')
    expect(screen()).toBe('Mariner exiting...')
  })

  it('takes over stdout and stderr when they are terminals: what others print goes above the live part', () => {
    const term = terminal()
    const { isTTY } = process.stdout
    const write = process.stdout.write
    process.stdout.isTTY = true
    try {
      const tasks = createTaskList({ output: term.output, interval: 60_000, now: () => 0 })
      tasks.start('app1', 'app1')
      process.stdout.write('a plugin prints\n')
      expect(term.screen()).toBe(['a plugin prints', '│  ◒ app1  0 ms'].join('\n'))
      tasks.stop()
      expect(process.stdout.write).toBe(write)
    } finally {
      process.stdout.isTTY = isTTY
      process.stdout.write = write
    }
  })
})

const app = (name: string, overrides: Partial<AppBuildReport> = {}): AppBuildReport => ({
  name,
  status: 'built',
  ms: 181,
  entry: { file: 'navigator-abc.js', bytes: 6540, gzip: 3060 },
  files: 2,
  bytes: 7000,
  warnings: [],
  ...overrides,
})

const report = (apps: AppBuildReport[], overrides: Partial<BuildReport> = {}): BuildReport => {
  const failed = apps.filter((one) => one.status === 'failed').length
  const warnings = apps.reduce((sum, one) => sum + one.warnings.length, 0)
  return {
    version: 1,
    ok: failed === 0,
    mode: 'production',
    cargo: 'build',
    rootBase: '',
    outDir: 'dist',
    threads: 2,
    ms: 1200,
    apps,
    shared: { status: 'built', ms: 120, packages: [] },
    links: 'pinned',
    link: { status: 'linked', mode: 'pinned', pinned: 21, relinked: 2, apps: 3, packages: 1, ms: 4 },
    importMap: null,
    releases: null,
    types: null,
    prerender: null,
    warnings: [],
    totals: { apps: apps.length, built: apps.length - failed, failed, warnings, errors: failed },
    ...overrides,
  }
}

const rendered = (name: string, overrides: Partial<PrerenderedFileReport> = {}): PrerenderedFileReport => ({
  name,
  file: `tides/prerendered/${name}.html`,
  bytes: 900,
  ms: 4,
  ...overrides,
})
const prerenderEnd = (
  files: PrerenderedFileReport[],
  overrides: Partial<PrerenderReport> = {},
  live = true,
): Extract<BuildEvent, { type: 'prerender-end' }> => ({
  type: 'prerender-end',
  prerender: { status: 'written', apps: [{ name: 'tides', release: 'v1', live, files }], ms: 97, ...overrides },
  warnings: [],
})

const LINKED_ENTRY = { file: 'navigator.js', bytes: 6612, gzip: 3091 }
const cargoWarning = { code: 'cargo' as const, message: 'cargo failed in 12 ms, useCargo() returns null: API down' }
const vue = { name: 'vue', line: '3', version: '3.5.47', apps: ['app1'] }

/** A build where app1 warns, broken fails and app3 builds; `ok` builds every app and the shared deps */
const failingBuild = (): BuildEvent[] => {
  const broken = app('broken', {
    status: 'failed',
    ms: 87,
    entry: null,
    files: 0,
    bytes: 0,
    error: 'Could not resolve "./missing"\n  at navigator.js:1:25',
  })
  return [
    { type: 'start', threads: 2, apps: [{ name: 'app1' }, { name: 'broken' }, { name: 'app3' }] },
    { type: 'task-start', task: 'app1', apps: ['app1'] },
    { type: 'task-start', task: 'broken', apps: ['broken'] },
    {
      type: 'log',
      task: 'broken',
      level: 'info',
      message: 'vite v8.4.1 building client environment for production...',
    },
    { type: 'log', task: 'broken', level: 'error', message: '\x1b[31m✗\x1b[39m Build failed in 8ms' },
    { type: 'task-end', task: 'broken', apps: [broken], warnings: [], error: broken.error },
    { type: 'task-end', task: 'app1', apps: [app('app1', { warnings: [cargoWarning] })], warnings: [] },
    { type: 'task-start', task: 'app3', apps: ['app3'] },
    { type: 'task-end', task: 'app3', apps: [app('app3', { ms: 1460 })], warnings: [] },
    { type: 'shared-end', shared: { status: 'skipped', ms: 0, packages: [] }, warnings: [] },
    {
      type: 'link',
      link: { status: 'linked', mode: 'pinned', pinned: 4, relinked: 0, apps: 3, packages: 1, ms: 3 },
      warnings: [],
      // As linked: app3's entry names hashed modules now, a little longer. The server adds the link's
      // findings to the reports too (printed under the link line, not again under the row)
      apps: [
        app('app1', { warnings: [cargoWarning, { code: 'missing-file', message: 'lists app1/x.js' }] }),
        app('app3', { ms: 1460, entry: LINKED_ENTRY }),
      ],
    },
  ]
}

const failingReport = () =>
  report(
    [
      app('app1', { warnings: [cargoWarning] }),
      app('broken', { status: 'failed', ms: 87, entry: null, error: 'Could not resolve' }),
      app('app3', { ms: 1460 }),
    ],
    { shared: { status: 'skipped', ms: 0, packages: [] } },
  )

const linked = { status: 'linked', mode: 'pinned', pinned: 21, relinked: 2, apps: 2, packages: 1, ms: 4 } as const

/**
 * Every app of a shared fleet builds; the shared deps and the link step too, with a range warning. With
 * `--import-map`, the import map reports the warning
 */
const fleetBuild = (importMap = false): BuildEvent[] => {
  const apps = [
    app('app1', { fleet: 'shared-vue', ms: 900 }),
    app('tailwind-vue', {
      fleet: 'shared-vue',
      ms: 900,
      entry: { file: 'navigator-x.js', bytes: 42_149, gzip: 12_400 },
    }),
  ]
  const range = { code: 'shared-range' as const, message: 'app1 accepts vue "^2", but the shared vue@3 is 3.5.47' }
  return [
    { type: 'start', threads: 0, apps: apps.map(({ name, fleet }) => ({ name, fleet })) },
    { type: 'task-start', task: 'shared-vue', apps: ['app1', 'tailwind-vue'], fleet: 'shared-vue' },
    {
      type: 'log',
      task: 'shared-vue',
      level: 'info',
      message: 'vite v8.4.1 building client environment for production...',
    },
    {
      type: 'task-end',
      task: 'shared-vue',
      apps,
      warnings: [{ source: 'shared-vue', code: 'vite', message: '(!) a fleet-wide warning' }],
    },
    { type: 'shared-start' },
    { type: 'log', task: '_shared', level: 'info', message: 'building vue' },
    { type: 'shared-end', shared: { status: 'built', ms: 120, packages: [vue] }, warnings: [] },
    ...((importMap
      ? [
          {
            type: 'link',
            link: { ...linked, mode: 'pointer', pinned: 0, relinked: 0 },
            warnings: [],
            apps,
          },
          {
            type: 'import-map',
            importMap: { status: 'written', path: 'dist/importmap.json', entries: 21, apps: 2 },
            warnings: [{ app: 'app1', warning: range }],
          },
        ]
      : [{ type: 'link', link: linked, warnings: [{ app: 'app1', warning: range }], apps }]) satisfies BuildEvent[]),
  ]
}

describe('sizeColumns and appColumns', () => {
  it('align the entry size, its gzip size and the time; a failed app says how long it took', () => {
    expect(sizeColumns(app('app1'))).toBe(' 6.54 kB  gz  3.06 kB')
    expect(sizeColumns(app('app1', { entry: null }))).toBe(' '.repeat(21))
    expect(appColumns(app('app1', { fleet: 'shared-vue' }))).toBe(' 6.54 kB  gz  3.06 kB   181 ms  shared-vue')
    expect(appColumns(app('app1', { status: 'failed', ms: 87 }))).toBe('failed in 87 ms')
  })

  it("end with an ssr app's server module: its file and size (after the fleet)", () => {
    const server = { file: 'server-DJx4QeMp.mjs', bytes: 41_200 }
    expect(serverColumn(app('tides', { server }))).toBe('ssr server-DJx4QeMp.mjs 41.2 kB')
    expect(serverColumn(app('app1'))).toBe('')
    expect(appColumns(app('tides', { server }))).toBe(' 6.54 kB  gz  3.06 kB   181 ms  ssr server-DJx4QeMp.mjs 41.2 kB')
    expect(appColumns(app('tides', { server, fleet: 'ssr' }), { time: false })).toBe(
      ' 6.54 kB  gz  3.06 kB           ssr  ssr server-DJx4QeMp.mjs 41.2 kB',
    )
  })
})

describe('createBuildPrinter, live', () => {
  // A task's new lines show on the spinner's next frame
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })
  const live = () => {
    const term = terminal()
    const list = createTaskList({ output: term.output, capture: false, interval: 80, now: () => 0 })
    return { ...term, printer: createBuildPrinter({ live: true, stdout: term.output, list }) }
  }

  it('draws the running builds, the apps no thread took yet, and a row per app as it ends', () => {
    const { printer, screen } = live()
    const events = failingBuild()
    for (const event of events.slice(0, 4)) printer.event(event)
    vi.advanceTimersByTime(80)
    expect(screen()).toBe(
      [
        '│',
        '◇  Building 3 apps on 2 threads',
        '│  ◐ app1    0 ms',
        '│  ◐ broken  0 ms',
        '│    vite v8.4.1 building client environment for production...',
        '│  waiting: app3',
      ].join('\n'),
    )
    printer.stop()
  })

  it('ends with ✔/▲/✖ rows (a failed app keeps its output and error), what was skipped, and the summary', () => {
    const { printer, screen } = live()
    for (const event of failingBuild()) printer.event(event)
    printer.finish(failingReport())
    expect(screen()).toBe(
      [
        '│',
        '◇  Building 3 apps on 2 threads',
        '│  ✖ broken  failed in 87 ms',
        '│      vite v8.4.1 building client environment for production...',
        '│      ✗ Build failed in 8ms',
        '│      Could not resolve "./missing"',
        '│        at navigator.js:1:25',
        '│  ▲ app1     6.54 kB  gz  3.06 kB   181 ms',
        '│      cargo failed in 12 ms, useCargo() returns null: API down',
        '│  ✔ app3     6.61 kB  gz  3.09 kB    1.5 s',
        '▲  Skipped _shared: an app failed (dist/ keeps the last one, and the apps that built are linked to it)',
        '◇  linked: 4 imports pinned',
        '│',
        '└  Build failed: 1 of 3 apps · 1.2 s · 1 warning',
      ].join('\n'),
    )
  })

  it("shows a shared fleet's apps as one task, then the shared dependencies, the link step and their warnings", () => {
    const { printer, screen } = live()
    const events = fleetBuild()
    for (const event of events.slice(0, 3)) printer.event(event)
    vi.advanceTimersByTime(80)
    expect(screen().split('\n').slice(2)).toEqual([
      '│  ◐ shared-vue  app1 · tailwind-vue  0 ms',
      '│    vite v8.4.1 building client environment for production...',
    ])
    // The fleet built: its rows wait for the link step (their sizes as linked), the footer names its apps
    for (const event of events.slice(3, 6)) printer.event(event)
    expect(screen().split('\n').slice(2)).toEqual([
      '│  ◐ _shared  building the shared dependencies  0 ms',
      '│  built: app1, tailwind-vue',
    ])
    vi.advanceTimersByTime(80)
    expect(screen().split('\n').slice(-3)).toEqual([
      '│  ◓ _shared  building the shared dependencies  0 ms',
      '│    building vue',
      '│  built: app1, tailwind-vue',
    ])
    for (const event of events.slice(6)) printer.event(event)
    printer.finish(
      report([app('app1'), app('tailwind-vue')], { totals: { apps: 2, built: 2, failed: 0, warnings: 2, errors: 0 } }),
    )
    expect(screen()).toBe(
      [
        '│',
        '◇  Building 2 apps',
        '│  ✔ app1           6.54 kB  gz  3.06 kB           shared-vue',
        '│  ✔ tailwind-vue   42.1 kB  gz  12.4 kB           shared-vue',
        '│    shared-vue: one Vite build for 2 apps · 900 ms',
        '│  ▲ shared-vue: (!) a fleet-wide warning',
        '◇  _shared: vue@3   linked: 21 imports pinned · 2 modules rewritten',
        '│  ▲ app1: app1 accepts vue "^2", but the shared vue@3 is 3.5.47',
        '│',
        '└  Done in 1.2 s · 2 warnings',
      ].join('\n'),
    )
  })

  it('with --import-map, shows the import map instead of the link step, and a link that unpinned modules', () => {
    const { printer, screen } = live()
    for (const event of fleetBuild(true)) printer.event(event)
    printer.finish(report([app('app1'), app('tailwind-vue')]))
    expect(screen().split('\n').slice(6, 8)).toEqual([
      '◇  _shared: vue@3   import map: 21 entries',
      '│  ▲ app1: app1 accepts vue "^2", but the shared vue@3 is 3.5.47',
    ])

    const again = live()
    const events = fleetBuild(true)
    const link = events.find((event) => event.type === 'link')!
    if (link.type === 'link') link.link.relinked = 3
    for (const event of events) again.printer.event(event)
    again.printer.stop()
    expect(again.screen().split('\n').slice(6, 9)).toEqual([
      '◇  _shared: vue@3   import map: 21 entries',
      '│  unpinned: 3 modules a pinned build left import the pointers again',
      '│  ▲ app1: app1 accepts vue "^2", but the shared vue@3 is 3.5.47',
    ])
  })

  it('prints the rows of a build that never linked with the summary, sizes from the report', () => {
    const { printer, screen } = live()
    printer.event({ type: 'start', threads: 1, apps: [{ name: 'app1' }] })
    printer.event({ type: 'task-start', task: 'app1', apps: ['app1'] })
    printer.event({ type: 'task-end', task: 'app1', apps: [app('app1')], warnings: [] })
    expect(screen().split('\n').at(-1)).toBe('│  built: app1')
    printer.finish(report([app('app1', { entry: LINKED_ENTRY })]))
    expect(screen().split('\n').slice(2, 3)).toEqual(['│  ✔ app1   6.61 kB  gz  3.09 kB   181 ms'])
  })

  it("an ssr app's row names its server module and its size, as linked", () => {
    const { printer, screen } = live()
    const server = { file: 'server-DJx4QeMp.mjs', bytes: 41_200 }
    printer.event({ type: 'start', threads: 1, apps: [{ name: 'tides' }] })
    printer.event({ type: 'task-start', task: 'tides', apps: ['tides'] })
    printer.event({ type: 'task-end', task: 'tides', apps: [app('tides')], warnings: [] })
    printer.finish(report([app('tides', { entry: LINKED_ENTRY, server })]))
    expect(screen().split('\n').slice(2, 3)).toEqual([
      '│  ✔ tides   6.61 kB  gz  3.09 kB   181 ms  ssr server-DJx4QeMp.mjs 41.2 kB',
    ])
  })

  it('names the apps whose cargo sail serve runs per request before the summary', () => {
    const { printer, screen } = live()
    printer.event({ type: 'start', threads: 1, apps: [{ name: 'app1' }] })
    printer.finish(
      report([app('app1', { cargo: 'inline' }), app('app2', { cargo: 'runtime' }), app('app3', { cargo: 'build' })]),
    )
    expect(screen().split('\n').slice(-4)).toEqual([
      '│',
      '◇  cargo per request on sail serve: app1 (inline), app2 (runtime) (a static host gives inline cargo null, and has no cargo-data.js)',
      '│',
      '└  Done in 1.2 s',
    ])
  })

  it('names the apps whose cargo comes from the page after the per-request ones', () => {
    const { printer, screen } = live()
    printer.event({ type: 'start', threads: 1, apps: [{ name: 'app1' }] })
    printer.finish(report([app('app1', { cargo: 'runtime' }), app('shop', { cargo: 'page' }), app('app3')]))
    expect(screen().split('\n').slice(-6)).toEqual([
      '│',
      '◇  cargo per request on sail serve: app1 (runtime) (a static host gives inline cargo null, and has no cargo-data.js)',
      '│',
      "◇  cargo from the page: shop (a render call's cargo, or the script the backend embeds; else null)",
      '│',
      '└  Done in 1.2 s',
    ])
  })

  it('shows a failed link step', () => {
    const { printer, screen } = live()
    printer.event({ type: 'start', threads: 1, apps: [{ name: 'app1' }] })
    printer.event({ type: 'shared-end', shared: { status: 'built', ms: 1, packages: [vue] }, warnings: [] })
    printer.event({
      type: 'link',
      link: { ...linked, status: 'failed', error: 'Cannot parse a/x.js' },
      warnings: [],
      apps: [],
    })
    printer.stop()
    expect(screen().split('\n').at(-1)).toBe('✖  link failed: Cannot parse a/x.js')
  })

  it('--types: a running line while the declarations are written, then theirs above the link line', () => {
    const { printer, screen } = live()
    printer.event({ type: 'start', threads: 1, apps: [{ name: 'app1' }] })
    printer.event({ type: 'task-start', task: 'app1', apps: ['app1'] })
    printer.event({ type: 'task-end', task: 'app1', apps: [app('app1')], warnings: [] })
    printer.event({ type: 'types-start' })
    vi.advanceTimersByTime(80)
    expect(screen().split('\n').slice(2)).toEqual([
      '│  ◐ types    writing the declarations (sail check --types)  0 ms',
      '│  built: app1',
    ])
    printer.event({
      type: 'types-end',
      types: { status: 'written', apps: [{ name: 'app1', file: 'n.d.ts', against: [] }], providers: [], ms: 120 },
    })
    printer.event({ type: 'link', link: linked, warnings: [], apps: [app('app1')] })
    printer.stop()
    expect(screen().split('\n').slice(2, 5)).toEqual([
      '│  ✔ app1   6.54 kB  gz  3.06 kB   181 ms',
      '◇  declarations: app1 · 120 ms',
      '◇  linked: 21 imports pinned · 2 modules rewritten',
    ])
  })

  it('--prerender: a running line while the apps render, then what was written; a failure under it, and its output', () => {
    const { printer, screen } = live()
    printer.event({ type: 'start', threads: 1, apps: [{ name: 'tides' }] })
    printer.event({ type: 'link', link: linked, warnings: [], apps: [app('tides')] })
    printer.event({ type: 'prerender-start' })
    vi.advanceTimersByTime(80)
    expect(screen()).toContain('prerender  rendering the apps')
    printer.event(prerenderEnd([rendered('default')]))
    expect(screen().split('\n')).toContain('◇  prerendered: tides · 97 ms')

    printer.event({ type: 'prerender-start' })
    printer.event({ type: 'log', task: '_prerender', level: 'info', message: 'loading the tides' })
    printer.event(
      prerenderEnd([rendered('default'), rendered('compass', { bytes: 0, error: 'its cargo failed: API down' })], {
        status: 'failed',
      }),
    )
    printer.stop()
    expect(screen().split('\n').slice(-3)).toEqual([
      '✖  prerendered: tides · 97 ms',
      '│      loading the tides',
      '│      tides/prerendered/compass.html not written: its cargo failed: API down',
    ])
  })

  it('prints a line a worker printed before any task above the list', () => {
    const { printer, screen } = live()
    printer.event({ type: 'start', threads: 1, apps: [{ name: 'app1' }] })
    printer.event({ type: 'log', task: '', level: 'info', message: 'a worker starts' })
    printer.stop()
    expect(screen().split('\n').at(-1)).toBe('│  a worker starts')
  })
})

describe('createBuildPrinter, plain', () => {
  const plain = () => {
    const out = recorder()
    const err = recorder()
    return {
      out: out.raw,
      err: err.raw,
      printer: createBuildPrinter({ live: false, stdout: out.output, stderr: err.output }),
    }
  }

  it('names the apps whose cargo sail serve runs per request before the summary', () => {
    const { out, printer } = plain()
    printer.finish(report([app('app1', { cargo: 'runtime' }), app('app2')]))
    expect(out()).toContain(
      'cargo per request on sail serve: app1 (runtime) (a static host gives inline cargo null, and has no cargo-data.js)\nDone in',
    )
  })

  it('names the apps whose cargo comes from the page before the summary', () => {
    const { out, printer } = plain()
    printer.finish(report([app('shop', { cargo: 'page' }), app('app2')]))
    expect(out()).toContain(
      "cargo from the page: shop (a render call's cargo, or the script the backend embeds; else null)\nDone in",
    )
    expect(out()).not.toContain('cargo per request')
  })

  it('prints a stable line per app on stdout; warnings, a failure and its output on stderr', () => {
    const { out, err, printer } = plain()
    for (const event of failingBuild()) printer.event(event)
    printer.finish(failingReport())
    expect(out()).toBe(
      [
        'Building 3 apps on 2 threads',
        'failed  broken  failed in 87 ms',
        'built   app1     6.54 kB  gz  3.06 kB   181 ms',
        'built   app3     6.61 kB  gz  3.09 kB    1.5 s',
        'linked: 4 imports pinned · 3 ms',
        '',
      ].join('\n'),
    )
    expect(err()).toBe(
      [
        '  vite v8.4.1 building client environment for production...',
        '  ✗ Build failed in 8ms',
        'error: broken: Could not resolve "./missing"',
        '    at navigator.js:1:25',
        'warning: app1: cargo failed in 12 ms, useCargo() returns null: API down',
        'warning: Skipped _shared: an app failed (dist/ keeps the last one, and the apps that built are linked to it)',
        'Build failed: 1 of 3 apps · 1.2 s · 1 warning',
        '',
      ].join('\n'),
    )
    expect(out() + err()).not.toContain('\x1b[')
  })

  it('--types: the declarations after the apps, before the link step; a failure on stderr', () => {
    const typed: BuildEvent[] = [
      { type: 'start', threads: 1, apps: [{ name: 'app1' }] },
      { type: 'task-start', task: 'app1', apps: ['app1'] },
      { type: 'task-end', task: 'app1', apps: [app('app1')], warnings: [] },
      { type: 'shared-end', shared: { status: 'built', ms: 9, packages: [] }, warnings: [] },
      { type: 'types-start' },
      {
        type: 'types-end',
        types: {
          status: 'written',
          apps: [{ name: 'app1', file: 'navigator-x.d.ts', against: ['shared'] }],
          providers: ['shared'],
          ms: 480,
        },
      },
      { type: 'link', link: linked, warnings: [], apps: [app('app1')] },
    ]
    const { out, printer } = plain()
    for (const event of typed) printer.event(event)
    expect(out().split('\n').slice(1, 5)).toEqual([
      'built   app1   6.54 kB  gz  3.06 kB   181 ms',
      '_shared: none · 9 ms',
      'declarations: app1 · built against shared · 480 ms',
      'linked: 21 imports pinned · 2 modules rewritten · 4 ms',
    ])

    const failed = plain()
    for (const event of typed.slice(0, 5)) failed.printer.event(event)
    failed.printer.event({
      type: 'types-end',
      types: { status: 'failed', apps: [], providers: [], ms: 3, error: 'no worker' },
    })
    failed.printer.event(typed[6])
    expect(failed.err()).toBe('error: declarations failed: no worker\n')
  })

  it('--prerender: the apps and their files on stdout, failures and warnings on stderr; per-request cargo in them', () => {
    const { out, err, printer } = plain()
    printer.event(prerenderEnd([rendered('default'), rendered('compass')]))
    printer.event(prerenderEnd(['a', 'b', 'c', 'd', 'e'].map((name) => rendered(name))))
    printer.event(prerenderEnd([rendered('default')], {}, false))
    printer.event(prerenderEnd([rendered('default', { error: 'timed out' })], { status: 'failed' }))
    printer.event(prerenderEnd([], { status: 'skipped', apps: [] }))
    printer.event(prerenderEnd([], { status: 'failed', apps: [], error: 'no thread' }))
    // A build without the flag: only what it found about the files there were
    printer.event({
      type: 'prerender-end',
      prerender: null,
      warnings: [{ app: 'tides', warning: { code: 'prerender', message: 'gone' } }],
    })
    expect(out()).toBe(
      [
        'prerendered: tides (default, compass) · 97 ms',
        'prerendered: tides (5 files) · 97 ms',
        'prerendered: tides · not live (--no-promote) · 97 ms',
        'prerendered: nothing · 97 ms',
        '',
      ].join('\n'),
    )
    expect(err()).toBe(
      [
        'error: tides/prerendered/default.html not written: timed out',
        'warning: nothing prerendered: the apps were not linked, or their releases not recorded',
        'error: prerendering failed: no thread',
        'warning: tides: gone',
        '',
      ].join('\n'),
    )

    const done = plain()
    const { prerender } = prerenderEnd([rendered('default')])
    done.printer.finish(report([app('tides', { cargo: 'runtime' }), app('app2', { cargo: 'runtime' })], { prerender }))
    expect(done.out()).toContain(
      'cargo in the prerendered HTML: tides (runtime) (run once, now: build again for newer data)\nDone in',
    )
  })

  it("names the shared fleet, the shared packages' versions and the link step", () => {
    const { out, err, printer } = plain()
    for (const event of fleetBuild()) printer.event(event)
    printer.finish(
      report([app('app1'), app('tailwind-vue')], { totals: { apps: 2, built: 2, failed: 0, warnings: 2, errors: 0 } }),
    )
    expect(out()).toBe(
      [
        'Building 2 apps',
        'built   app1           6.54 kB  gz  3.06 kB           shared-vue',
        'built   tailwind-vue   42.1 kB  gz  12.4 kB           shared-vue',
        'fleet   shared-vue: one Vite build for 2 apps · 900 ms',
        '_shared: vue@3 (3.5.47) · 120 ms',
        'linked: 21 imports pinned · 2 modules rewritten · 4 ms',
        'Done in 1.2 s · 2 warnings',
        '',
      ].join('\n'),
    )
    expect(err()).toBe(
      [
        'warning: shared-vue: (!) a fleet-wide warning',
        'warning: app1: app1 accepts vue "^2", but the shared vue@3 is 3.5.47',
        '',
      ].join('\n'),
    )
  })

  it('with --import-map, names the import map', () => {
    const { out, err, printer } = plain()
    for (const event of fleetBuild(true)) printer.event(event)
    printer.finish(
      report([app('app1'), app('tailwind-vue')], { totals: { apps: 2, built: 2, failed: 0, warnings: 2, errors: 0 } }),
    )
    expect(out()).toBe(
      [
        'Building 2 apps',
        'built   app1           6.54 kB  gz  3.06 kB           shared-vue',
        'built   tailwind-vue   42.1 kB  gz  12.4 kB           shared-vue',
        'fleet   shared-vue: one Vite build for 2 apps · 900 ms',
        '_shared: vue@3 (3.5.47) · 120 ms',
        'import map: dist/importmap.json · 21 entries',
        'Done in 1.2 s · 2 warnings',
        '',
      ].join('\n'),
    )
    expect(err()).toBe(
      [
        'warning: shared-vue: (!) a fleet-wide warning',
        'warning: app1: app1 accepts vue "^2", but the shared vue@3 is 3.5.47',
        '',
      ].join('\n'),
    )
  })

  it('reports failed shared dependencies with their output, a failed link and a failed import map', () => {
    const { err, printer } = plain()
    printer.event({ type: 'start', threads: 1, apps: [{ name: 'app1' }] })
    printer.event({ type: 'shared-start' })
    printer.event({ type: 'log', task: '_shared', level: 'error', message: 'vue: no package.json' })
    printer.event({
      type: 'shared-end',
      shared: { status: 'failed', ms: 5, packages: [], error: 'vue is not installed' },
      warnings: [],
    })
    printer.event({
      type: 'link',
      link: { ...linked, mode: 'pointer', status: 'failed', error: 'Cannot parse a/x.js' },
      warnings: [],
      apps: [],
    })
    printer.event({
      type: 'import-map',
      importMap: { status: 'failed', path: 'dist/importmap.json', entries: 0, apps: 0, error: 'EACCES' },
      warnings: [],
    })
    expect(err()).toBe(
      [
        '  vue: no package.json',
        'error: _shared failed: vue is not installed',
        'error: link failed: Cannot parse a/x.js',
        'error: import map failed: EACCES',
        '',
      ].join('\n'),
    )
  })
})

describe('createGeneratePrinter', () => {
  const events: GenerateEvent[] = [
    { type: 'start', threads: 2, apps: ['app1', 'shared'], skipped: ['js-test'] },
    { type: 'task-start', task: 'app1' },
    { type: 'task-start', task: 'shared' },
    { type: 'log', task: 'shared', level: 'info', message: 'error TS2307: Cannot find module' },
    { type: 'task-end', task: 'app1', ms: 820 },
    { type: 'task-end', task: 'shared', ms: 640, error: 'shared: types failed' },
  ]
  const failed: GenerateReport = {
    ok: false,
    threads: 2,
    ms: 900,
    file: null,
    apps: [
      { name: 'app1', status: 'generated', ms: 820 },
      { name: 'shared', status: 'failed', ms: 640, error: 'shared: types failed' },
      { name: 'js-test', status: 'skipped', ms: 0 },
    ],
  }

  it('live: a row per app, JavaScript apps skipped, a failure with its output, and the type file kept', () => {
    const term = terminal()
    const list = createTaskList({ output: term.output, capture: false, interval: 60_000, now: () => 0 })
    const printer = createGeneratePrinter({ live: true, stdout: term.output, list })
    for (const event of events) printer.event(event)
    printer.finish(failed)
    expect(term.screen()).toBe(
      [
        '│',
        '◇  Generating types for 2 apps on 2 threads',
        '│  – js-test  JavaScript: no types',
        '│  ✔ app1     820 ms',
        '│  ✖ shared   failed in 640 ms',
        '│      error TS2307: Cannot find module',
        '│      shared: types failed',
        '│  Kept the last .mariner/mariner.d.ts: an app failed',
        '└  Type generation failed: 1 of 2 apps · 900 ms',
      ].join('\n'),
    )
  })

  it('plain: stable lines on stdout, the failure on stderr; the type file when every app succeeded', () => {
    const out = recorder()
    const err = recorder()
    const printer = createGeneratePrinter({ live: false, stdout: out.output, stderr: err.output })
    for (const event of events.slice(0, 5)) printer.event(event)
    printer.event({ type: 'task-end', task: 'shared', ms: 640 })
    printer.event({ type: 'combined', file: '.mariner/mariner.d.ts', apps: ['app1', 'shared'] })
    printer.finish({ ...failed, ok: true, file: '.mariner/mariner.d.ts' })
    expect(out.raw()).toBe(
      [
        'Generating types for 2 apps on 2 threads',
        'skipped  js-test  JavaScript: no types',
        'done     app1     820 ms',
        'done     shared   640 ms',
        '.mariner/mariner.d.ts: 2 apps',
        'Done in 900 ms',
        '',
      ].join('\n'),
    )
    expect(err.raw()).toBe('')
  })

  it(".vue components: the tool that read them after the time, a fallback's note under the row (stderr when plain)", () => {
    const note = ".vue props read with @vue/compiler-sfc (install vue-tsc for Vue's own declarations)"
    const vue: GenerateEvent[] = [
      { type: 'start', threads: 2, apps: ['app1', 'app2'], skipped: [] },
      { type: 'task-start', task: 'app1' },
      { type: 'task-start', task: 'app2' },
      { type: 'task-end', task: 'app1', ms: 374, tool: 'golar' },
      { type: 'task-end', task: 'app2', ms: 290, tool: 'compiler-sfc', note },
    ]
    const term = terminal()
    const list = createTaskList({ output: term.output, capture: false, interval: 60_000, now: () => 0 })
    const live = createGeneratePrinter({ live: true, stdout: term.output, list })
    for (const event of vue) live.event(event)
    live.stop()
    expect(term.screen().split('\n').slice(2)).toEqual([
      '│  ✔ app1  374 ms  .vue: golar',
      '│  ✔ app2  290 ms  .vue: compiler-sfc',
      `│      ${note}`,
    ])

    const out = recorder()
    const err = recorder()
    const plain = createGeneratePrinter({ live: false, stdout: out.output, stderr: err.output })
    for (const event of vue) plain.event(event)
    expect(out.raw().split('\n').slice(1, 3)).toEqual([
      'done     app1  374 ms  .vue: golar',
      'done     app2  290 ms  .vue: compiler-sfc',
    ])
    expect(err.raw()).toBe(`note: app2: ${note}\n`)
  })

  it("the other tools: Svelte's compiler, and TypeScript's content mappers, which run for any navigator", () => {
    const out = recorder()
    const plain = createGeneratePrinter({ live: false, stdout: out.output, stderr: recorder().output })
    plain.event({ type: 'start', threads: 2, apps: ['app1', 'app2'], skipped: [] })
    plain.event({ type: 'task-end', task: 'app1', ms: 374, tool: 'svelte-compiler' })
    plain.event({ type: 'task-end', task: 'app2', ms: 290, tool: 'content-mappers' })
    expect(out.raw().split('\n').slice(1, 3)).toEqual([
      'done     app1  374 ms  .svelte: svelte/compiler',
      'done     app2  290 ms  content-mappers',
    ])
  })
})
