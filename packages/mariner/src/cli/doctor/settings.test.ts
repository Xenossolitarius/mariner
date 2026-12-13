import { describe, it, expect } from 'vitest'
import { program } from 'commander'
import '../commands'
import type { FleetUserConfig } from '../../config/fleet'
import { settingsInUse } from './settings'

const inUse = (config?: FleetUserConfig, env: NodeJS.ProcessEnv = {}) =>
  settingsInUse(program.commands, { config }, env)

describe('settingsInUse', () => {
  it('lists what the file sets, the keys at the top once', () => {
    expect(
      inUse({ rootBase: 'mfe', dev: { rootBase: '', port: 3100, types: false }, serve: { workers: 'auto' } }),
    ).toEqual({
      lines: ['rootBase: mfe', 'dev.rootBase: ', 'dev.port: 3100', 'dev.types: false', 'serve.workers: auto'],
      fromFile: 5,
      fromEnv: 0,
    })
  })

  it('names a variable that wins over it, and the variables set for the rest, never a secret', () => {
    expect(
      inUse(
        { rootBase: 'mfe', dev: { port: 3100, ssr: true } },
        { SAIL_PORT: '4000', SAIL_SSR: '0', SAIL_MODE: 'staging', SAIL_RENDER_SECRET: 'hush' },
      ),
    ).toEqual({
      lines: [
        'rootBase: mfe',
        'dev.port: 4000 (SAIL_PORT; the file says 3100)',
        'dev.ssr: 0 (SAIL_SSR; the file says true)',
        'SAIL_MODE: staging',
        'SAIL_RENDER_SECRET is set',
      ],
      fromFile: 1,
      fromEnv: 4,
    })
  })

  it("leaves a URL's password out", () => {
    expect(inUse({ serve: { cacheStore: 'redis://user:pw@host:6379' } }).lines).toEqual([
      'serve.cacheStore: redis://…@host:6379',
    ])
  })

  it('says what the defaults give, and whom', () => {
    expect(
      inUse({
        defaults: { shared: ['vue'], plugins: () => [] },
        fleets: { web: { apps: ['a', 'b'], defaults: { define: {} } }, docs: ['c'], bare: { apps: [] } },
      }).lines,
    ).toEqual(['defaults of every app: shared, plugins', 'defaults of web (a, b): define'])
  })

  it('is empty without a file or a variable', () => {
    expect(inUse()).toEqual({ lines: [], fromFile: 0, fromEnv: 0 })
  })
})
