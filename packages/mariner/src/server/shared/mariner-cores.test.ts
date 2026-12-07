import { describe, expect, it } from 'vitest'
import { CORE_SUBPATHS, installedCores, isCoreSpecifier, MARINER_FE, withCompanions } from './mariner-cores'

describe("mariner-fe's cores", () => {
  it('are Lighthouse and Helm; any other path of mariner-fe stays bundled', () => {
    expect(MARINER_FE).toBe('mariner-fe')
    expect(CORE_SUBPATHS).toEqual(['lighthouse', 'helm'])
    expect(isCoreSpecifier('mariner-fe/lighthouse')).toBe(true)
    expect(isCoreSpecifier('mariner-fe/helm')).toBe(true)
    expect(isCoreSpecifier('mariner-fe/helm/vue')).toBe(false)
    expect(isCoreSpecifier('mariner-fe')).toBe(false)
  })

  it("withCompanions: a build of Helm comes with Lighthouse's entry, the one module both load", () => {
    expect(withCompanions('mariner-fe', ['mariner-fe/helm'])).toEqual(['mariner-fe/helm', 'mariner-fe/lighthouse'])
    expect(withCompanions('mariner-fe', ['mariner-fe/lighthouse', 'mariner-fe/helm'])).toEqual([
      'mariner-fe/lighthouse',
      'mariner-fe/helm',
    ])
    expect(withCompanions('mariner-fe', ['mariner-fe/lighthouse'])).toEqual(['mariner-fe/lighthouse'])
    expect(withCompanions('vue', ['vue'])).toEqual(['vue'])
  })

  it('installedCores: the cores an installed mariner-fe exports, what sail dev builds together', () => {
    const exports = { './lighthouse': './lighthouse.mjs', './helm': './helm.mjs', './navigator': './navigator.mjs' }
    expect(installedCores({ exports })).toEqual(['mariner-fe/lighthouse', 'mariner-fe/helm'])
    expect(installedCores({ exports: { './lighthouse': './lighthouse.mjs' } })).toEqual(['mariner-fe/lighthouse'])
    expect(installedCores({ exports: './index.mjs' })).toEqual([])
    expect(installedCores({})).toEqual([])
  })
})
