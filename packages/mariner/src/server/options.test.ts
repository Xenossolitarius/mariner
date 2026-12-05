import { describe, it, expect } from 'vitest'
import { groupsOf, navigatorNames, type ServerOptions } from './options'
import type { MarinerProject } from '../setup'

const project = (mariner: string) => ({ mariner, root: `/${mariner}` }) as MarinerProject

const options = (
  projects: MarinerProject[],
  fleetGroups?: ServerOptions['fleetGroups'],
  workspace = projects,
): ServerOptions => ({
  setup: { projects: workspace, global: { fleet: null } },
  projects,
  env: { command: 'serve', mode: 'development' },
  fleetGroups,
})

describe('groupsOf', () => {
  it('gives every selected app an isolated group of its own without fleet groups', () => {
    expect(groupsOf(options([project('app1'), project('app2')]))).toEqual([
      { name: 'app1', mode: 'isolated', projects: [project('app1')] },
      { name: 'app2', mode: 'isolated', projects: [project('app2')] },
    ])
  })

  it('returns the fleet groups when there are some', () => {
    const fleetGroups = [{ name: 'vue', mode: 'shared' as const, projects: [project('app1'), project('app2')] }]
    expect(groupsOf(options([project('app1'), project('app2')], fleetGroups))).toBe(fleetGroups)
  })
})

describe('navigatorNames', () => {
  it('names every app of the workspace, so apps outside the selection still resolve (--navigator app1)', () => {
    const workspace = [project('shared'), project('app1'), project('app2')]
    expect(navigatorNames(options([project('app1')], undefined, workspace))).toEqual(['app1', 'app2', 'shared'])
  })

  it('names each app once, sorted', () => {
    const selected = [project('b'), project('a')]
    expect(navigatorNames(options(selected, undefined, [project('a'), project('b')]))).toEqual(['a', 'b'])
  })
})
