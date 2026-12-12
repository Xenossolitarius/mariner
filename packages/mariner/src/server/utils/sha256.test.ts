import { describe, it, expect } from 'vitest'
import crypto from 'node:crypto'
import {
  base64url,
  base64urlInJs,
  bytesOf,
  bytesOfBase64url,
  bytesOfBase64urlInJs,
  constantTimeEqual,
  contentTag,
  hmacSha256,
  sha256,
  sha256Hex,
} from './sha256'

// The pure SHA-256 the serve handler uses (it runs where there is no node:crypto), against Node's

describe('sha256', () => {
  it('matches node:crypto for every padding case', () => {
    for (const length of [0, 1, 55, 56, 63, 64, 65, 119, 120, 127, 128, 1000, 70_000]) {
      const bytes = crypto.randomBytes(length)
      expect(Buffer.from(sha256(bytes)).toString('hex'), String(length)).toBe(
        crypto.createHash('sha256').update(bytes).digest('hex'),
      )
    }
    expect(Buffer.from(sha256(bytesOf('héllo ☃'))).toString('hex')).toBe(
      crypto.createHash('sha256').update('héllo ☃').digest('hex'),
    )
  })

  it('writes the hex digest as node:crypto does, of bytes and of a string`s UTF-8', () => {
    const bytes = crypto.randomBytes(300)
    expect(sha256Hex(bytes)).toBe(crypto.createHash('sha256').update(bytes).digest('hex'))
    expect(sha256Hex('héllo ☃')).toBe(crypto.createHash('sha256').update('héllo ☃').digest('hex'))
    expect(sha256Hex('')).toMatch(/^[0-9a-f]{64}$/)
  })

  it('signs as node:crypto`s HMAC does, short and long keys alike', () => {
    for (const key of ['k', 'x'.repeat(64), 'y'.repeat(100)]) {
      expect(Buffer.from(hmacSha256(key, 'app1|pr-123|1765000000')).toString('base64url')).toBe(
        crypto.createHmac('sha256', key).update('app1|pr-123|1765000000').digest('base64url'),
      )
    }
  })

  it('names content as a build does, in base64url', () => {
    expect(contentTag('export {}\n')).toBe(
      crypto.createHash('sha256').update('export {}\n').digest('base64url').slice(0, 8),
    )
    const bytes = crypto.randomBytes(33)
    expect(base64url(bytes)).toBe(bytes.toString('base64url'))
  })

  it('writes base64url natively and in JavaScript alike, every padding case and a view into a larger buffer', () => {
    const larger = crypto.randomBytes(80)
    for (let length = 0; length < 8; length++) {
      const bytes = new Uint8Array(larger.buffer, larger.byteOffset + 3, 64 + length)
      const expected = Buffer.from(bytes).toString('base64url')
      expect(base64url(bytes)).toBe(expected)
      expect(base64urlInJs(bytes)).toBe(expected)
      expect([...bytesOfBase64url(expected)]).toEqual([...bytes])
      expect([...bytesOfBase64urlInJs(expected)]).toEqual([...bytes])
    }
    for (const read of [bytesOfBase64url, bytesOfBase64urlInJs]) expect(() => read('a*b')).toThrow()
  })

  it('compares without stopping at the first difference', () => {
    expect(constantTimeEqual('abc', 'abc')).toBe(true)
    expect(constantTimeEqual('abc', 'abd')).toBe(false)
    expect(constantTimeEqual('abc', 'ab')).toBe(false)
  })
})
