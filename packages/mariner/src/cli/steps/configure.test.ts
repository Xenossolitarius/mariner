import { describe, it, expect, vi, beforeEach } from 'vitest'
import { configure } from './configure'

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
    const env = { command: 'serve', mode: 'development' } as const
    const selection = { navigator: 'app1' }

    vi.mocked(setup).mockResolvedValue(setupData as never)
    vi.mocked(select).mockResolvedValue({ projects: selectedProjects } as never)

    const result = await configure(env, selection)

    expect(mode).toHaveBeenCalledWith('development')
    expect(setup).toHaveBeenCalledWith(env)
    expect(select).toHaveBeenCalledWith(setupData, selection)
    expect(result).toEqual({ setup: setupData, projects: selectedProjects, fleetGroups: undefined })
  })

  it('groups the selected apps by the selected fleet, picked by name or interactively', async () => {
    const apps = ['app1', 'app2', 'app3'].map((name) => ({ mariner: name, root: `/${name}` }))
    const fleet = { vue: { apps: ['app1', 'app2'], mode: 'shared' } }
    vi.mocked(setup).mockResolvedValue({ projects: apps, global: { fleet } } as never)
    vi.mocked(select).mockResolvedValue({ projects: apps, fleet: 'vue' } as never)

    const result = await configure({ command: 'serve', mode: 'development' }, { fleet: true })

    expect(result.fleetGroups).toEqual([
      { name: 'vue', mode: 'shared', projects: [apps[0], apps[1]] },
      { name: 'app3', mode: 'isolated', projects: [apps[2]] },
    ])
  })
})
