import { describe, it, expect, vi } from 'vitest'
import { validateFleetSchema, getFleetConfig, normalizeFleetConfig, readFleetConfig, resolveFleetGroups } from './fleet'
import type { MarinerProject } from './setup'

vi.mock('node:fs/promises', () => ({
  default: { readFile: vi.fn() },
}))

import fsp from 'node:fs/promises'

const fleetFile = (config: unknown) =>
  vi.mocked(fsp.readFile).mockResolvedValue(typeof config === 'string' ? config : JSON.stringify(config))

describe('validateFleetSchema', () => {
  it('returns true for a valid legacy fleet config (string arrays)', () => {
    expect(validateFleetSchema({ main: ['app1', 'app2'], secondary: ['app3'] })).toBe(true)
  })

  it('returns true for a valid new fleet config (object entries)', () => {
    expect(
      validateFleetSchema({
        'vue-apps': { apps: ['app1', 'app2'], mode: 'shared' },
        'react-apps': { apps: ['app3'], mode: 'isolated' },
      }),
    ).toBe(true)
  })

  it('returns true for mixed legacy and new format', () => {
    expect(
      validateFleetSchema({
        legacy: ['app1'],
        modern: { apps: ['app2'], mode: 'shared' },
      }),
    ).toBe(true)
  })

  it('returns true for an empty object', () => {
    expect(validateFleetSchema({})).toBe(true)
  })

  it('returns true for fleets with empty arrays', () => {
    expect(validateFleetSchema({ main: [] })).toBe(true)
  })

  it('returns false for non-string array values', () => {
    expect(validateFleetSchema({ main: [123] } as never)).toBe(false)
  })

  it('returns false for non-array fleet values', () => {
    expect(validateFleetSchema({ main: 'not-array' } as never)).toBe(false)
  })

  it('returns false for invalid mode', () => {
    expect(validateFleetSchema({ main: { apps: ['app1'], mode: 'invalid' } } as never)).toBe(false)
  })

  it('returns false for missing mode in object entry', () => {
    expect(validateFleetSchema({ main: { apps: ['app1'] } } as never)).toBe(false)
  })

  it('returns false for missing apps in object entry', () => {
    expect(validateFleetSchema({ main: { mode: 'shared' } } as never)).toBe(false)
  })
})

describe('normalizeFleetConfig', () => {
  it('normalizes legacy string[] entries to isolated FleetEntry', () => {
    const result = normalizeFleetConfig({ main: ['app1', 'app2'] })
    expect(result).toEqual({ main: { apps: ['app1', 'app2'], mode: 'isolated' } })
  })

  it('passes through new format entries unchanged', () => {
    const entry = { apps: ['app1'], mode: 'shared' as const }
    const result = normalizeFleetConfig({ main: entry })
    expect(result).toEqual({ main: entry })
  })

  it('handles mixed formats', () => {
    const result = normalizeFleetConfig({
      legacy: ['app1'],
      modern: { apps: ['app2'], mode: 'shared' },
    })
    expect(result).toEqual({
      legacy: { apps: ['app1'], mode: 'isolated' },
      modern: { apps: ['app2'], mode: 'shared' },
    })
  })
})

describe('readFleetConfig', () => {
  it('reads fleet.config.json and normalizes it', async () => {
    fleetFile({ main: ['app1', 'app2'], vue: { apps: ['app3'], mode: 'shared' } })

    expect(await readFleetConfig()).toEqual({
      fleet: { main: { apps: ['app1', 'app2'], mode: 'isolated' }, vue: { apps: ['app3'], mode: 'shared' } },
    })
    expect(fsp.readFile).toHaveBeenCalledWith('fleet.config.json', 'utf8')
  })

  it('has no fleets and no problem without the file', async () => {
    vi.mocked(fsp.readFile).mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }))

    expect(await readFleetConfig()).toEqual({ fleet: null })
  })

  it('names the file when it is not valid JSON', async () => {
    fleetFile('{ "main": [')

    const { fleet, problem } = await readFleetConfig()
    expect(fleet).toBeNull()
    expect(problem).toMatch(/^Ignoring fleet\.config\.json: it is not valid JSON \(.+\)$/)
  })

  it('names the fleet and key that are wrong, for the shape the fleet has', async () => {
    const problem = async (config: unknown) => {
      fleetFile(config)
      return (await readFleetConfig()).problem
    }

    expect(await problem({ main: { apps: ['app1'], mode: 'shard' } })).toBe(
      'Ignoring fleet.config.json: "main.mode" must be one of: shared, isolated',
    )
    expect(await problem({ main: { apps: ['app1'] } })).toBe('Ignoring fleet.config.json: "main" needs "mode"')
    expect(await problem({ main: { apps: ['app1'], mode: 'shared', extra: 1 } })).toBe(
      'Ignoring fleet.config.json: "main" has an unknown key "extra"',
    )
    expect(await problem({ main: ['app1', 2] })).toBe('Ignoring fleet.config.json: "main.1" must be string')
    expect(await problem({ main: 'app1' })).toBe(
      'Ignoring fleet.config.json: "main" must be a list of app names, or { "apps": [...], "mode": "shared" | "isolated" }',
    )
    expect(await problem(['app1'])).toBe(
      'Ignoring fleet.config.json: it must be an object of fleets, each a list of app names, or { "apps": [...], "mode": "shared" | "isolated" }',
    )
  })
})

describe('getFleetConfig', () => {
  it('returns the normalized fleets', async () => {
    fleetFile({ main: { apps: ['app1'], mode: 'shared' } })

    expect(await getFleetConfig()).toEqual({ main: { apps: ['app1'], mode: 'shared' } })
  })

  it('returns null without a fleet config', async () => {
    vi.mocked(fsp.readFile).mockRejectedValue(new Error('ENOENT'))

    expect(await getFleetConfig()).toBeNull()
  })

  it('warns and returns null when the fleet config is invalid', async () => {
    fleetFile({ main: 'not-array' })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    expect(await getFleetConfig()).toBeNull()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Ignoring fleet.config.json: "main" must be'))
    warn.mockRestore()
  })
})

describe('resolveFleetGroups', () => {
  const project = (name: string) => ({ mariner: name, root: `/projects/${name}` }) as MarinerProject
  const fleets = {
    vue: { apps: ['app1', 'app2'], mode: 'shared' as const },
    react: { apps: ['app3'], mode: 'isolated' as const },
  }

  it('puts every app in an isolated group of its own without a fleet config', () => {
    const groups = resolveFleetGroups(null, [project('app1'), project('app2')])

    expect(groups).toEqual([
      { name: 'app1', mode: 'isolated', projects: [project('app1')] },
      { name: 'app2', mode: 'isolated', projects: [project('app2')] },
    ])
  })

  it("groups the named fleet's apps with its mode, and isolates the rest", () => {
    const groups = resolveFleetGroups(fleets, [project('app1'), project('app2'), project('app3')], 'vue')

    expect(groups).toEqual([
      { name: 'vue', mode: 'shared', projects: [project('app1'), project('app2')] },
      { name: 'app3', mode: 'isolated', projects: [project('app3')] },
    ])
  })

  it('groups by every fleet when none is named, each app once', () => {
    const groups = resolveFleetGroups({ ...fleets, again: { apps: ['app1'], mode: 'shared' } }, [
      project('app1'),
      project('app3'),
      project('app4'),
    ])

    expect(groups.map((group) => [group.name, group.projects.map((p) => p.mariner)])).toEqual([
      ['vue', ['app1']],
      ['react', ['app3']],
      ['app4', ['app4']],
    ])
  })

  it('skips fleets without a selected app', () => {
    expect(resolveFleetGroups(fleets, [project('app3')], 'vue')).toEqual([
      { name: 'app3', mode: 'isolated', projects: [project('app3')] },
    ])
  })
})
