import { describe, expect, it } from 'vitest'
import { type AppVersion, compareImports, deployedOver, exportWarnings, versionName } from './compare'

const version = (app: string, exports: string[], imports?: AppVersion['imports'], extra: Partial<AppVersion> = {}) =>
  ({ app, version: 'live', origin: 'dist', exports, ...(imports && { imports }), ...extra }) as AppVersion

describe('compareImports', () => {
  it('passes when every name imported is exported; * and side-effect imports need the app only', () => {
    const report = compareImports([
      version('shared', ['pinia', 'useCounter'], {}),
      version('app1', ['navigator'], { shared: ['pinia', 'useCounter'] }),
      version('app2', ['navigator'], { shared: ['*'], app1: [] }),
    ])
    expect(report).toMatchObject({ version: 1, ok: true, checked: 3, problems: [], unknown: [], unrecorded: [] })
  })

  it('reports the names a provider does not export, against every version of it (the canary too)', () => {
    const report = compareImports([
      version('shared', ['pinia', 'useCounter']),
      version('shared', ['pinia'], {}, { version: 'canary pr-7' }),
      version('app1', ['navigator'], { shared: ['pinia', 'useCounter', 'gone'] }),
    ])
    expect(report.ok).toBe(false)
    expect(report.problems).toEqual([
      {
        consumer: 'app1',
        consumerVersion: 'live',
        consumerOrigin: 'dist',
        provider: 'shared',
        providerVersion: 'live',
        providerOrigin: 'dist',
        missing: ['gone'],
      },
      expect.objectContaining({ providerVersion: 'canary pr-7', missing: ['useCounter', 'gone'] }),
    ])
  })

  it('lists apps no version here has, and versions that record no imports (built before)', () => {
    const report = compareImports([version('app1', ['navigator'], { elsewhere: ['x'] }), version('old', ['navigator'])])
    expect(report.ok).toBe(true)
    expect(report.unknown).toEqual([{ consumer: 'app1', version: 'live', provider: 'elsewhere' }])
    expect(report.unrecorded).toEqual([{ app: 'old', version: 'live', origin: 'dist' }])
  })

  it('compares the dist dir with what is deployed both ways, never two deployed versions', () => {
    const deployed = [
      version('shared', ['pinia', 'useCounter'], {}, { origin: 'deployed' }),
      version('app2', ['navigator'], { shared: ['useCounter'] }, { origin: 'deployed' }),
      version('app3', ['navigator'], { app2: ['missing'] }, { origin: 'deployed' }),
    ]
    // The dist dir has a new shared without useCounter, and app1 importing what deployed app2 lacks
    const dist = [version('shared', ['pinia']), version('app1', ['navigator'], { app2: ['helper'] })]
    const report = compareImports(deployedOver(dist, deployed))

    expect(report.apps.map(({ app, origin }) => `${app}:${origin}`)).toEqual([
      'shared:dist',
      'app1:dist',
      'app2:deployed',
      'app3:deployed',
    ])
    expect(
      report.problems.map((problem) => `${problem.consumer}→${problem.provider}: ${problem.missing.join(', ')}`),
    ).toEqual(['app1→app2: helper', 'app2→shared: useCounter'])
  })
})

describe('build warnings', () => {
  const report = compareImports([
    version('shared', ['pinia']),
    version('app1', ['navigator'], { shared: ['useCounter'] }),
    version('app1', ['navigator'], { shared: ['gone'] }, { version: 'canary pr-1' }),
  ])

  it("are the provider's when it was built, else the importer's (its live version)", () => {
    expect(exportWarnings(report, new Set(['shared']))).toEqual([
      {
        app: 'shared',
        warning: { code: 'breaking-export', message: 'no longer exports useCounter, which app1 imports (sail check)' },
      },
      {
        app: 'shared',
        warning: {
          code: 'breaking-export',
          message: 'no longer exports gone, which app1 (canary pr-1) imports (sail check)',
        },
      },
    ])
    expect(exportWarnings(report, new Set(['app1']))).toEqual([
      {
        app: 'app1',
        warning: {
          code: 'breaking-export',
          message: 'imports useCounter from navigator:shared, which shared does not export (sail check)',
        },
      },
    ])
    expect(exportWarnings(report, new Set(['other']))).toEqual([])
  })

  it('name a version by what it is', () => {
    expect(versionName('app1', 'live', 'dist')).toBe('app1')
    expect(versionName('app1', 'canary pr-1', 'dist')).toBe('app1 (canary pr-1)')
    expect(versionName('app1', 'live', 'deployed')).toBe('app1 (deployed)')
  })
})
