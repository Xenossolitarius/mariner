import { describe, expect, it } from 'vitest'
import type { LighthouseDefinition, LighthouseUsage } from '../lighthouse/usage'
import { initialWarnings } from '../lighthouse/warnings'
import { type AppVersion, compareImports } from './compare'
import {
  checkLighthouse,
  LIGHTHOUSE_PROBLEM,
  LIGHTHOUSE_WARNING,
  lighthouseWarnings,
  type LighthouseVersion,
  withLighthouse,
} from './lighthouse'

const usage = (partial: Partial<LighthouseUsage>): LighthouseUsage => ({
  defines: [],
  reads: [],
  calls: [],
  emits: [],
  listens: [],
  ...partial,
})

/** A definition: owners (none by default), actions, a literal initial */
const defines = (key: string, owners: string[] | null = null, actions: string[] = []): LighthouseDefinition => ({
  key,
  owners,
  actions,
  literal: true,
  initial: [],
})

const version = (app: string, lighthouse?: Partial<LighthouseUsage>, extra: Partial<AppVersion> = {}): AppVersion => ({
  app,
  version: 'live',
  origin: 'dist',
  exports: ['navigator'],
  ...(lighthouse && { lighthouse: usage(lighthouse) }),
  ...extra,
})

const live = (app: string): LighthouseVersion => ({ app, version: 'live', origin: 'dist' })
const CANARY = 'canary 20261206-101500-3fa94c1e'

describe('checkLighthouse', () => {
  it('nothing to say when no version uses Lighthouse', () => {
    expect(checkLighthouse([version('app1'), version('app2')])).toBeNull()
  })

  it('owners of a beacon defining it together, with one list, is fine; actions that differ are a warning', () => {
    const report = checkLighthouse([
      version('app1', { defines: [defines('cart', ['app1', 'app2'], ['add', 'clear'])] }),
      version('app2', { defines: [defines('cart', ['app1', 'app2'], ['add'])], reads: ['cart'] }),
      version('app3', { reads: ['cart'], calls: [{ key: 'cart', action: 'add' }] }),
    ])!
    expect(report).toMatchObject({ beacons: 1, events: 0, problems: [], dynamic: [] })
    expect(report.warnings).toEqual([
      {
        kind: 'actions-differ',
        key: 'cart',
        definers: [
          { ...live('app1'), owners: ['app1', 'app2'], actions: ['add', 'clear'] },
          { ...live('app2'), owners: ['app1', 'app2'], actions: ['add'] },
        ],
      },
    ])
    expect(LIGHTHOUSE_WARNING(report.warnings[0])).toBe(
      'app1 and app2 define the Lighthouse beacon "cart" with other actions (add(), clear(); add()): an action runs the definition loaded first, so a call one of them lacks may do nothing',
    )
  })

  it('definitions a page refuses: other owner lists, two apps without owners, a definer its owners leave out', () => {
    const report = checkLighthouse([
      version('app1', { defines: [defines('cart', ['app1']), defines('theme'), defines('user', ['app1', 'app2'])] }),
      version('app2', { defines: [defines('cart', ['app1', 'app2']), defines('theme'), defines('user', ['app1'])] }),
      version('app3', { defines: [defines('orders', ['app9']), defines('prices', ['app1'])] }),
      version('app1', { defines: [defines('prices', ['app1'])] }, { version: CANARY }),
    ])!
    expect(report.problems.map((problem) => [problem.kind, problem.key])).toEqual([
      ['owners-differ', 'cart'],
      ['owners-differ', 'user'],
      ['unowned', 'theme'],
      ['outside-owners', 'prices'],
      ['outside-owners', 'user'],
      ['owners-absent', 'orders'],
    ])
    expect(report.problems.map(LIGHTHOUSE_PROBLEM)).toEqual([
      'app1 defines the Lighthouse beacon "cart" with the owners (app1), app2 with the owners (app1, app2): on a page with both, the second definition is refused (every app defining a beacon lists the same owners)',
      'app1 defines the Lighthouse beacon "user" with the owners (app1, app2), app2 with the owners (app1): on a page with both, the second definition is refused (every app defining a beacon lists the same owners)',
      'app1 and app2 both define the Lighthouse beacon "theme" without owners: on a page with both, the second definition is refused (apps define a beacon together only as its listed owners)',
      'app3 defines the Lighthouse beacon "prices" with the owners (app1), which leave app3 out: its definition is refused (an app defining a beacon is one of its owners)',
      'app2 defines the Lighthouse beacon "user" with the owners (app1), which leave app2 out: its definition is refused (an app defining a beacon is one of its owners)',
      'app3 defines the Lighthouse beacon "orders" with the owners (app9), which leave app3 out, and none of them defines it: no page ever has it defined',
    ])
    expect(report.beacons).toBe(5)
  })

  it('never pairs versions of one app, two deployed versions or two releases only an override runs', () => {
    expect(
      checkLighthouse([
        version('app1', { defines: [defines('cart', ['app1'])] }),
        version('app1', { defines: [defines('cart')] }, { version: CANARY }),
        version('app2', { defines: [defines('user')] }, { origin: 'deployed' }),
        version('app3', { defines: [defines('user')] }, { origin: 'deployed' }),
        version('app4', { defines: [defines('theme')] }, { version: 'release 20261206-101500-3fa94c1e' }),
        version('app5', { defines: [defines('theme')] }, { version: 'release 20261206-111500-3fa94c1e' }),
      ])!.problems,
    ).toEqual([])
    // A dist version and a deployed one can be on a page together
    expect(
      checkLighthouse([
        version('app2', { defines: [defines('user')] }),
        version('app3', { defines: [defines('user')] }, { origin: 'deployed' }),
      ])!.problems,
    ).toHaveLength(1)
  })

  it("an action called that a definer's version a page may run with the caller lacks is a problem (its canary and releases too)", () => {
    const report = checkLighthouse([
      version('app1', { defines: [defines('cart', ['app1'], ['add'])], calls: [{ key: 'cart', action: 'empty' }] }),
      version('app1', { defines: [defines('cart', ['app1'], ['add', 'clear'])] }, { version: CANARY }),
      version('app3', {
        calls: [
          { key: 'cart', action: 'add' },
          { key: 'cart', action: 'clear' },
        ],
      }),
    ])!
    expect(report.problems).toEqual([
      // Its own call: the live version is on the page with itself only
      {
        kind: 'unknown-action',
        key: 'cart',
        action: 'empty',
        caller: live('app1'),
        definer: { ...live('app1'), owners: ['app1'], actions: ['add'] },
      },
      {
        kind: 'unknown-action',
        key: 'cart',
        action: 'clear',
        caller: live('app3'),
        definer: { ...live('app1'), owners: ['app1'], actions: ['add'] },
      },
    ])
    expect(LIGHTHOUSE_PROBLEM(report.problems[1])).toBe(
      'app3 calls clear() of the Lighthouse beacon "cart", which app1 defines without it (its actions: add()): on a page with both the call does nothing',
    )
  })

  it('a task is called as an action is: known to the definer, or a problem; tasks that differ are a warning', () => {
    const cart = (actions: string[], tasks?: string[]): LighthouseDefinition => ({
      ...defines('cart', ['app1', 'app2'], actions),
      ...(tasks && { tasks }),
    })
    const report = checkLighthouse([
      version('app1', { defines: [cart(['add'], ['addById'])] }),
      version('app2', { defines: [cart(['add', 'addById'])] }),
      version('app3', {
        calls: [
          { key: 'cart', action: 'addById' },
          { key: 'cart', action: 'refresh' },
        ],
      }),
    ])!
    expect(report.problems.map(LIGHTHOUSE_PROBLEM)).toEqual([
      'app3 calls refresh() of the Lighthouse beacon "cart", which app1 defines without it (its actions: add(), async addById()): on a page with both the call does nothing',
      'app3 calls refresh() of the Lighthouse beacon "cart", which app2 defines without it (its actions: add(), addById()): on a page with both the call does nothing',
    ])
    // One name, an action of one and a task of the other: its call gives a boolean or a promise
    expect(report.warnings.map(LIGHTHOUSE_WARNING)).toEqual([
      'app1 and app2 define the Lighthouse beacon "cart" with other actions (add(), async addById(); add(), addById()): an action runs the definition loaded first, so a call one of them lacks may do nothing',
    ])
  })

  it('a definition whose owners or actions the build could not read is never compared', () => {
    const dynamicCart = { ...defines('cart'), dynamic: true as const }
    expect(
      checkLighthouse([
        version('app1', { defines: [dynamicCart] }),
        version('app2', { defines: [defines('cart', ['app2'])] }),
        version('app3', { calls: [{ key: 'cart', action: 'anything' }] }),
      ])!.problems,
    ).toEqual([
      {
        kind: 'unknown-action',
        key: 'cart',
        action: 'anything',
        caller: live('app3'),
        definer: expect.objectContaining(live('app2')),
      },
    ])
  })

  it('warns about a beacon read or called that no app defines, and an event listened to that no app emits', () => {
    const report = checkLighthouse([
      version('app1', {
        defines: [defines('cart')],
        reads: ['user', 'cart'],
        emits: ['cart:add'],
        listens: ['user:login'],
      }),
      version('app2', { reads: ['cart', 'user'], calls: [{ key: 'theme', action: 'toggle' }], listens: ['cart:add'] }),
    ])!
    expect(report.warnings).toEqual([
      { kind: 'not-defined', key: 'theme', actions: ['toggle'], ...live('app2') },
      { kind: 'not-defined', key: 'user', actions: [], ...live('app1') },
      { kind: 'not-defined', key: 'user', actions: [], ...live('app2') },
      { kind: 'not-emitted', key: 'user:login', ...live('app1') },
    ])
    expect(report).toMatchObject({ beacons: 3, events: 2, problems: [] })
    expect(report.warnings.map(LIGHTHOUSE_WARNING)).toEqual([
      'app2 calls toggle() of the Lighthouse beacon "theme", which no app defines (fine if the host page defines it)',
      'app1 reads the Lighthouse beacon "user", which no app defines (fine if the host page defines it)',
      'app2 reads the Lighthouse beacon "user", which no app defines (fine if the host page defines it)',
      'app1 listens to the Lighthouse event "user:login", which no app emits (fine if the host page emits it)',
    ])
  })

  it('a version with keys the build could not read may define or emit any: no warning while it is there', () => {
    const report = checkLighthouse([
      version('app1', { reads: ['user'], listens: ['user:login'] }),
      version('app2', { dynamic: true }),
      version('app3', { defines: [defines('cart')] }),
      version('app4', { defines: [defines('cart')] }),
    ])!
    expect(report.warnings).toEqual([])
    expect(report.dynamic).toEqual([live('app2')])
    // Dynamic usage explains no definitions a page refuses
    expect(report.problems).toHaveLength(1)
  })
})

describe('withLighthouse', () => {
  const imports = compareImports([version('app1'), version('app2')])

  it('adds the section; a problem makes the report not ok', () => {
    expect(withLighthouse(imports, null)).toBe(imports)
    const fine = checkLighthouse([version('app1', { defines: [defines('cart', ['app1'])] })])
    expect(withLighthouse(imports, fine)).toEqual({ ...imports, lighthouse: fine })
    const unowned = checkLighthouse([
      version('app1', { defines: [defines('cart')] }),
      version('app2', { defines: [defines('cart')] }),
    ])
    expect(withLighthouse(imports, unowned)).toMatchObject({ ok: false, lighthouse: unowned })
  })

  it('warnings alone keep it ok', () => {
    const warned = checkLighthouse([version('app1', { reads: ['user'] })])!
    expect(warned.warnings).toHaveLength(1)
    expect(withLighthouse(imports, warned).ok).toBe(true)
  })
})

describe('lighthouseWarnings (sail build)', () => {
  const report = checkLighthouse([
    version('app1', { defines: [defines('cart', ['app1'], ['add'])] }),
    version('app2', { defines: [defines('cart', ['app2']), defines('prices', ['app1'])] }),
    version('app3', { calls: [{ key: 'cart', action: 'clear' }] }, { version: CANARY }),
  ])

  it('lighthouse-owner on the first definer built now and live; lighthouse-action on the definer, else the caller', () => {
    expect(lighthouseWarnings(report, new Set(['app1', 'app2', 'app3']))).toEqual([
      {
        app: 'app1',
        warning: {
          code: 'lighthouse-owner',
          message:
            'defines the Lighthouse beacon "cart" with other owners than app2: on a page with both, the second definition is refused (sail check)',
        },
      },
      {
        app: 'app2',
        warning: {
          code: 'lighthouse-owner',
          message:
            'defines the Lighthouse beacon "prices" with the owners (app1), which leave it out: its definition is refused (sail check)',
        },
      },
      {
        app: 'app1',
        warning: {
          code: 'lighthouse-action',
          message: `defines the Lighthouse beacon "cart" without the action clear(), which app3 (${CANARY}) calls: on a page with both the call does nothing (sail check)`,
        },
      },
      {
        app: 'app2',
        warning: {
          code: 'lighthouse-action',
          message: `defines the Lighthouse beacon "cart" without the action clear(), which app3 (${CANARY}) calls: on a page with both the call does nothing (sail check)`,
        },
      },
    ])
  })

  it('an app not built now, or only a canary of it, gets none; a caller built now when the definer was not', () => {
    expect(lighthouseWarnings(report, new Set(['app2'])).map(({ app }) => app)).toEqual(['app2', 'app2', 'app2'])
    expect(lighthouseWarnings(report, new Set(['app3']))).toEqual([])
    expect(lighthouseWarnings(null, new Set(['app1']))).toEqual([])
    const called = checkLighthouse([
      version('app1', { defines: [defines('cart', ['app1'])] }),
      version('app3', { calls: [{ key: 'cart', action: 'clear' }] }),
    ])
    expect(lighthouseWarnings(called, new Set(['app3']))).toEqual([
      {
        app: 'app3',
        warning: {
          code: 'lighthouse-action',
          message:
            'calls clear() of the Lighthouse beacon "cart", which app1 defines without it: on a page with both the call does nothing (sail check)',
        },
      },
    ])
  })
})

describe('initialWarnings (sail build)', () => {
  it("lighthouse-initial for each beacon whose initial the build could not read (the maps can't carry it)", () => {
    expect(
      initialWarnings({
        lighthouse: usage({ defines: [defines('cart'), { ...defines('now'), literal: false, initial: undefined }] }),
      }),
    ).toEqual([
      {
        code: 'lighthouse-initial',
        message:
          'defines the Lighthouse beacon "now" with an initial value that is no JSON literal: the import maps cannot carry it, so until the app has loaded, the page reads undefined',
      },
    ])
    expect(initialWarnings(null)).toEqual([])
  })
})
