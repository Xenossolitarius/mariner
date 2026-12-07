import { describe, expect, it } from 'vitest'
import type { LighthouseUsage } from '../lighthouse/usage'
import { type AppVersion, compareImports } from './compare'
import { checkLighthouse, LIGHTHOUSE_OWNERS, LIGHTHOUSE_WARNING, ownerWarnings, withLighthouse } from './lighthouse'

const usage = (partial: Partial<LighthouseUsage>): LighthouseUsage => ({
  creates: [],
  reads: [],
  owns: [],
  emits: [],
  listens: [],
  ...partial,
})

const version = (app: string, lighthouse?: Partial<LighthouseUsage>, extra: Partial<AppVersion> = {}): AppVersion => ({
  app,
  version: 'live',
  origin: 'dist',
  exports: ['navigator'],
  ...(lighthouse && { lighthouse: usage(lighthouse) }),
  ...extra,
})

describe('checkLighthouse', () => {
  it('nothing to say when no version uses Lighthouse', () => {
    expect(checkLighthouse([version('app1'), version('app2')])).toBeNull()
  })

  it('a slice two apps own is a problem, named once per pair of versions, owners by name', () => {
    const report = checkLighthouse([
      version('cart', { creates: ['cart'], owns: ['cart', 'theme'] }),
      version('app1', { owns: ['cart'], reads: ['cart'] }),
      version('app1', { owns: ['cart'] }, { version: 'canary 20261206-101500-3fa94c1e' }),
      version('shop', { owns: ['theme'] }),
      version('other', { reads: ['theme'] }),
    ])!
    expect(report.problems).toEqual([
      {
        key: 'cart',
        owners: [
          { app: 'app1', version: 'canary 20261206-101500-3fa94c1e', origin: 'dist' },
          { app: 'cart', version: 'live', origin: 'dist' },
        ],
      },
      {
        key: 'cart',
        owners: [
          { app: 'app1', version: 'live', origin: 'dist' },
          { app: 'cart', version: 'live', origin: 'dist' },
        ],
      },
      {
        key: 'theme',
        owners: [
          { app: 'cart', version: 'live', origin: 'dist' },
          { app: 'shop', version: 'live', origin: 'dist' },
        ],
      },
    ])
    expect(report).toMatchObject({ slices: 2, events: 0, warnings: [], dynamic: [] })
    expect(report.apps.map((app) => app.app)).toEqual(['cart', 'app1', 'app1', 'shop', 'other'])
    expect(LIGHTHOUSE_OWNERS(report.problems[2])).toBe(
      'cart and shop both own the Lighthouse slice "theme": on a page with both, the second claim is refused, and its app\'s writes with it',
    )
  })

  it('never pairs versions of one app, two deployed versions or two releases only an override runs', () => {
    expect(
      checkLighthouse([
        version('app1', { owns: ['cart'] }),
        version('app1', { owns: ['cart'] }, { version: 'canary 20261206-101500-3fa94c1e' }),
        version('app2', { owns: ['user'] }, { origin: 'deployed' }),
        version('app3', { owns: ['user'] }, { origin: 'deployed' }),
        version('app4', { owns: ['theme'] }, { version: 'release 20261206-101500-3fa94c1e' }),
        version('app5', { owns: ['theme'] }, { version: 'release 20261206-111500-3fa94c1e' }),
      ])!.problems,
    ).toEqual([])
    // A dist version and a deployed one can be on a page together
    expect(
      checkLighthouse([
        version('app2', { owns: ['user'] }),
        version('app3', { owns: ['user'] }, { origin: 'deployed' }),
      ])!.problems,
    ).toHaveLength(1)
  })

  it('warns about a slice read that no app creates and an event listened to that no app emits', () => {
    const report = checkLighthouse([
      version('app1', { creates: ['cart'], reads: ['user', 'cart'], emits: ['cart:add'], listens: ['user:login'] }),
      version('app2', { reads: ['cart', 'user', 'theme'], listens: ['cart:add'] }),
      // An owner sets its slice: owned is created
      version('app3', { owns: ['theme'], reads: ['theme'] }),
    ])!
    expect(report.warnings).toEqual([
      { kind: 'not-created', key: 'user', app: 'app1', version: 'live', origin: 'dist' },
      { kind: 'not-created', key: 'user', app: 'app2', version: 'live', origin: 'dist' },
      { kind: 'not-emitted', key: 'user:login', app: 'app1', version: 'live', origin: 'dist' },
    ])
    expect(report).toMatchObject({ slices: 3, events: 2, problems: [] })
    expect(report.warnings.map(LIGHTHOUSE_WARNING)).toEqual([
      'app1 reads the Lighthouse slice "user", which no app creates (fine if the host page creates it)',
      'app2 reads the Lighthouse slice "user", which no app creates (fine if the host page creates it)',
      'app1 listens to the Lighthouse event "user:login", which no app emits (fine if the host page emits it)',
    ])
  })

  it('a version with keys the build could not read may create or emit any: no warning while it is there', () => {
    const report = checkLighthouse([
      version('app1', { reads: ['user'], listens: ['user:login'] }),
      version('app2', { dynamic: true }),
      version('app3', { owns: ['cart'] }),
      version('app4', { owns: ['cart'] }),
    ])!
    expect(report.warnings).toEqual([])
    expect(report.dynamic).toEqual([{ app: 'app2', version: 'live', origin: 'dist' }])
    // Dynamic usage explains no owner conflict
    expect(report.problems).toHaveLength(1)
  })
})

describe('withLighthouse', () => {
  const imports = compareImports([version('app1'), version('app2')])

  it('adds the section; a slice with two owners makes the report not ok', () => {
    expect(withLighthouse(imports, null)).toBe(imports)
    const fine = checkLighthouse([version('app1', { owns: ['cart'] })])
    expect(withLighthouse(imports, fine)).toEqual({ ...imports, lighthouse: fine })
    const owners = checkLighthouse([version('app1', { owns: ['cart'] }), version('app2', { owns: ['cart'] })])
    expect(withLighthouse(imports, owners)).toMatchObject({ ok: false, lighthouse: owners })
  })

  it('warnings alone keep it ok', () => {
    const warned = checkLighthouse([version('app1', { reads: ['user'] })])!
    expect(warned.warnings).toHaveLength(1)
    expect(withLighthouse(imports, warned).ok).toBe(true)
  })
})

describe('ownerWarnings (sail build)', () => {
  const report = checkLighthouse([
    version('app1', { owns: ['cart'] }),
    version('app2', { owns: ['cart', 'user'] }),
    version('app3', { owns: ['user'] }, { version: 'canary 20261206-101500-3fa94c1e' }),
  ])

  it('one warning per problem, on the first owner built now and live, naming the other', () => {
    expect(ownerWarnings(report, new Set(['app1', 'app2', 'app3']))).toEqual([
      {
        app: 'app1',
        warning: {
          code: 'lighthouse-owner',
          message:
            'owns the Lighthouse slice "cart", which app2 owns too: on a page with both, the second claim is refused (sail check)',
        },
      },
      {
        app: 'app2',
        warning: {
          code: 'lighthouse-owner',
          message: `owns the Lighthouse slice "user", which app3 (canary 20261206-101500-3fa94c1e) owns too: on a page with both, the second claim is refused (sail check)`,
        },
      },
    ])
  })

  it('an owner not built now, or only a canary of it, gets none', () => {
    expect(ownerWarnings(report, new Set(['app2'])).map(({ app }) => app)).toEqual(['app2', 'app2'])
    expect(ownerWarnings(report, new Set(['app3']))).toEqual([])
    expect(ownerWarnings(null, new Set(['app1']))).toEqual([])
  })
})
