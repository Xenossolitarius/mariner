import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../../setup', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../setup')>()),
  getMarinerSetup: vi.fn(),
}))

import { getMarinerSetup, type FleetConfig, type MarinerOptions, type MarinerProject } from '../../setup'
import { appChanges, reselect, selectAgain, startedSelection } from './reselect'

const project = (name: string, isValid = true): MarinerProject =>
  ({ mariner: name, isValid, root: `/projects/${name}`, isJs: false }) as MarinerProject

const workspace = (names: string[], fleet: FleetConfig | null = null, fleetProblem?: string): MarinerOptions => ({
  projects: names.map((name) => project(name)),
  global: fleetProblem ? { fleet, fleetProblem } : { fleet },
})

const FLEETS: FleetConfig = {
  'shared-vue': { mode: 'shared', apps: ['app1', 'app2'] },
  legacy: { mode: 'isolated', apps: ['app3'] },
}

const names = (projects: MarinerProject[]) => projects.map((p) => p.mariner)

beforeEach(() => {
  vi.clearAllMocks()
})

describe('startedSelection', () => {
  it('keeps the typed flags', () => {
    expect(startedSelection({ all: true, fleet: 'shared-vue' }, {}, ['app1'], true)).toEqual({
      all: true,
      fleet: 'shared-vue',
    })
    expect(startedSelection({ navigator: ['app1', 'app2'] }, {}, ['app1', 'app2'], false)).toEqual({
      navigator: ['app1', 'app2'],
    })
    expect(startedSelection({ fleet: 'legacy' }, {}, ['app3'], true)).toEqual({ fleet: 'legacy' })
  })

  it('takes what the prompts (or --yes) chose over the flags, key by key', () => {
    // A bare --fleet, then the fleet picked
    expect(startedSelection({ fleet: true, all: true }, { fleet: 'legacy' }, ['app1'], true)).toEqual({
      all: true,
      fleet: 'legacy',
    })
    // The picker's selection replaces every key (answerOf)
    expect(
      startedSelection({}, { fleet: undefined, all: undefined, navigator: ['app2'], port: 3001 }, ['app2'], false),
    ).toEqual({ navigator: ['app2'] })
    // Unknown names asked again
    expect(startedSelection({ navigator: ['ap1'] }, { navigator: ['app1'] }, ['app1'], false)).toEqual({
      navigator: ['app1'],
    })
  })

  it('drops a fleet the start ignored (no fleet config), and keeps the apps when nothing was selected', () => {
    expect(startedSelection({ all: true, fleet: 'shared-vue' }, {}, ['app1'], false)).toEqual({ all: true })
    // The only app of the workspace ran without a selection
    expect(startedSelection({}, {}, ['app1'], false)).toEqual({ navigator: ['app1'] })
  })
})

describe('selectAgain', () => {
  it('--all runs every app there is now, without navigatorless ones', () => {
    const setup = workspace(['app1', 'app9'])
    setup.projects.push(project('draft', false))

    const { selection, notes } = selectAgain(setup, { all: true })

    expect(names(selection.projects)).toEqual(['app1', 'app9'])
    expect(selection.fleetGroups).toBeUndefined()
    expect(selection.setup).toBe(setup)
    expect(notes).toEqual([])
  })

  it('--fleet runs the fleet as fleet.config.json lists it now, grouped by it', () => {
    const setup = workspace(['app1', 'app2', 'app3'], {
      ...FLEETS,
      'shared-vue': { mode: 'shared', apps: ['app1', 'app2', 'app3'] },
    })

    const { selection } = selectAgain(setup, { fleet: 'shared-vue' })

    expect(names(selection.projects)).toEqual(['app1', 'app2', 'app3'])
    expect(selection.fleetGroups).toEqual([{ name: 'shared-vue', mode: 'shared', projects: selection.projects }])
  })

  it('--all --fleet: every app, the fleet on its server, the rest isolated', () => {
    const { selection } = selectAgain(workspace(['app1', 'app2', 'app9'], FLEETS), { all: true, fleet: 'shared-vue' })

    expect(selection.fleetGroups?.map((group) => [group.name, group.mode, names(group.projects)])).toEqual([
      ['shared-vue', 'shared', ['app1', 'app2']],
      ['app9', 'isolated', ['app9']],
    ])
  })

  it('-n runs the named apps still there, and notes the ones that are gone', () => {
    const { selection, notes } = selectAgain(workspace(['app1', 'app2']), { navigator: ['app1', 'old'] })

    expect(names(selection.projects)).toEqual(['app1'])
    expect(notes).toEqual(['old is no longer in the workspace: not run'])
  })

  it('notes fleet.config.json problems, and fails (the running servers stay) when the fleet is gone', () => {
    const fleets: FleetConfig = { legacy: { mode: 'isolated', apps: ['app1', 'ap2'] } }
    expect(selectAgain(workspace(['app1'], fleets), { all: true }).notes).toEqual([
      'fleet.config.json: "legacy.apps" lists "ap2", which is no app in this workspace, did you mean app1?',
    ])
    expect(() => selectAgain(workspace(['app1'], FLEETS), { fleet: 'gone' })).toThrow(
      'fleet.config.json has no fleet gone now (fleets: shared-vue, legacy)',
    )
    expect(() => selectAgain(workspace(['app1']), { all: true, fleet: 'legacy' })).toThrow(
      'fleet.config.json has no fleet legacy now (fleets: none)',
    )
    expect(() =>
      selectAgain(workspace(['app1'], null, 'fleet.config.json is not valid JSON'), { fleet: 'legacy' }),
    ).toThrow('fleet.config.json is not valid JSON')
    // Without --fleet a broken fleet.config.json is a note
    expect(selectAgain(workspace(['app1'], null, 'fleet.config.json is not valid JSON'), { all: true }).notes).toEqual([
      'fleet.config.json is not valid JSON',
    ])
  })

  it('fails when none of the apps is left', () => {
    expect(() => selectAgain(workspace(['app1']), { navigator: ['old'] })).toThrow(
      'none of the apps sail dev runs is left in the workspace',
    )
  })
})

describe('reselect', () => {
  it('discovers again (no cache) with the dev env, then selects', async () => {
    vi.mocked(getMarinerSetup)
      .mockResolvedValueOnce(workspace(['app1']))
      .mockResolvedValueOnce(workspace(['app1', 'app9']))
    const env = { command: 'serve' as const, mode: 'development' }

    expect(names((await reselect(env, { all: true })).selection.projects)).toEqual(['app1'])
    expect(names((await reselect(env, { all: true })).selection.projects)).toEqual(['app1', 'app9'])
    expect(getMarinerSetup).toHaveBeenCalledWith(env)
  })
})

describe('appChanges', () => {
  const app = (name: string, fleet?: string) => ({
    name,
    base: `/${name}`,
    navigator: `/${name}/navigator.js`,
    ...(fleet ? { fleet } : {}),
  })

  it('lists the apps added, removed and moved between Vite servers', () => {
    expect(
      appChanges(
        [app('app1'), app('app2', 'shared-vue'), app('old')],
        [app('app1', 'shared-vue'), app('app2'), app('app9')],
      ),
    ).toEqual({
      added: [app('app9')],
      removed: [app('old')],
      moved: [
        { name: 'app1', from: undefined, to: 'shared-vue' },
        { name: 'app2', from: 'shared-vue', to: undefined },
      ],
      rendered: [],
    })
    expect(appChanges([app('app1')], [app('app1')])).toEqual({ added: [], removed: [], moved: [], rendered: [] })
  })

  it('lists the apps whose config gained or lost ssr: true (server rendering)', () => {
    const ssr = (name: string) => ({ ...app(name), ssr: true as const })
    expect(appChanges([app('app1'), ssr('app2'), ssr('app3')], [ssr('app1'), app('app2'), ssr('app3')])).toEqual({
      added: [],
      removed: [],
      moved: [],
      rendered: [
        { name: 'app1', ssr: true },
        { name: 'app2', ssr: false },
      ],
    })
  })
})
