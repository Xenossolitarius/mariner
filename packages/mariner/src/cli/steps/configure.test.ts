import { describe, it, expect, vi, beforeEach } from 'vitest'
import { configure } from './configure'
import { Session } from '../prompt/session'

vi.mock('./mode', () => ({
  mode: vi.fn(),
}))

vi.mock('./setup', () => ({
  setup: vi.fn(),
}))

vi.mock('./select', () => ({
  select: vi.fn(),
}))

import { mode } from './mode'
import { setup } from './setup'
import { select } from './select'

beforeEach(() => {
  vi.clearAllMocks()
})

describe('configure', () => {
  it('calls mode, setup and select in order, and returns the selected apps', async () => {
    const setupData = { projects: [{ mariner: 'app1' }], global: { fleet: null } }
    const selectedProjects = [{ mariner: 'app1' }]
    const env = { command: 'serve', mode: 'staging' } as const
    const selection = { navigator: ['app1'], mode: 'staging' }
    const session = new Session('dev', { interactive: false })

    vi.mocked(setup).mockResolvedValue(setupData as never)
    vi.mocked(select).mockResolvedValue({ projects: selectedProjects } as never)

    const result = await configure(env, selection, session)

    expect(mode).toHaveBeenCalledWith('staging')
    expect(setup).toHaveBeenCalledWith(env)
    expect(select).toHaveBeenCalledWith(setupData, selection, session)
    expect(result).toEqual({ setup: setupData, projects: selectedProjects, fleetGroups: undefined })
  })

  it('names the mode only when one was asked for', async () => {
    vi.mocked(setup).mockResolvedValue({ projects: [], global: { fleet: null } } as never)
    vi.mocked(select).mockResolvedValue({ projects: [] } as never)

    await configure({ command: 'serve', mode: 'development' }, {}, new Session('dev', { interactive: false }))

    expect(mode).toHaveBeenCalledWith(undefined)
  })

  it('groups the selected apps by the selected fleet, picked by name or interactively', async () => {
    const apps = ['app1', 'app2', 'app3'].map((name) => ({ mariner: name, root: `/${name}` }))
    const fleet = { vue: { apps: ['app1', 'app2'], mode: 'shared' } }
    vi.mocked(setup).mockResolvedValue({ projects: apps, global: { fleet } } as never)
    vi.mocked(select).mockResolvedValue({ projects: apps, fleet: 'vue' } as never)

    const result = await configure(
      { command: 'serve', mode: 'development' },
      { fleet: true },
      new Session('dev', { interactive: false }),
    )

    expect(result.fleetGroups).toEqual([
      { name: 'vue', mode: 'shared', projects: [apps[0], apps[1]] },
      { name: 'app3', mode: 'isolated', projects: [apps[2]] },
    ])
  })
})
