import { describe, it, expect, vi, beforeEach } from 'vitest'
import { select } from './select'
import type { MarinerProject, MarinerOptions } from '../../setup'

vi.mock('inquirer', () => ({
  default: { prompt: vi.fn() },
}))

vi.mock('./exit', () => ({
  exit: vi.fn(),
}))

import inquirer from 'inquirer'
import { exit } from './exit'

const mockProject = (name: string, isValid = true): MarinerProject =>
  ({
    mariner: name,
    isValid,
    root: `/projects/${name}`,
    navigator: isValid ? 'navigator.ts' : undefined,
  }) as MarinerProject

function makeSetup(projects: MarinerProject[], fleet: MarinerOptions['global']['fleet'] = null): MarinerOptions {
  return { projects, global: { fleet } }
}

// The prompt types passed to inquirer.prompt (it is mocked, so it cannot reject unknown ones itself)
const promptTypes = () =>
  (vi.mocked(inquirer.prompt).mock.calls[0][0] as unknown as Array<{ type: string }>).map((question) => question.type)

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

describe('select', () => {
  describe('--all flag', () => {
    it('returns all projects when --all is set', async () => {
      const projects = [mockProject('app1'), mockProject('app2')]

      const result = await select(makeSetup(projects), { all: true } as never)

      expect(result).toEqual({ projects, fleet: undefined })
    })

    it('logs warning when --all is used with --fleet', async () => {
      const projects = [mockProject('app1')]

      await select(makeSetup(projects), { all: true, fleet: 'test' } as never)

      expect(console.log).toHaveBeenCalled()
    })

    it('logs warning when --all is used with --navigator', async () => {
      const projects = [mockProject('app1')]

      await select(makeSetup(projects), { all: true, navigator: 'app1' } as never)

      expect(console.log).toHaveBeenCalled()
    })

    it('does not log when --all is used alone', async () => {
      const projects = [mockProject('app1')]

      await select(makeSetup(projects), { all: true } as never)

      // Only RUN_SINGLE_NAVIGATOR or USING_ALL messages — check no warning logged
      // Actually with just --all and no fleet/navigator, no log is called
      expect(console.log).not.toHaveBeenCalled()
    })
  })

  describe('--navigator flag / single project', () => {
    it('filters to the named navigator', async () => {
      const projects = [mockProject('app1'), mockProject('app2')]

      const result = await select(makeSetup(projects), { navigator: 'app2' } as never)

      expect(result.projects).toHaveLength(1)
      expect(result.projects[0].mariner).toBe('app2')
    })

    it('exits when the navigator name does not match', async () => {
      const projects = [mockProject('app1')]

      const result = await select(makeSetup(projects), { navigator: 'unknown' } as never)

      expect(result.projects).toHaveLength(0)
      expect(exit).toHaveBeenCalled()
    })

    it('keeps the named fleet for grouping', async () => {
      const projects = [mockProject('app1'), mockProject('app2')]

      const result = await select(makeSetup(projects), { navigator: 'app1', fleet: 'vue' } as never)

      expect(result).toEqual({ projects: [projects[0]], fleet: 'vue' })
    })

    it('auto-selects when only one project exists', async () => {
      const projects = [mockProject('app1')]

      const result = await select(makeSetup(projects), {} as never)

      expect(result).toEqual({ projects })
      expect(inquirer.prompt).not.toHaveBeenCalled()
      expect(exit).not.toHaveBeenCalled()
    })
  })

  describe('--fleet flag', () => {
    it('filters projects by named fleet', async () => {
      const projects = [mockProject('app1'), mockProject('app2'), mockProject('app3')]
      const fleet = {
        test: { apps: ['app1', 'app2'], mode: 'shared' as const },
        prod: { apps: ['app1', 'app3'], mode: 'isolated' as const },
      }

      const result = await select(makeSetup(projects, fleet), { fleet: 'test' } as never)

      expect(result.projects.map((p) => p.mariner)).toEqual(['app1', 'app2'])
      expect(result.fleet).toBe('test')
    })

    it('exits on a fleet name the config does not have', async () => {
      const projects = [mockProject('app1'), mockProject('app2')]
      const fleet = { test: { apps: ['app1'], mode: 'shared' as const } }

      const result = await select(makeSetup(projects, fleet), { fleet: 'nope' } as never)

      expect(result.projects).toEqual([])
      expect(console.log).toHaveBeenCalledWith(expect.stringContaining('No fleet named "nope"'))
      expect(exit).toHaveBeenCalled()
    })

    it('prompts for fleet selection when --fleet is true (no name)', async () => {
      const projects = [mockProject('app1'), mockProject('app2')]
      const fleet = {
        test: { apps: ['app1'], mode: 'shared' as const },
        prod: { apps: ['app2'], mode: 'isolated' as const },
      }

      vi.mocked(inquirer.prompt).mockResolvedValue({ fleet: 'prod' })

      const result = await select(makeSetup(projects, fleet), { fleet: true } as never)

      expect(promptTypes()).toEqual(['select']) // inquirer 14 throws on unregistered types such as 'list'
      // The picked fleet's mode applies, as with --fleet <name>
      expect(result).toEqual({ projects: [projects[1]], fleet: 'prod' })
    })

    it('logs warning when fleet option set but no fleet config exists', async () => {
      const projects = [mockProject('app1'), mockProject('app2')]

      vi.mocked(inquirer.prompt).mockResolvedValue({ projects: ['/projects/app1'] })

      await select(makeSetup(projects, null), { fleet: 'test' } as never)

      expect(console.log).toHaveBeenCalled()
    })
  })

  describe('invalid apps', () => {
    it('leaves apps without a navigator out of --all, with a note', async () => {
      const projects = [mockProject('app1'), mockProject('broken', false)]

      const result = await select(makeSetup(projects), { all: true } as never)

      expect(result.projects).toEqual([projects[0]])
      expect(console.log).toHaveBeenCalledWith(expect.stringContaining('Skipping broken: Missing navigator'))
    })

    it('exits when the only app has no navigator', async () => {
      const result = await select(makeSetup([mockProject('broken', false)]), {} as never)

      expect(result.projects).toEqual([])
      expect(exit).toHaveBeenCalled()
    })
  })

  describe('interactive selection (no flags)', () => {
    it('prompts with checkbox when multiple projects and no flags', async () => {
      const projects = [mockProject('app1'), mockProject('app2')]

      vi.mocked(inquirer.prompt).mockResolvedValue({ projects: ['/projects/app1', '/projects/app2'] })

      const result = await select(makeSetup(projects), {} as never)

      expect(promptTypes()).toEqual(['checkbox'])
      expect(result.projects).toHaveLength(2)
      expect(result.fleet).toBeUndefined()
    })

    it('calls exit when no projects are selected interactively', async () => {
      const projects = [mockProject('app1'), mockProject('app2')]

      vi.mocked(inquirer.prompt).mockResolvedValue({ projects: [] })

      await select(makeSetup(projects), {} as never)

      expect(exit).toHaveBeenCalled()
    })

    it('disables invalid projects in the selection list', async () => {
      const projects = [mockProject('app1', true), mockProject('broken', false)]

      vi.mocked(inquirer.prompt).mockResolvedValue({ projects: ['/projects/app1'] })

      await select(makeSetup(projects), {} as never)

      const promptCall = vi.mocked(inquirer.prompt).mock.calls[0][0] as unknown as Array<{
        choices: Array<{ disabled: unknown }>
      }>
      const choices = promptCall[0].choices
      expect(choices[0].disabled).toBeFalsy()
      expect(choices[1].disabled).toBeTruthy()
    })

    it('does not pre-check invalid projects (a disabled but checked choice is still returned)', async () => {
      const projects = [mockProject('app1', true), mockProject('broken', false)]

      vi.mocked(inquirer.prompt).mockResolvedValue({ projects: ['/projects/app1'] })

      await select(makeSetup(projects), {} as never)

      const promptCall = vi.mocked(inquirer.prompt).mock.calls[0][0] as unknown as Array<{
        choices: Array<{ checked: boolean }>
      }>
      expect(promptCall[0].choices.map((choice) => choice.checked)).toEqual([true, false])
    })
  })
})
