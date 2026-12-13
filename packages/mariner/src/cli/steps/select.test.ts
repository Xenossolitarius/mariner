import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@clack/prompts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@clack/prompts')>()),
  select: vi.fn(),
  autocompleteMultiselect: vi.fn(),
}))

vi.mock('../ui', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ui')>()),
  ui: { info: vi.fn(), warn: vi.fn() },
}))

import * as clack from '@clack/prompts'
import { select } from './select'
import { CliError } from '../errors'
import { Session, type SessionOptions } from '../prompt/session'
import { ui } from '../ui'
import type { MarinerProject, MarinerOptions } from '../../setup'
import type { SelectionOptions } from '../commands/options'

const mockProject = (name: string, isValid = true): MarinerProject =>
  ({
    mariner: name,
    isValid,
    root: `/projects/${name}`,
    navigator: isValid ? 'navigator.ts' : undefined,
  }) as MarinerProject

const fleets = {
  test: { apps: ['app1', 'app2'], mode: 'shared' as const },
  prod: { apps: ['app1', 'app3'], mode: 'isolated' as const },
}

function makeSetup(projects: MarinerProject[], fleet: MarinerOptions['global']['fleet'] = null): MarinerOptions {
  return { projects, global: { fleet } }
}

const apps = () => [mockProject('app1'), mockProject('app2'), mockProject('app3')]

/** A session in a terminal (prompts allowed), unless told otherwise */
const session = (options: SessionOptions = {}) => new Session('dev', { interactive: true, ...options })
const noTerminal = (options: SessionOptions = {}) => new Session('dev', { interactive: false, ...options })

const names = (projects: MarinerProject[]) => projects.map((project) => project.mariner)

const rejection = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  )
  expect(error).toBeInstanceOf(CliError)
  return error as CliError
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('select', () => {
  describe('--all', () => {
    it('returns every app, grouped by --fleet when given', async () => {
      const projects = apps()
      expect(await select(makeSetup(projects), { all: true }, session())).toEqual({ projects, fleet: undefined })
      expect(await select(makeSetup(projects, fleets), { all: true, fleet: 'test' }, session())).toEqual({
        projects,
        fleet: 'test',
      })
      expect(ui.warn).not.toHaveBeenCalled()
    })

    it('warns that it ignores --navigator', async () => {
      await select(makeSetup(apps()), { all: true, navigator: ['app1'] }, session())
      expect(ui.warn).toHaveBeenCalledWith(expect.stringContaining('ignoring --navigator'))
    })
  })

  describe('--navigator', () => {
    it('selects one app by name', async () => {
      const result = await select(makeSetup(apps()), { navigator: ['app2'] }, session())
      expect(names(result.projects)).toEqual(['app2'])
    })

    it('selects several apps (-n app1,app3), keeping a named fleet for grouping', async () => {
      const result = await select(makeSetup(apps(), fleets), { navigator: ['app3', 'app1'], fleet: 'prod' }, session())
      expect(names(result.projects)).toEqual(['app1', 'app3'])
      expect(result.fleet).toBe('prod')
    })

    it('without a terminal, an unknown name fails with the closest name and the flag to pass', async () => {
      const error = await rejection(select(makeSetup(apps()), { navigator: ['app1', 'ap2'] }, noTerminal()))
      expect(error.message).toBe('No app "ap2", did you mean app2?')
      expect(error.hint).toBe('Name apps with sail dev --navigator <app1,app2>: app1, app2, app3')
      expect(clack.autocompleteMultiselect).not.toHaveBeenCalled()
    })

    it('with --yes, an unknown name fails too: --yes never replaces a wrong value', async () => {
      await rejection(select(makeSetup(apps()), { navigator: ['ap2'] }, session({ yes: true })))
    })

    it('in a terminal, an unknown name opens the app list with the closest name preselected', async () => {
      vi.mocked(clack.autocompleteMultiselect).mockResolvedValue(['app1', 'app2'])
      const current = session()

      const result = await select(makeSetup(apps()), { navigator: ['app1', 'ap2'] }, current)

      expect(ui.warn).toHaveBeenCalledWith('No app "ap2", did you mean app2?')
      expect(vi.mocked(clack.autocompleteMultiselect).mock.calls[0][0].initialValues).toEqual(['app1', 'app2'])
      expect(names(result.projects)).toEqual(['app1', 'app2'])
      expect(current.answers).toEqual({ navigator: ['app1', 'app2'] })
    })
  })

  describe('one app', () => {
    it('is selected without flags or prompts', async () => {
      const projects = [mockProject('app1')]
      expect(await select(makeSetup(projects), {}, noTerminal())).toEqual({ projects, fleet: undefined })
      expect(clack.autocompleteMultiselect).not.toHaveBeenCalled()
    })
  })

  describe('--fleet', () => {
    it("selects the named fleet's apps", async () => {
      const result = await select(makeSetup(apps(), fleets), { fleet: 'test' }, noTerminal())
      expect(names(result.projects)).toEqual(['app1', 'app2'])
      expect(result.fleet).toBe('test')
    })

    it('without a terminal, an unknown fleet fails with the closest name and the fleets', async () => {
      const error = await rejection(select(makeSetup(apps(), fleets), { fleet: 'tset' }, noTerminal()))
      expect(error.message).toBe('No fleet named "tset" in fleet.config.json, did you mean test? (fleets: test, prod)')
      expect(error.hint).toBe('Pick one with sail dev --fleet <name>: test, prod')
    })

    it('in a terminal, an unknown fleet opens the fleet list with the closest one preselected', async () => {
      vi.mocked(clack.select).mockResolvedValue('test')
      const result = await select(makeSetup(apps(), fleets), { fleet: 'tset' }, session())
      expect(vi.mocked(clack.select).mock.calls[0][0].initialValue).toBe('test')
      expect(result).toEqual({ projects: apps().slice(0, 2), fleet: 'test' })
    })

    it('without a name, asks for the fleet, whose mode then applies', async () => {
      vi.mocked(clack.select).mockResolvedValue('prod')
      const current = session()
      const result = await select(makeSetup(apps(), fleets), { fleet: true }, current)
      expect(vi.mocked(clack.select).mock.calls[0][0].options.map((option) => option.value)).toEqual(['test', 'prod'])
      expect(names(result.projects)).toEqual(['app1', 'app3'])
      expect(result.fleet).toBe('prod')
      expect(current.answers).toEqual({ fleet: 'prod' })
    })

    it('without a name and a terminal, fails; with --yes takes the remembered fleet', async () => {
      await rejection(select(makeSetup(apps(), fleets), { fleet: true }, noTerminal()))

      const yes = noTerminal({ yes: true, remembered: { fleet: 'prod' } })
      const result = await select(makeSetup(apps(), fleets), { fleet: true }, yes)
      expect(result.fleet).toBe('prod')
      expect(yes.assumed).toBe(true)
    })

    it('is ignored with a warning when there is no fleet config', async () => {
      const result = await select(makeSetup(apps(), null), { fleet: 'test', navigator: ['app1'] }, noTerminal())
      expect(ui.warn).toHaveBeenCalledWith(expect.stringContaining('no fleet.config.ts, .js or .json'))
      expect(result).toEqual({ projects: [apps()[0]], fleet: undefined })
    })
  })

  describe('apps without a navigator', () => {
    it('are left out of --all, with a note naming the file to add', async () => {
      const projects = [mockProject('app1'), mockProject('broken', false)]
      const result = await select(makeSetup(projects), { all: true }, noTerminal())
      expect(result.projects).toEqual([projects[0]])
      expect(ui.warn).toHaveBeenCalledWith(expect.stringContaining('Skipping broken: Missing navigator'))
      expect(ui.warn).toHaveBeenCalledWith(expect.stringContaining('navigator.ts or navigator.js'))
    })

    it('leave nothing to run when the only app has none: an error', async () => {
      await rejection(select(makeSetup([mockProject('broken', false)]), {}, noTerminal()))
    })
  })

  describe('no selection flags', () => {
    it('in a terminal, asks the fleet and the apps', async () => {
      vi.mocked(clack.select).mockResolvedValue('')
      vi.mocked(clack.autocompleteMultiselect).mockResolvedValue(['app1', 'app3'])
      const current = session()

      const result = await select(makeSetup(apps(), fleets), {}, current)

      expect(names(result.projects)).toEqual(['app1', 'app3'])
      expect(result.fleet).toBeUndefined()
      expect(current.answers).toMatchObject({ navigator: ['app1', 'app3'] })
    })

    it('preselects the remembered choice', async () => {
      vi.mocked(clack.select).mockResolvedValue('test')
      vi.mocked(clack.autocompleteMultiselect).mockResolvedValue(['app1', 'app2'])

      const result = await select(makeSetup(apps(), fleets), {}, session({ remembered: { fleet: 'test' } }))

      expect(vi.mocked(clack.select).mock.calls[0][0].initialValue).toBe('test')
      expect(vi.mocked(clack.autocompleteMultiselect).mock.calls[0][0].initialValues).toEqual(['app1', 'app2'])
      expect(result).toEqual({ projects: apps().slice(0, 2), fleet: 'test' })
    })

    it('without a terminal, fails naming the flags to pass', async () => {
      const error = await rejection(select(makeSetup(apps()), {}, noTerminal()))
      expect(error.message).toBe('No apps selected')
      expect(error.hint).toContain('sail dev --all, --fleet <name> or --navigator <app1,app2>')
      expect(error.hint).toContain('--yes')
    })

    it('with --yes, takes the remembered choice without asking', async () => {
      const yes = noTerminal({ yes: true, remembered: { navigator: ['app3'] } })
      const result = await select(makeSetup(apps()), {}, yes)
      expect(names(result.projects)).toEqual(['app3'])
      expect(yes.answers).toMatchObject({ navigator: ['app3'] })
      expect(clack.autocompleteMultiselect).not.toHaveBeenCalled()
    })

    it('with --yes and nothing remembered, takes every app (as the prompt preselects)', async () => {
      const yes = session({ yes: true })
      const result = await select(makeSetup(apps()), {} as SelectionOptions, yes)
      expect(result.projects).toEqual(apps())
      expect(yes.answers).toMatchObject({ all: true })
    })
  })
})
