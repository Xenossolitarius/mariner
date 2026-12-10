import { describe, it, expect } from 'vitest'
import {
  allowedReturn,
  canaryBucket,
  chooseRelease,
  formatReleaseList,
  marinerCookies,
  parseReleaseList,
  type ChoiceInput,
} from './choice'

describe('release lists (the header, the cookie)', () => {
  it('read app@id items, comma-separated; "current" drops one; anything else is left out', () => {
    expect(parseReleaseList('app1@pr-123, app2@v1.4.0,app3@current')).toEqual(
      new Map([
        ['app1', 'pr-123'],
        ['app2', 'v1.4.0'],
        ['app3', 'current'],
      ]),
    )
    expect(parseReleaseList('nope, @v1, app1@, app1@a b, app2@x/y')).toEqual(new Map())
    expect(parseReleaseList(undefined)).toEqual(new Map())
    expect(
      formatReleaseList(
        new Map([
          ['b', '2'],
          ['a', '1'],
        ]),
      ),
    ).toBe('a@1,b@2')
  })

  it("reads Mariner's cookies, decoded, the first of a name winning; no other", () => {
    expect({
      ...marinerCookies('session=a%2Fb; mariner_release=app1%40pr-1; mariner_seed=abc; mariner_seed=other; x'),
    }).toEqual({ mariner_release: 'app1@pr-1', mariner_seed: 'abc' })
    expect({ ...marinerCookies('mariner_release=%E0%A4%A; mariner_seed') }).toEqual({ mariner_release: '%E0%A4%A' })
    expect({ ...marinerCookies(undefined) }).toEqual({})
  })
})

describe('canaryBucket', () => {
  it('puts a seed in one bucket per app, from 0 to 99.99, spread evenly', () => {
    expect(canaryBucket('seed', 'app1')).toBe(canaryBucket('seed', 'app1'))
    const buckets = Array.from({ length: 2000 }, (_, i) => canaryBucket(`seed-${i}`, 'app1'))
    expect(Math.min(...buckets)).toBeGreaterThanOrEqual(0)
    expect(Math.max(...buckets)).toBeLessThan(100)
    const under10 = buckets.filter((bucket) => bucket < 10).length / buckets.length
    expect(under10).toBeGreaterThan(0.07)
    expect(under10).toBeLessThan(0.13)
  })
})

describe('chooseRelease', () => {
  const input = (overrides: Partial<ChoiceInput> = {}): ChoiceInput => ({
    app: 'app1',
    live: 'v2',
    has: (id) => ['v1', 'v2', 'v3', 'pr-1'].includes(id),
    canary: null,
    header: null,
    cookie: null,
    seed: () => 'seed',
    ...overrides,
  })
  const seedIn = (share: number, inside: boolean) => {
    for (let i = 0; ; i++) if (canaryBucket(`s${i}`, 'app1') < share === inside) return `s${i}`
  }

  it('gives the live release by default, and none to an app without one', () => {
    expect(chooseRelease(input())).toEqual({ id: 'v2', why: 'live' })
    expect(chooseRelease(input({ live: null }))).toBeNull()
  })

  it('gives an override the header names first, then the cookie; an unknown release is ignored', () => {
    const header = new Map([['app1', 'pr-1']])
    const cookie = new Map([['app1', 'v1']])
    expect(chooseRelease(input({ header, cookie }))).toEqual({ id: 'pr-1', why: 'override' })
    expect(chooseRelease(input({ cookie }))).toEqual({ id: 'v1', why: 'override' })
    expect(chooseRelease(input({ header: new Map([['app1', 'gone']]), cookie }))).toEqual({ id: 'v1', why: 'override' })
    expect(chooseRelease(input({ header: new Map([['app2', 'pr-1']]) }))).toEqual({ id: 'v2', why: 'live' })
  })

  it('"current" drops an override: the live release, as anyone gets it (a canary still applies)', () => {
    const canary = { release: 'v3', share: 100 }
    expect(chooseRelease(input({ header: new Map([['app1', 'current']]), cookie: new Map([['app1', 'v1']]) }))).toEqual(
      {
        id: 'v2',
        why: 'live',
      },
    )
    expect(chooseRelease(input({ cookie: new Map([['app1', 'current']]), canary }))).toEqual({
      id: 'v3',
      why: 'canary',
    })
  })

  it('gives the canary to the users whose bucket is under its share, drawing a seed only when it needs one', () => {
    const canary = { release: 'v3', share: 30 }
    expect(chooseRelease(input({ canary, seed: () => seedIn(30, true) }))).toEqual({ id: 'v3', why: 'canary' })
    expect(chooseRelease(input({ canary, seed: () => seedIn(30, false) }))).toEqual({ id: 'v2', why: 'live' })
    let drawn = 0
    chooseRelease(input({ seed: () => `${++drawn}` }))
    expect(drawn).toBe(0)
    // A canary of the live release, or of one the app does not have, gives nothing
    expect(chooseRelease(input({ canary: { release: 'v2', share: 100 } }))).toEqual({ id: 'v2', why: 'live' })
    expect(chooseRelease(input({ canary: { release: 'gone', share: 100 } }))).toEqual({ id: 'v2', why: 'live' })
  })
})

describe('allowedReturn', () => {
  const own = 'http://localhost:3000'

  it("allows the origin the browser came from and the server's own, nothing else", () => {
    expect(allowedReturn('/page', undefined, own)).toBe('http://localhost:3000/page')
    expect(allowedReturn('http://localhost:4174/host', 'http://localhost:4174/', own)).toBe(
      'http://localhost:4174/host',
    )
    expect(allowedReturn('https://evil.example/', 'http://localhost:4174/', own)).toBeUndefined()
    expect(allowedReturn('//evil.example/', undefined, own)).toBeUndefined()
    expect(allowedReturn('javascript:alert(1)', 'javascript:x', own)).toBeUndefined()
    expect(allowedReturn(null, undefined, own)).toBeUndefined()
  })
})
