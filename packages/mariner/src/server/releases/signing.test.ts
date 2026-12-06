import { describe, it, expect } from 'vitest'
import { parseReleaseList } from './choice'
import { checkOverride, plainRelease, signedRelease, signOverride } from './signing'

const NOW = Date.UTC(2026, 11, 6, 12) // ms
const LATER = NOW / 1000 + 3600 // s

describe('signed overrides', () => {
  it('signs a release for an app until a time: {id}.{expires}.{signature}, checked against the secret', () => {
    const value = signOverride('secret', 'app1', 'pr-123', LATER)
    expect(value).toMatch(/^pr-123\.\d+\.[\w-]{22}$/)
    expect(checkOverride('secret', 'app1', value, NOW)).toEqual({ id: 'pr-123', expires: LATER })
    // A release id with dots: read from the right
    const dotted = signOverride('secret', 'app1', 'v1.4.0', LATER)
    expect(checkOverride('secret', 'app1', dotted, NOW)).toEqual({ id: 'v1.4.0', expires: LATER })
  })

  it('refuses an unsigned value, another secret, app or release, a changed time, and an expired one', () => {
    const value = signOverride('secret', 'app1', 'pr-123', LATER)
    expect(checkOverride('secret', 'app1', 'pr-123', NOW)).toEqual({ problem: 'unsigned' })
    expect(checkOverride('other', 'app1', value, NOW)).toEqual({ problem: 'invalid' })
    expect(checkOverride('secret', 'app2', value, NOW)).toEqual({ problem: 'invalid' })
    expect(checkOverride('secret', 'app1', value.replace('pr-123', 'pr-124'), NOW)).toEqual({ problem: 'invalid' })
    expect(checkOverride('secret', 'app1', value.replace(`${LATER}`, `${LATER + 1}`), NOW)).toEqual({
      problem: 'invalid',
    })
    expect(checkOverride('secret', 'app1', value, (LATER + 1) * 1000)).toEqual({ problem: 'expired' })
    expect(checkOverride('secret', 'app1', `${value}x`, NOW)).toEqual({ problem: 'invalid' })
  })

  it('is how the header and the cookie are read with a secret; current needs no signature', () => {
    const value = signOverride('secret', 'app1', 'pr-123', LATER)
    const accept = signedRelease('secret', () => NOW)
    expect(parseReleaseList(`app1@${value}, app2@v1, app3@current`, accept)).toEqual(
      new Map([
        ['app1', 'pr-123'],
        ['app3', 'current'],
      ]),
    )
    // Without one: plain ids (a signed value is no release id the dir has)
    expect(parseReleaseList('app1@pr-123, app2@../x', plainRelease)).toEqual(new Map([['app1', 'pr-123']]))
  })
})
