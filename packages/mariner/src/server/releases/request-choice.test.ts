import { describe, expect, it } from 'vitest'
import { canaryBucket } from './choice'
import { requestChoice, type ChoosableApp, type RequestChoiceInput } from './request-choice'
import { plainRelease, signedRelease, signOverride } from './signing'

// One request's release choice: what `sail serve`'s handler and the render service both read

const app = (live: string | null, ids: string[], canary: ChoosableApp['canary'] = null): ChoosableApp => ({
  live,
  records: new Set(ids),
  canary,
})
const choiceOf = (input: Partial<RequestChoiceInput>) =>
  requestChoice({ cookie: undefined, header: undefined, overrides: false, accept: plainRelease, ...input })

/** A seed on each side of a 50% canary of the app */
const seedFor = (name: string, side: 'canary' | 'live') => {
  for (let i = 0; ; i++) {
    const seed = `seed-${i}`
    if (canaryBucket(seed, name) < 50 === (side === 'canary')) return seed
  }
}

describe('requestChoice', () => {
  it('gives the live release when nothing else applies, and none for an app it does not know', () => {
    const choice = choiceOf({})
    expect(choice.choose('app1', app('v2', ['v1', 'v2']))).toEqual({ id: 'v2', why: 'live' })
    expect(choice.choose('app1', undefined)).toBeNull()
    expect(choice.choose('app1', app(null, []))).toBeNull()
    expect(choice.seed()).toBeUndefined()
    expect(choice.drewSeed()).toBe(false)
  })

  it('reads overrides (header, the URL over it, then the cookie) only with overrides on', () => {
    const input = {
      header: 'app1@v1, app2@v1',
      named: 'app2@v2',
      cookie: 'mariner_release=app3@v1; other=1',
    }
    const off = choiceOf(input)
    expect([off.header, off.cookie]).toEqual([null, null])
    expect(off.headerText).toBe('app1@v1, app2@v1')
    expect({ ...off.cookies }).toEqual({ mariner_release: 'app3@v1' })
    expect(off.choose('app1', app('v2', ['v1', 'v2']))).toEqual({ id: 'v2', why: 'live' })

    const on = choiceOf({ ...input, overrides: true })
    expect(on.header).toEqual(
      new Map([
        ['app1', 'v1'],
        ['app2', 'v2'],
      ]),
    )
    expect(on.cookie).toEqual(new Map([['app3', 'v1']]))
    expect(on.choose('app1', app('v2', ['v1', 'v2']))).toEqual({ id: 'v1', why: 'override' })
    expect(on.choose('app2', app('v1', ['v1', 'v2']))).toEqual({ id: 'v2', why: 'override' })
    expect(on.choose('app3', app('v2', ['v1', 'v2']))).toEqual({ id: 'v1', why: 'override' })
    // A release the app does not have falls through
    expect(on.choose('app1', app('v2', ['v2']))).toEqual({ id: 'v2', why: 'live' })
  })

  it('takes only signed values with a secret', () => {
    const accept = signedRelease('secret')
    const value = signOverride('secret', 'app1', 'v1', Math.floor(Date.now() / 1000) + 3600)
    const plain = choiceOf({ header: 'app1@v1', overrides: true, accept })
    expect(plain.choose('app1', app('v2', ['v1', 'v2']))).toEqual({ id: 'v2', why: 'live' })
    const signed = choiceOf({ header: `app1@${value}`, overrides: true, accept })
    expect(signed.choose('app1', app('v2', ['v1', 'v2']))).toEqual({ id: 'v1', why: 'override' })
  })

  it("chooses a canary by the request's seed (its cookie, else its URL's), and draws one seed for every app", () => {
    const canary = { release: 'v1', share: 50 }
    const byCookie = choiceOf({ cookie: `mariner_seed=${seedFor('app1', 'canary')}`, urlSeed: 'ignored' })
    expect(byCookie.choose('app1', app('v2', ['v1', 'v2'], canary))).toEqual({ id: 'v1', why: 'canary' })
    expect([byCookie.hadSeed, byCookie.drewSeed()]).toEqual([true, false])
    const byUrl = choiceOf({ urlSeed: seedFor('app1', 'live') })
    expect(byUrl.choose('app1', app('v2', ['v1', 'v2'], canary))).toEqual({ id: 'v2', why: 'live' })
    expect(byUrl.seed()).toBe(seedFor('app1', 'live'))

    const drawn = choiceOf({})
    drawn.choose('app0', app('v2', ['v1', 'v2']))
    // No canary asked for a seed yet
    expect(drawn.seed()).toBeUndefined()
    drawn.choose('app1', app('v2', ['v1', 'v2'], canary))
    const seed = drawn.seed()
    drawn.choose('app2', app('v2', ['v1', 'v2'], canary))
    expect(seed).toMatch(/^[\w-]{16}$/)
    expect(drawn.seed()).toBe(seed)
    expect([drawn.hadSeed, drawn.drewSeed()]).toEqual([false, true])
  })

  it("takes a seed drawn for it (the render call's) when a canary needs one and the request has none", () => {
    const canary = { release: 'v1', share: 50 }
    const given = seedFor('app1', 'canary')
    const drawn = choiceOf({ drawnSeed: given })
    drawn.choose('app0', app('v2', ['v1', 'v2']))
    // No canary: unused, nothing for the cookie
    expect([drawn.seed(), drawn.drewSeed()]).toEqual([undefined, false])
    expect(drawn.choose('app1', app('v2', ['v1', 'v2'], canary))).toEqual({ id: 'v1', why: 'canary' })
    expect([drawn.seed(), drawn.hadSeed, drawn.drewSeed()]).toEqual([given, false, true])
    // The request's own seed wins: its cookie, else its URL's
    const own = choiceOf({ cookie: `mariner_seed=${seedFor('app1', 'live')}`, drawnSeed: given })
    expect(own.choose('app1', app('v2', ['v1', 'v2'], canary))).toEqual({ id: 'v2', why: 'live' })
    expect(own.drewSeed()).toBe(false)
    expect(choiceOf({ urlSeed: 'from-url', drawnSeed: given }).seed()).toBe('from-url')
  })
})
