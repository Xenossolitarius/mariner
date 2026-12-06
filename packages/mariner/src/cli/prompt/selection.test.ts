import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@clack/prompts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@clack/prompts')>()),
  select: vi.fn(),
  autocompleteMultiselect: vi.fn(),
}))

import * as clack from '@clack/prompts'
import type { MarinerOptions, MarinerProject } from '../../setup'
import { askSelection, fleetApps, rememberedSelection, runnableNames, selectedApps, selectionFlags } from './selection'
import { Session } from './session'

const project = (name: string, isValid = true) =>
  ({ mariner: name, isValid, root: `${process.cwd()}/apps/${name}` }) as MarinerProject

const setup: MarinerOptions = {
  projects: [project('app2'), project('app1'), project('shared'), project('broken', false)],
  global: {
    fleet: {
      vue: { apps: ['app1', 'shared', 'gone'], mode: 'shared' },
      test: { apps: ['app1', 'app2'], mode: 'isolated' },
    },
  },
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('selection helpers', () => {
  it('runnableNames: apps with a navigator, sorted', () => {
    expect(runnableNames(setup.projects)).toEqual(['app1', 'app2', 'shared'])
  })

  it("fleetApps: the fleet's runnable apps", () => {
    expect(fleetApps(setup, 'vue')).toEqual(['app1', 'shared'])
  })

  it('selectedApps: what flags stand for, every app without any', () => {
    expect(selectedApps(setup, {})).toEqual(['app1', 'app2', 'shared'])
    expect(selectedApps(setup, { all: true })).toEqual(['app1', 'app2', 'shared'])
    expect(selectedApps(setup, { fleet: 'test' })).toEqual(['app1', 'app2'])
    expect(selectedApps(setup, { navigator: ['shared', 'gone'] })).toEqual(['shared'])
  })

  it('selectionFlags: --fleet for its apps, --all for every app, --navigator otherwise', () => {
    expect(selectionFlags(setup, ['shared', 'app1'], 'vue')).toEqual({ fleet: 'vue' })
    expect(selectionFlags(setup, ['app1', 'app2', 'shared'])).toEqual({ all: true })
    expect(selectionFlags(setup, ['app1', 'app2', 'shared'], 'vue')).toEqual({ all: true, fleet: 'vue' })
    expect(selectionFlags(setup, ['app2'])).toEqual({ navigator: ['app2'] })
    expect(selectionFlags(setup, ['app2'], 'vue')).toEqual({ fleet: 'vue', navigator: ['app2'] })
  })

  it('rememberedSelection: keeps what is still valid', () => {
    expect(rememberedSelection(setup, { fleet: 'vue', navigator: ['app1', 'gone'], port: 3000 })).toEqual({
      fleet: 'vue',
      navigator: ['app1'],
    })
    expect(rememberedSelection(setup, { fleet: 'nope', navigator: ['gone'], all: true })).toEqual({ all: true })
    expect(rememberedSelection(setup, {})).toEqual({})
  })
})

describe('askSelection', () => {
  it('asks the fleet, then the apps with its apps preselected, and records the flags', async () => {
    vi.mocked(clack.select).mockResolvedValue('vue')
    vi.mocked(clack.autocompleteMultiselect).mockResolvedValue(['app1', 'shared'])
    const session = new Session('dev', { interactive: true })

    expect(await askSelection(session, setup)).toEqual({ fleet: 'vue' })

    const fleetPrompt = vi.mocked(clack.select).mock.calls[0][0]
    expect(fleetPrompt.options.map((option) => option.value)).toEqual(['vue', 'test', ''])
    expect(fleetPrompt.initialValue).toBe('') // "No fleet" without a remembered one
    const appsPrompt = vi.mocked(clack.autocompleteMultiselect).mock.calls[0][0]
    expect(appsPrompt.initialValues).toEqual(['app1', 'shared'])
    expect(appsPrompt.required).toBe(true)
    // Apps without a navigator are listed last, disabled; each app's hint names its fleets
    const appOptions = appsPrompt.options as { value: unknown; hint?: string; disabled?: boolean }[]
    expect(appOptions.map((option) => [option.value, !!option.disabled])).toEqual([
      ['app1', false],
      ['app2', false],
      ['shared', false],
      ['broken', true],
    ])
    expect(appOptions[0].hint).toContain('vue, test')
    expect(session.answers).toEqual({ fleet: 'vue', all: undefined, navigator: undefined })
  })

  it('preselects the remembered selection: its fleet and its apps', async () => {
    vi.mocked(clack.select).mockResolvedValue('vue')
    vi.mocked(clack.autocompleteMultiselect).mockResolvedValue(['app1'])

    const flags = await askSelection(new Session('dev', { interactive: true }), setup, {
      fleet: 'vue',
      navigator: ['app1'],
    })

    expect(vi.mocked(clack.select).mock.calls[0][0].initialValue).toBe('vue')
    expect(vi.mocked(clack.autocompleteMultiselect).mock.calls[0][0].initialValues).toEqual(['app1'])
    expect(flags).toEqual({ fleet: 'vue', navigator: ['app1'] })
  })

  it('"No fleet" and every app is --all', async () => {
    vi.mocked(clack.select).mockResolvedValue('')
    vi.mocked(clack.autocompleteMultiselect).mockResolvedValue(['app1', 'app2', 'shared'])
    expect(await askSelection(new Session('dev', { interactive: true }), setup)).toEqual({ all: true })
  })

  it('asks only the apps without a fleet config', async () => {
    vi.mocked(clack.autocompleteMultiselect).mockResolvedValue(['app2'])
    const flags = await askSelection(new Session('dev', { interactive: true }), { ...setup, global: { fleet: null } })
    expect(clack.select).not.toHaveBeenCalled()
    expect(flags).toEqual({ navigator: ['app2'] })
  })
})
