import { describe, it, expect, vi } from 'vitest'
import { normalizeMode, loadMarinerConfigFile, loadMarinerEnv } from './utils'

vi.mock('vite', async () => {
  const actual = await vi.importActual<typeof import('vite')>('vite')
  return {
    ...actual,
    loadConfigFromFile: vi.fn().mockResolvedValue({ path: '/root/mariner.config', config: {}, dependencies: [] }),
    loadEnv: vi.fn().mockReturnValue({ MARINER_MODE: 'test' }),
  }
})

import { loadConfigFromFile, loadEnv } from 'vite'

// The folders below do not exist: their package.json is one of ES modules, so Vite's loader is asked
vi.mock('node:fs', () => ({
  default: { existsSync: () => true, readFileSync: () => '{ "type": "module" }' },
}))

vi.mock('./workspace', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./workspace')>()),
  readWorkspace: vi.fn(async () => ({ fleet: null })),
}))
import { readWorkspace } from './workspace'

describe('normalizeMode', () => {
  it('returns the explicit mode when provided', () => {
    expect(normalizeMode({ command: 'serve', mode: 'staging' })).toBe('staging')
  })

  it('defaults to development for serve command', () => {
    expect(normalizeMode({ command: 'serve' } as never)).toBe('development')
  })

  it('defaults to production for build command', () => {
    expect(normalizeMode({ command: 'build' } as never)).toBe('production')
  })

  it('returns explicit mode even for build command', () => {
    expect(normalizeMode({ command: 'build', mode: 'test' })).toBe('test')
  })
})

describe('loadMarinerConfigFile', () => {
  it('calls loadConfigFromFile with the correct arguments', async () => {
    const config = { command: 'serve' as const, mode: 'development' }

    await loadMarinerConfigFile(config, '/my/project')

    expect(loadConfigFromFile).toHaveBeenCalledWith(config, '/my/project/mariner.config', '/my/project', undefined)
  })

  it("passes a log level: 'silent' leaves a failure to the caller", async () => {
    const config = { command: 'serve' as const, mode: 'development' }

    await loadMarinerConfigFile(config, '/my/project', 'silent')

    expect(loadConfigFromFile).toHaveBeenCalledWith(config, '/my/project/mariner.config', '/my/project', 'silent')
  })

  it('returns the result from loadConfigFromFile', async () => {
    const result = await loadMarinerConfigFile({ command: 'serve', mode: 'development' }, '/root')

    expect(result).toEqual({ path: '/root/mariner.config', config: {}, dependencies: [] })
  })

  it("gives the app the fleet config's defaults, the workspace's and its fleet's, under its own config", async () => {
    vi.mocked(readWorkspace).mockResolvedValueOnce({
      fleet: {},
      config: {
        defaults: { shared: ['vue'], define: { A: '1', B: '1' } },
        fleets: { web: { apps: ['shop'], defaults: { define: { B: '2', C: '2' } } } },
      },
    })
    const own = { mariner: 'shop', define: { C: '3' } }
    vi.mocked(loadConfigFromFile).mockResolvedValueOnce({ path: '/p', config: own as never, dependencies: [] })

    expect(await loadMarinerConfigFile({ command: 'serve', mode: 'development' }, '/root')).toEqual({
      path: '/p',
      config: { mariner: 'shop', shared: ['vue'], define: { A: '1', B: '2', C: '3' } },
      dependencies: [],
      own,
    })
  })

  it('throws with a fleet config no command can run with', async () => {
    vi.mocked(readWorkspace).mockResolvedValueOnce({ fleet: null, problem: 'fleet.config.ts: "prot"', stops: true })

    await expect(loadMarinerConfigFile({ command: 'serve', mode: 'development' }, '/root')).rejects.toThrow(
      'fleet.config.ts: "prot"',
    )
  })
})

describe('loadMarinerEnv', () => {
  it('calls loadEnv with MARINER_ prefix', () => {
    loadMarinerEnv('development', '/my/project')

    expect(loadEnv).toHaveBeenCalledWith('development', '/my/project', 'MARINER_')
  })

  it('returns the result from loadEnv', () => {
    const result = loadMarinerEnv('development', '/root')

    expect(result).toEqual({ MARINER_MODE: 'test' })
  })
})
