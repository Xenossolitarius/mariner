import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../../setup', () => ({
  getMarinerSetup: vi.fn(),
}))

const spinner = { start: vi.fn(), stop: vi.fn(), error: vi.fn(), clear: vi.fn() }
vi.mock('../ui', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ui')>()),
  createSpinner: vi.fn(() => spinner),
  ui: { warn: vi.fn() },
}))

import { resetDiscovery, setup, unknownFleetApps } from './setup'
import { getMarinerSetup, type MarinerProject } from '../../setup'
import { CliError } from '../errors'
import { ui } from '../ui'

const mockProject = (name: string): MarinerProject =>
  ({ mariner: name, isValid: true, root: `/projects/${name}` }) as MarinerProject

beforeEach(() => {
  vi.clearAllMocks()
  resetDiscovery()
})

describe('setup', () => {
  it('discovers the apps with a spinner that ends on the count and the fleets', async () => {
    vi.mocked(getMarinerSetup).mockResolvedValue({
      projects: [mockProject('app1')],
      global: { fleet: { test: { apps: ['app1'], mode: 'isolated' } } },
    })

    const result = await setup({ command: 'serve', mode: 'development' })

    expect(result.projects).toHaveLength(1)
    expect(getMarinerSetup).toHaveBeenCalledWith({ mode: 'development', command: 'serve' })
    expect(spinner.start).toHaveBeenCalledWith('Enlisting navigators...')
    expect(spinner.stop).toHaveBeenCalledWith(expect.stringContaining('Found 1 navigator'))
    expect(spinner.stop).toHaveBeenCalledWith(expect.stringContaining('fleets: test'))
  })

  it('fails, saying where to run, when there are no apps', async () => {
    vi.mocked(getMarinerSetup).mockResolvedValue({ projects: [], global: { fleet: null } })

    const error = await setup({ command: 'serve', mode: 'development' }).catch((reason: unknown) => reason)

    expect(error).toBeInstanceOf(CliError)
    expect((error as CliError).hint).toContain('mariner.config.ts')
    expect(spinner.clear).toHaveBeenCalled()
  })

  it('reports why the fleet config is ignored, and fleets that name missing apps', async () => {
    vi.mocked(getMarinerSetup).mockResolvedValue({
      projects: [mockProject('app1'), mockProject('tailwind-vue')],
      global: {
        fleet: { vue: { apps: ['app1', 'tailwind-veu'], mode: 'shared' } },
        fleetProblem: 'Ignoring fleet.config.json: "x.mode" must be one of: shared, isolated',
      },
    })

    await setup({ command: 'build', mode: 'production' })

    expect(ui.warn).toHaveBeenCalledWith('Ignoring fleet.config.json: "x.mode" must be one of: shared, isolated')
    expect(ui.warn).toHaveBeenCalledWith(
      'fleet.config.json: "vue.apps" lists "tailwind-veu", which is no app in this workspace, did you mean tailwind-vue?',
    )
  })

  it('discovers once per command and mode: the guided flow and the command it runs share it', async () => {
    vi.mocked(getMarinerSetup).mockResolvedValue({ projects: [mockProject('app1')], global: { fleet: null } })

    const first = await setup({ command: 'serve', mode: 'development' })
    expect(await setup({ command: 'serve', mode: 'development' })).toBe(first)
    await setup({ command: 'serve', mode: 'staging' })

    expect(getMarinerSetup).toHaveBeenCalledTimes(2)
    expect(spinner.start).toHaveBeenCalledTimes(2)
  })
})

describe('unknownFleetApps', () => {
  it('is empty when every fleet app exists', () => {
    expect(
      unknownFleetApps({
        projects: [mockProject('app1')],
        global: { fleet: { a: { apps: ['app1'], mode: 'isolated' } } },
      }),
    ).toEqual([])
  })
})
