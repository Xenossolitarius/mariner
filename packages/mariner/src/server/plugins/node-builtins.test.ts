import vm from 'node:vm'
import { describe, it, expect } from 'vitest'
import { nodeBuiltinName, nodeBuiltins } from './node-builtins'

const plugin = nodeBuiltins() as unknown as {
  resolveId: (id: string, importer: string | undefined, options: { kind: string }) => unknown
  load: (id: string) => string | undefined
}
const resolve = (id: string, kind = 'import-statement') => plugin.resolveId(id, '/app/cargo.js', { kind })

describe('nodeBuiltinName', () => {
  it('is the full name, for either spelling', () => {
    expect(nodeBuiltinName('fs')).toBe('node:fs')
    expect(nodeBuiltinName('fs/promises')).toBe('node:fs/promises')
    expect(nodeBuiltinName('node:sqlite')).toBe('node:sqlite')
  })

  it('is none for a package, the names Bun has its own for included', () => {
    for (const id of ['vue', './fs', 'sqlite', 'bun', 'bun:sqlite', 'ws', 'undici', 'buffer/']) {
      expect(nodeBuiltinName(id), id).toBeUndefined()
    }
  })
})

describe('nodeBuiltins', () => {
  it('leaves an import out of the bundle, by its full name', () => {
    expect(resolve('fs')).toEqual({ id: 'node:fs', external: true })
    expect(resolve('node:net', 'dynamic-import')).toEqual({ id: 'node:net', external: true })
    expect(resolve('vue')).toBeUndefined()
  })

  it('makes a require a module that asks the runtime when it is required', () => {
    const id = resolve('events', 'require-call') as string
    expect(id).toBe(resolve('node:events', 'require-call'))
    expect(resolve(id)).toBe(id)

    const required = (process: unknown) => {
      const module = { exports: {} }
      vm.runInNewContext(plugin.load(id)!, { module, process })
      return module.exports
    }
    const events = class {}
    expect(required({ getBuiltinModule: (name: string) => (name === 'node:events' ? events : undefined) })).toBe(events)
    expect(() => required({ getBuiltinModule: () => undefined })).toThrow(
      expect.objectContaining({ code: 'MODULE_NOT_FOUND', message: "Cannot find module 'node:events'" }),
    )
    expect(plugin.load('/app/cargo.js')).toBeUndefined()
  })
})
