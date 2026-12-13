import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { Command } from 'commander'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

vi.mock('@clack/prompts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@clack/prompts')>()),
  select: vi.fn(),
  multiselect: vi.fn(),
  confirm: vi.fn(),
  text: vi.fn(),
  cancel: vi.fn(),
}))

vi.mock('../prompt/choices', () => ({ readChoices: vi.fn(() => ({ commands: {} })), saveChoices: vi.fn() }))

vi.mock('../ui', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ui')>()),
  isInteractive: vi.fn(() => false),
  ui: { info: vi.fn(), warn: vi.fn(), outro: vi.fn() },
}))

import * as clack from '@clack/prompts'
import { CliError } from '../errors'
import { saveChoices } from '../prompt/choices'
import { Session } from '../prompt/session'
import { ui } from '../ui'
import type { CreateAnswers } from './answers'
import {
  answersFromFlags,
  askAnswers,
  create,
  createArgs,
  defaultAnswers,
  nextSteps,
  planApp,
  readCreateContext,
  writeApp,
} from './create'
import { createWriter } from './writer'

let cwd: string
const at = (...parts: string[]) => path.join(cwd, ...parts)
const write = (file: string, content: unknown) => {
  fs.mkdirSync(path.dirname(at(file)), { recursive: true })
  fs.writeFileSync(at(file), typeof content === 'string' ? content : `${JSON.stringify(content, null, 2)}\n`)
}

/** Every file under the workspace, relative, sorted */
const tree = () =>
  (fs.readdirSync(cwd, { recursive: true, withFileTypes: true }) as fs.Dirent[])
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(cwd, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
    .sort()

const FLEETS = `{
  "web": {
    "apps": ["app1"],
    "mode": "shared"
  }
}
`

/** A workspace like the playground: two apps in playground/, a fleet, pnpm with a catalog */
const workspace = () => {
  write('pnpm-workspace.yaml', "packages:\n  - 'playground/*'\ncatalog:\n  vite: ^8.4.1\n")
  write('package.json', { private: true, devDependencies: { typescript: '~7.0.2' } })
  write('fleet.config.json', FLEETS)
  write('playground/app1/mariner.config.ts', "export default defineMarinerConfig({ mariner: 'app1' })")
  write('playground/app1/navigator.ts', '')
  write('playground/app1/package.json', { dependencies: { vue: '^3.5.47' }, devDependencies: { vite: 'catalog:' } })
  write('playground/app2/mariner.config.ts', "export default defineMarinerConfig({ mariner: 'app2' })")
  write('playground/app2/navigator.ts', '')
  write('playground/app2/package.json', { dependencies: { vue: '^3.5.0' }, devDependencies: { vite: 'catalog:' } })
}

const context = () => readCreateContext(cwd)

const answers = (overrides: Partial<CreateAnswers> = {}): CreateAnswers => ({
  name: 'new-app',
  dir: at('playground', 'new-app'),
  framework: 'vue',
  language: 'ts',
  fleet: { kind: 'none' },
  shared: [],
  cargo: false,
  ssr: false,
  ...overrides,
})

/** The error a function throws, as a CliError */
const cliError = (run: () => unknown) => {
  try {
    run()
  } catch (error) {
    expect(error).toBeInstanceOf(CliError)
    return error as CliError
  }
  throw new Error('it did not throw')
}

beforeEach(() => {
  vi.clearAllMocks()
  cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-create-')))
  workspace()
})
afterEach(() => {
  fs.rmSync(cwd, { recursive: true, force: true })
  vi.restoreAllMocks()
})

describe('readCreateContext', () => {
  it('finds the apps, the fleets, and where new apps go', () => {
    const found = context()
    expect(found.apps.map((app) => app.name)).toEqual(['app1', 'app2'])
    expect(found.fleets).toEqual({ web: { apps: ['app1'], mode: 'shared' } })
    expect(found.fleetText).toBe(FLEETS)
    expect(found.parent).toBe(at('playground'))
  })

  it('notes a fleet.config.json it cannot use', () => {
    write('fleet.config.json', '{ "web": ')
    expect(context()).toMatchObject({ fleets: null, fleetProblem: expect.stringMatching(/not valid JSON/) })
  })
})

describe('answersFromFlags', () => {
  it('takes every answer the flags give', () => {
    expect(
      answersFromFlags(
        'shop',
        {
          framework: 'react',
          js: true,
          newFleet: 'shops',
          fleetMode: 'shared',
          shared: ['react'],
          cargo: true,
          dir: 'apps/shop',
        },
        context(),
      ),
    ).toEqual({
      name: 'shop',
      dir: at('apps', 'shop'),
      framework: 'react',
      language: 'js',
      fleet: { kind: 'new', name: 'shops', mode: 'shared' },
      shared: ['react'],
      cargo: true,
    })
    expect(answersFromFlags(undefined, { ts: true, fleet: 'web' }, context())).toEqual({
      language: 'ts',
      fleet: { kind: 'join', name: 'web' },
    })
    expect(answersFromFlags(undefined, { language: 'js', newFleet: 'b' }, context()).fleet).toEqual({
      kind: 'new',
      name: 'b',
      mode: 'isolated',
    })
    expect(answersFromFlags('x', { framework: 'react', ssr: true }, context())).toMatchObject({ ssr: true })
    // The framework asked later: Vue or React only
    expect(answersFromFlags('x', { ssr: true }, context())).toEqual({ name: 'x', ssr: true })
  })

  it('fails on a wrong one before anything is asked, with what to do', () => {
    expect(cliError(() => answersFromFlags('App One', {}, context())).hint).toBe(
      'Pass another name: sail create <name>',
    )
    expect(cliError(() => answersFromFlags('app1', {}, context())).message).toBe(
      'There is an app named app1 already (playground/app1)',
    )
    expect(cliError(() => answersFromFlags('x', { dir: 'playground/app1/x' }, context())).message).toMatch(
      /inside the app app1/,
    )
    expect(cliError(() => answersFromFlags('x', { fleetMode: 'shared' }, context())).message).toBe(
      '--fleet-mode sets the mode of a new fleet',
    )
    const unknown = cliError(() => answersFromFlags('x', { fleet: 'wbe' }, context()))
    expect(unknown.message).toContain('wbe')
    expect(unknown.message).toContain('web')
    expect(unknown.hint).toMatch(/--fleet <name> \(web\), or start one with --new-fleet <name>/)
    expect(cliError(() => answersFromFlags('x', { newFleet: 'web' }, context())).message).toMatch(
      /There is a fleet named web already/,
    )
    expect(cliError(() => answersFromFlags('x', { shared: ['Vue!'] }, context())).message).toBe(
      '"Vue!" is no package name',
    )
    write('fleet.config.json', '[]')
    expect(cliError(() => answersFromFlags('x', { fleet: 'web' }, context())).hint).toMatch(
      /^Fix the fleet config first/,
    )
  })

  it('--ssr for every framework: a plain navigator gets a template with its own render and hydrate', () => {
    expect(answersFromFlags('x', { framework: 'vanilla', ssr: true }, context())).toMatchObject({
      framework: 'vanilla',
      ssr: true,
    })
  })
})

describe('defaultAnswers', () => {
  it('needs a name and a framework without a terminal, naming the flags', () => {
    const noName = cliError(() => defaultAnswers({ framework: 'vue' }, context()))
    expect(noName.message).toBe('Name the app')
    expect(noName.hint).toMatch(/^Run sail create <name> --framework vue\|react\|preact\|svelte\|solid\|lit\|vanilla/)
    expect(cliError(() => defaultAnswers({ name: 'x' }, context())).message).toBe('Pick a framework')
  })

  it('takes TypeScript, no fleet, nothing shared, no cargo, next to the other apps', () => {
    expect(defaultAnswers({ name: 'new-app', framework: 'vue' }, context())).toEqual(answers())
  })

  it('refuses a default folder that has something in it', () => {
    write('playground/taken/README.md', '')
    expect(cliError(() => defaultAnswers({ name: 'taken', framework: 'vue' }, context())).message).toMatch(
      /^playground\/taken exists and is not empty/,
    )
  })
})

describe('askAnswers', () => {
  const session = () => new Session('create', { interactive: true, remembered: { framework: 'react' } })

  it('asks what the flags leave out, each prompt checking its answer', async () => {
    vi.mocked(clack.text).mockResolvedValueOnce(' new-app ').mockResolvedValueOnce('')
    vi.mocked(clack.select)
      .mockResolvedValueOnce('vue')
      .mockResolvedValueOnce('ts')
      .mockResolvedValueOnce('\0new')
      .mockResolvedValueOnce('shared')
    vi.mocked(clack.text).mockResolvedValueOnce('widgets')
    vi.mocked(clack.multiselect).mockResolvedValueOnce(['vue', 'pinia'])
    vi.mocked(clack.confirm).mockResolvedValueOnce(true).mockResolvedValueOnce(true)

    const asked = await askAnswers(session(), {}, context())

    expect(asked).toEqual(
      answers({
        fleet: { kind: 'new', name: 'widgets', mode: 'shared' },
        shared: ['vue', 'pinia'],
        cargo: true,
        ssr: true,
      }),
    )
    expect(vi.mocked(clack.confirm).mock.calls.map(([options]) => options.message)).toEqual([
      'Add a cargo (server data for useCargo())?',
      'Render on the server (ssr: true, experimental)?',
    ])
    const [name, dir, fleetName] = vi.mocked(clack.text).mock.calls.map(([options]) => options)
    // The prompts' checks are functions (clack also takes a schema)
    const check = (options: clack.TextOptions) => options.validate as (value: string | undefined) => unknown
    expect(check(name)('app1')).toMatch(/already/)
    expect(check(name)('Bad')).toMatch(/^An app name/)
    expect(check(name)('fine')).toBeUndefined()
    expect(dir).toMatchObject({ initialValue: 'playground/new-app' })
    expect(check(dir)('../outside')).toMatch(/^The app goes inside/)
    expect(check(fleetName)('web')).toMatch(/already/)
    // The framework preselected as last time; the fleets listed with their mode and apps
    const selects = vi.mocked(clack.select).mock.calls.map(([options]) => options)
    expect(selects[0].initialValue).toBe('react')
    expect(selects[2].options.map((option) => option.value)).toEqual(['', 'web', '\0new'])
    expect(selects[2].options[1]).toMatchObject({ label: 'web', hint: 'shared: app1' })
    expect(vi.mocked(clack.multiselect).mock.calls[0][0].options.map((option) => option.value)).toEqual([
      'vue',
      'pinia',
    ])
  })

  it('--ssr: offers every framework, and does not ask about server rendering again', async () => {
    vi.mocked(clack.select).mockResolvedValueOnce('react').mockResolvedValueOnce('')
    vi.mocked(clack.multiselect).mockResolvedValueOnce([])
    vi.mocked(clack.confirm).mockResolvedValueOnce(false)

    const asked = await askAnswers(session(), { name: 'w', language: 'ts', dir: at('w'), ssr: true }, context())

    expect(asked).toEqual(answers({ name: 'w', dir: at('w'), framework: 'react', ssr: true }))
    expect(vi.mocked(clack.select).mock.calls[0][0].options.map((option) => option.value)).toEqual([
      'vue',
      'react',
      'preact',
      'svelte',
      'solid',
      'lit',
      'vanilla',
    ])
    expect(clack.confirm).toHaveBeenCalledTimes(1)
  })

  it('asks only what is missing, and nothing to share for vanilla (server rendering asked too)', async () => {
    vi.mocked(clack.select).mockResolvedValueOnce('')
    vi.mocked(clack.confirm).mockResolvedValueOnce(false).mockResolvedValueOnce(true)

    const asked = await askAnswers(
      session(),
      { name: 'w', framework: 'vanilla', language: 'js', dir: at('w') },
      context(),
    )

    expect(asked).toEqual(answers({ name: 'w', dir: at('w'), framework: 'vanilla', language: 'js', ssr: true }))
    expect(vi.mocked(clack.confirm).mock.calls[1][0].message).toBe('Render on the server (ssr: true, experimental)?')
    expect(clack.text).not.toHaveBeenCalled()
    expect(clack.multiselect).not.toHaveBeenCalled()
  })

  it('without prompts takes the defaults', async () => {
    const yes = new Session('create', { interactive: true, yes: true })
    expect(await askAnswers(yes, { name: 'new-app', framework: 'vue' }, context())).toEqual(answers())
    expect(clack.select).not.toHaveBeenCalled()
  })

  it('skips the fleet question when fleet.config.json is broken, saying why', async () => {
    write('fleet.config.json', '{')
    vi.mocked(clack.confirm).mockResolvedValueOnce(false)
    const given = { name: 'x', dir: at('x'), framework: 'vue', language: 'ts', shared: [] } as const
    expect((await askAnswers(session(), { ...given, shared: [] }, context())).fleet).toEqual({ kind: 'none' })
    expect(ui.warn).toHaveBeenCalledWith(expect.stringMatching(/not valid JSON/))
  })
})

describe('planApp', () => {
  it("declares the versions the workspace's apps use, and Golar on TypeScript 7", () => {
    const { plan, extra } = planApp(answers({ shared: ['pinia'] }), context())
    expect(plan.versions).toMatchObject({ vue: '^3.5.47', vite: 'catalog:', typescript: '~7.0.2' })
    expect(plan.golar).toBe(true)
    expect(plan.typesPath).toBe('../../.mariner/mariner.d.ts')
    // pinia brings the peers it needs
    expect(extra).toEqual(['pinia', 'vue', '@vue/devtools-api'])
  })

  it('takes vue-tsc on an older TypeScript', () => {
    write('package.json', { devDependencies: { typescript: '^5.9.3' } })
    expect(planApp(answers(), context()).plan.golar).toBe(false)
  })
})

describe('createArgs', () => {
  it('is the command line without prompts: what differs from the defaults, then --yes', () => {
    expect(createArgs(answers(), context())).toEqual(['create', 'new-app', '--framework', 'vue', '--yes'])
    expect(
      createArgs(
        answers({
          language: 'js',
          fleet: { kind: 'new', name: 'w', mode: 'shared' },
          shared: ['vue', 'pinia'],
          cargo: true,
          dir: at('apps', 'new-app'),
        }),
        context(),
      ),
    ).toEqual([
      'create',
      'new-app',
      '--framework',
      'vue',
      '--js',
      '--new-fleet',
      'w',
      '--fleet-mode',
      'shared',
      '--shared',
      'vue,pinia',
      '--cargo',
      '--dir',
      'apps/new-app',
      '--yes',
    ])
    expect(createArgs(answers({ framework: 'react', ssr: true }), context())).toEqual([
      'create',
      'new-app',
      '--framework',
      'react',
      '--ssr',
      '--yes',
    ])
    expect(createArgs(answers({ fleet: { kind: 'join', name: 'web' } }), context())).toContain('--fleet')
  })
})

describe('writeApp', () => {
  it("writes the app's files and adds it to its fleet", () => {
    const before = tree()
    const created = writeApp(answers({ fleet: { kind: 'join', name: 'web' }, cargo: true }), context())

    expect(created.files).toEqual([
      'package.json',
      'mariner.config.ts',
      'navigator.ts',
      'src/App.vue',
      'cargo.ts',
      'tsconfig.json',
      'src/vite-env.d.ts',
      'golar.config.ts',
    ])
    expect(created.fleet).toBe('fleet.config.json: new-app joins web')
    expect(tree()).toEqual([...before, ...created.files.map((file) => `playground/new-app/${file}`)].sort())
    expect(fs.readFileSync(at('fleet.config.json'), 'utf8')).toBe(FLEETS.replace('["app1"]', '["app1", "new-app"]'))
  })

  it('removes everything it wrote when a file cannot be written', () => {
    const before = tree()
    const writer = createWriter()
    const original = writer.create
    let calls = 0
    vi.spyOn(writer, 'create').mockImplementation((file, content) => {
      if (++calls === 3) throw new Error('disk full')
      original(file, content)
    })

    const error = cliError(() =>
      writeApp(answers({ fleet: { kind: 'new', name: 'w', mode: 'isolated' } }), context(), writer),
    )

    expect(error.message).toBe('Could not create the app: disk full')
    expect(error.hint).toMatch(/^Nothing was left behind/)
    expect(fs.existsSync(at('playground', 'new-app'))).toBe(false)
    expect(tree()).toEqual(before)
    expect(fs.readFileSync(at('fleet.config.json'), 'utf8')).toBe(FLEETS)
  })

  it('never overwrites a file: one in the way stops it, and what it wrote is removed', () => {
    write('playground/new-app/src/App.vue', 'mine')
    const before = tree()

    const error = cliError(() => writeApp(answers({ fleet: { kind: 'join', name: 'web' } }), context()))

    expect(error.message).toMatch(/^Could not create the app: EEXIST/)
    expect(tree()).toEqual(before)
    expect(fs.readFileSync(at('playground', 'new-app', 'src', 'App.vue'), 'utf8')).toBe('mine')
    expect(fs.readFileSync(at('fleet.config.json'), 'utf8')).toBe(FLEETS)
  })

  it('writes nothing when fleet.config.json cannot take the app', () => {
    const before = tree()
    expect(cliError(() => writeApp(answers({ fleet: { kind: 'join', name: 'gone' } }), context())).message).toBe(
      'fleet.config.json has no fleet named "gone"',
    )
    expect(tree()).toEqual(before)
  })
})

describe('nextSteps', () => {
  it('installs in the workspace, then starts the app', () => {
    expect(nextSteps(answers(), context())).toEqual({
      steps: ['pnpm install', 'sail dev -n new-app'],
      warning: undefined,
    })
  })

  it("warns when pnpm-workspace.yaml does not list the app's folder", () => {
    expect(nextSteps(answers({ dir: at('apps', 'new-app') }), context())).toEqual({
      steps: ['cd apps/new-app && pnpm install', 'sail dev -n new-app'],
      warning: 'pnpm-workspace.yaml does not list apps/new-app: add it to packages, or pnpm install skips it',
    })
  })

  it("reads npm's workspaces, and installs in the app's folder without one", () => {
    fs.rmSync(at('pnpm-workspace.yaml'))
    write('package.json', { workspaces: ['playground/*'] })
    write('package-lock.json', '{}')
    expect(nextSteps(answers(), context()).steps).toEqual(['npm install', 'sail dev -n new-app'])
    write('package.json', {})
    expect(nextSteps(answers(), context())).toEqual({
      steps: ['cd playground/new-app && npm install', 'sail dev -n new-app'],
      warning: undefined,
    })
  })
})

describe('create', () => {
  const run = async (name: string | undefined, options: Parameters<typeof create>[1]) => {
    vi.spyOn(process, 'cwd').mockReturnValue(cwd)
    const lines: string[] = []
    vi.spyOn(console, 'log').mockImplementation((line: string) => lines.push(line))
    await create(name, options, new Command('create'))
    return lines.join('\n')
  }

  it('without a terminal: writes the app from the flags and prints what it did, plainly', async () => {
    const output = await run('new-app', { framework: 'react', js: true, fleet: 'web' })

    expect(output).toBe(
      [
        'Created playground/new-app (React · JavaScript): package.json, mariner.config.js, navigator.js, src/App.jsx',
        'fleet.config.json: new-app joins web',
        'Next: pnpm install, then sail dev -n new-app',
      ].join('\n'),
    )
    expect(context().apps.map((app) => app.name)).toEqual(['app1', 'app2', 'new-app'])
    // Nothing asked: nothing remembered, no frame to close
    expect(saveChoices).not.toHaveBeenCalled()
    expect(ui.outro).not.toHaveBeenCalled()
  })

  it('--ssr: says the app renders on the server, and where it shows', async () => {
    const output = await run('new-app', { framework: 'vue', ssr: true })

    expect(output.split('\n')).toEqual([
      'Created playground/new-app (Vue · TypeScript · server-rendered): package.json, mariner.config.ts, navigator.ts, src/App.vue, tsconfig.json, src/vite-env.d.ts, golar.config.ts',
      "ssr: true (experimental): sail dev's preview page renders it on the server; sail build writes its server module",
      'Next: pnpm install, then sail dev -n new-app',
    ])
    expect(fs.readFileSync(at('playground', 'new-app', 'mariner.config.ts'), 'utf-8')).toContain('  ssr: true,')
  })

  it('fails without a name or a framework, writing nothing', async () => {
    const before = tree()
    await expect(run(undefined, { framework: 'vue' })).rejects.toThrow('Name the app')
    await expect(run('x', {})).rejects.toThrow('Pick a framework')
    expect(tree()).toEqual(before)
  })
})
