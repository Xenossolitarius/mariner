import { describe, expect, it } from 'vitest'
import {
  type AppVersion,
  compareImports,
  deployedOver,
  exportWarnings,
  isReleaseVersion,
  typeWarnings,
  versionName,
  withTypes,
} from './compare'
import type { TypeCheckReport, TypeProblem } from './types'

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

describe('releases only an override runs (--all-releases)', () => {
  it('are compared with the live and canary versions of the others, never with each other', () => {
    const report = compareImports([
      version('shared', ['pinia']),
      version('shared', ['old'], {}, { version: 'release v1' }),
      version('app1', ['navigator'], { shared: ['pinia'] }),
      version('app1', ['navigator'], { shared: ['old'] }, { version: 'release v0' }),
    ])
    // app1 → shared, app1 → shared v1, app1 v0 → shared; not app1 v0 → shared v1
    expect(report.checked).toBe(3)
    expect(report.problems.map((p) => `${p.consumerVersion}→${p.providerVersion}: ${p.missing.join(', ')}`)).toEqual([
      'live→release v1: pinia',
      'release v0→live: old',
    ])
    expect([isReleaseVersion('release v1'), isReleaseVersion('canary v1'), isReleaseVersion('live')]).toEqual([
      true,
      false,
      false,
    ])
  })
})

describe('with types (--types)', () => {
  const problem: TypeProblem = {
    consumer: 'app1',
    consumerVersion: 'live',
    consumerOrigin: 'dist',
    provider: 'shared',
    providerVersion: 'live',
    providerOrigin: 'dist',
    name: 'useCounter',
    message: "Type 'string' is not assignable to type 'number'.\n  more",
  }
  const types = (problems: TypeProblem[]): TypeCheckReport => ({
    typescript: '7.0.2',
    checked: 1,
    names: 1,
    problems,
    skipped: [],
  })

  it('a type problem makes the report not ok', () => {
    const report = compareImports([version('shared', ['useCounter']), version('app1', [], { shared: ['useCounter'] })])
    expect(withTypes(report, types([])).ok).toBe(true)
    expect(withTypes(report, types([problem]))).toMatchObject({
      ok: false,
      problems: [],
      types: { problems: [problem] },
    })
  })

  it("breaking-type warnings: the provider's when it was built, else the importer's, with TypeScript's first line", () => {
    expect(typeWarnings(types([problem]), new Set(['shared']))).toEqual([
      {
        app: 'shared',
        warning: {
          code: 'breaking-type',
          message:
            "changed the type of useCounter, which app1 imports (sail check --types): Type 'string' is not assignable to type 'number'.",
        },
      },
    ])
    expect(typeWarnings(types([{ ...problem, name: 'navigator', props: true }]), new Set(['app1']))).toEqual([
      {
        app: 'app1',
        warning: {
          code: 'breaking-type',
          message:
            "imports navigator from navigator:shared (its props), whose type in shared is another (sail check --types): Type 'string' is not assignable to type 'number'.",
        },
      },
    ])
    expect(typeWarnings(types([{ ...problem, providerVersion: 'canary v2' }]), new Set(['shared']))).toEqual([])
  })

  it('a Lighthouse key two apps type differently: the first of them built now and live, naming the other', () => {
    const lighthouse: TypeProblem = {
      ...problem,
      consumer: 'app1',
      provider: 'app2',
      name: 'cart',
      lighthouse: 'MarinerState',
    }
    const message = (other: string) =>
      `declares MarinerState's "cart" with another type than ${other} does (sail check --types): Type 'string' is not assignable to type 'number'.`
    expect(typeWarnings(types([lighthouse]), new Set(['app1', 'app2']))).toEqual([
      { app: 'app1', warning: { code: 'breaking-type', message: message('app2') } },
    ])
    expect(typeWarnings(types([lighthouse]), new Set(['app2']))).toEqual([
      { app: 'app2', warning: { code: 'breaking-type', message: message('app1') } },
    ])
    expect(typeWarnings(types([{ ...lighthouse, providerVersion: 'canary v2' }]), new Set(['app2']))).toEqual([])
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
    expect(versionName('app1', 'release v1', 'deployed')).toBe('app1 (release v1, deployed)')
  })
})
