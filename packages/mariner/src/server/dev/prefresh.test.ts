import { describe, expect, it } from 'vitest'
import { PREFRESH_GLOBAL, prefreshGlobal, scopedPrefresh } from './prefresh'

type Transform = { filter: { code: string }; handler: (code: string) => { code: string } }

const transformOf = (key: string) => scopedPrefresh(key).transform as unknown as Transform

describe('scopedPrefresh', () => {
  it('names a global per dev server, an identifier for any app or fleet name', () => {
    expect(prefreshGlobal('glow')).toBe('__PREFRESH__glow')
    expect(prefreshGlobal('vue-shop')).toBe('__PREFRESH__vue$2dshop')
    expect(prefreshGlobal('_fleet/ssr')).toBe('__PREFRESH___fleet$2fssr')
    // Two names that differ by a character no identifier takes stay apart
    expect(prefreshGlobal('a-b')).not.toBe(prefreshGlobal('a_b'))
    expect(prefreshGlobal('vue-shop')).toMatch(/^[\w$]+$/)
  })

  it("rewrites the core's, the utils' and a refreshed module's global, only in the browser's graph", () => {
    const plugin = scopedPrefresh('glow')
    expect(plugin.apply).toBe('serve')
    expect(plugin.enforce).toBe('post')
    const applies = plugin.applyToEnvironment as (environment: { config: { consumer: string } }) => boolean
    expect(applies({ config: { consumer: 'client' } })).toBe(true)
    expect(applies({ config: { consumer: 'server' } })).toBe(false)

    const transform = transformOf('glow')
    expect(transform.filter.code).toBe(PREFRESH_GLOBAL)
    // @prefresh/core's constants, @prefresh/utils, and what prefresh's plugin adds to a component's module
    expect(transform.handler("export const NAMESPACE = '__PREFRESH__';").code).toBe(
      "export const NAMESPACE = '__PREFRESH__glow';",
    )
    expect(transform.handler('const pending = [...self.__PREFRESH__.getPendingUpdates()]').code).toBe(
      'const pending = [...self.__PREFRESH__glow.getPendingUpdates()]',
    )
    expect(transform.handler('self.__PREFRESH__.register(type, id); status = self.__PREFRESH__.sign(type)').code).toBe(
      'self.__PREFRESH__glow.register(type, id); status = self.__PREFRESH__glow.sign(type)',
    )
  })
})
