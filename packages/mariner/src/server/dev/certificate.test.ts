import { describe, it, expect, beforeAll } from 'vitest'
import { certificateValidity, expiresSoon, reusableCertificate } from './certificate'
import { createCertificate } from './https'

const DAY = 24 * 60 * 60 * 1000

describe('certificate validity', () => {
  let pem: string
  let validity: { from: number; to: number }

  beforeAll(async () => {
    pem = await createCertificate()
    validity = certificateValidity(pem)!
  })

  it("reads the certificate's own dates: valid from now, for 30 days", () => {
    expect(validity.from).toBeLessThanOrEqual(Date.now())
    expect(Math.round((validity.to - validity.from) / DAY)).toBe(30)
    expect(certificateValidity('no certificate here')).toBeUndefined()
    expect(certificateValidity('-----BEGIN CERTIFICATE-----\nbroken\n-----END CERTIFICATE-----')).toBeUndefined()
  })

  it('reuses a certificate valid for more than two days more, with its key', () => {
    expect(reusableCertificate(pem)).toBe(true)
    expect(reusableCertificate(pem, validity.to - 3 * DAY)).toBe(true)
    // Within two days of its end, after it, or before it starts: a new one
    expect(reusableCertificate(pem, validity.to - 2 * DAY)).toBe(false)
    expect(reusableCertificate(pem, validity.to + DAY)).toBe(false)
    expect(reusableCertificate(pem, validity.from - DAY)).toBe(false)
    // A certificate without its key cannot serve
    expect(reusableCertificate(pem.slice(pem.indexOf('-----BEGIN CERTIFICATE-----')))).toBe(false)
    expect(expiresSoon(validity.to, validity.to - DAY)).toBe(true)
  })
})
