import { describe, it, expect } from 'vitest'
import zlib from 'node:zlib'
import { decoded } from './decoded'

const encodedAs = (body: Uint8Array, encoding: string, status = 200) =>
  new Response(new Uint8Array(body), {
    status,
    headers: { 'Content-Encoding': encoding, 'Content-Length': String(body.byteLength), 'X-Own': 'kept' },
  })

describe('decoded', () => {
  const PAGE = '<h1>Größe</h1>'.repeat(50)

  it.each([
    ['gzip', zlib.gzipSync(PAGE)],
    ['x-gzip', zlib.gzipSync(PAGE)],
    ['GZIP', zlib.gzipSync(PAGE)],
    ['deflate', zlib.deflateSync(PAGE)],
    ['deflate, gzip', zlib.gzipSync(zlib.deflateSync(PAGE))],
  ])('decodes %s, its two headers gone and the rest kept', async (encoding, body) => {
    const response = decoded(encodedAs(body, encoding, 404))
    expect(await response.text()).toBe(PAGE)
    expect(response.status).toBe(404)
    expect(response.headers.get('content-encoding')).toBeNull()
    expect(response.headers.get('content-length')).toBeNull()
    expect(response.headers.get('x-own')).toBe('kept')
  })

  it('leaves an answer with no encoding, or with one there is no decoder for, as it came', () => {
    const plain = new Response(PAGE)
    expect(decoded(plain)).toBe(plain)
    for (const encoding of ['identity', 'made-up', 'gzip, made-up']) {
      const response = encodedAs(zlib.gzipSync(PAGE), encoding)
      expect(decoded(response)).toBe(response)
      expect(response.headers.get('content-encoding')).toBe(encoding)
      expect(response.bodyUsed).toBe(false)
    }
  })

  it('keeps an answer without a body one', () => {
    const response = decoded(new Response(null, { status: 304, headers: { 'Content-Encoding': 'gzip' } }))
    expect([response.status, response.body]).toEqual([304, null])
  })
})
