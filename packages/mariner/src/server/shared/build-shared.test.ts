import { describe, expect, it } from 'vitest'
import type { ResolvedConfig } from 'vite'
import { coreDevelopment, coreEntryImports } from './build-shared'

type ResolveHook = {
  filter: { id: RegExp }
  handler: (source: string, importer: string | undefined) => string | null
}

/**
 * What mariner-fe's shared build resolves `source` (imported by `importer`) to: the entry's module, or null (as
 * usual)
 */
const resolve = (source: string, importer?: string) => {
  const hook = coreEntryImports(['mariner-fe/lighthouse', 'mariner-fe/helm']).resolveId as unknown as ResolveHook
  return hook.filter.id.test(source) ? hook.handler(source, importer) : null
}

describe('coreEntryImports', () => {
  it("Helm's bare mariner-fe/lighthouse is Lighthouse's entry module: its code in the entry's chunk, not a chunk it re-exports", () => {
    const helm = '/repo/node_modules/mariner-fe/dist/helm/index.mjs'
    expect(resolve('mariner-fe/lighthouse', helm)).toBe('\0mariner-shared-entry:mariner-fe/lighthouse')
    expect(resolve('mariner-fe/helm', '/repo/node_modules/mariner-fe/dist/helm/vue.mjs')).toBe(
      '\0mariner-shared-entry:mariner-fe/helm',
    )
  })

  it("leaves the entries' own resolutions alone: the entry module and the helper importer reach the package's module", () => {
    expect(resolve('mariner-fe/lighthouse', '\0mariner-shared-entry:mariner-fe/lighthouse')).toBeNull()
    expect(resolve('mariner-fe/lighthouse', '/repo/node_modules/mariner-fe/__mariner_shared__.js')).toBeNull()
    expect(resolve('mariner-fe/lighthouse')).toBeNull()
  })

  it('takes only the build’s entries, by their exact specifier', () => {
    const helm = '/repo/node_modules/mariner-fe/dist/helm/index.mjs'
    expect(resolve('mariner-fe/lighthouse/vue', helm)).toBeNull()
    expect(resolve('mariner-fe', helm)).toBeNull()
    expect(resolve('vue', helm)).toBeNull()
  })
})

describe('coreDevelopment', () => {
  type Hooks = {
    configResolved: (config: Pick<ResolvedConfig, 'isProduction'>) => void
    transform: { filter: { code: RegExp }; handler: (code: string) => { code: string } }
  }
  const source = "const DEV = typeof __MARINER_DEV__ === 'boolean' ? __MARINER_DEV__ : true"

  it.each([
    [true, "const DEV = typeof false === 'boolean' ? false : true"],
    [false, "const DEV = typeof true === 'boolean' ? true : true"],
  ])("writes whether the build is a development one into the cores (Vite's isProduction: %s)", (isProduction, code) => {
    const { configResolved, transform } = coreDevelopment() as unknown as Hooks
    configResolved({ isProduction })
    expect(transform.filter.code.test(source)).toBe(true)
    expect(transform.handler(source).code).toBe(code)
    expect(transform.filter.code.test('const a = process.env.NODE_ENV')).toBe(false)
  })
})
