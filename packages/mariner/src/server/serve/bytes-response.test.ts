import { describe, expect, it } from 'vitest'
import { bytesResponse, fetchResponse, heldBody, WRITES_HELD, writesHeld } from './bytes-response'

const html = new TextEncoder().encode('<p>hi</p>')

describe('bytesResponse', () => {
  it('passes for a Response: its status, headers and body as fetch would give them', async () => {
    const response = bytesResponse(html, { status: 201, statusText: 'Made', headers: { 'Content-Type': 'text/html' } })
    expect(response).toBeInstanceOf(Response)
    expect(Object.prototype.toString.call(response)).toBe('[object Response]')
    expect([response.status, response.statusText, response.ok]).toEqual([201, 'Made', true])
    expect([response.type, response.url, response.redirected]).toEqual(['default', '', false])
    expect(response.headers.get('content-type')).toBe('text/html')
    expect(response.bodyUsed).toBe(false)
    expect(await response.text()).toBe('<p>hi</p>')
    expect(response.bodyUsed).toBe(true)
    expect(bytesResponse(null, { status: 404 }).ok).toBe(false)
  })

  it('reads its body every way, and a member it does not define goes to a fetch Response (inspect)', async () => {
    expect(new TextDecoder().decode(await bytesResponse(html, {}).bytes())).toBe('<p>hi</p>')
    expect(await bytesResponse('{"a":1}', {}).json()).toEqual({ a: 1 })
    expect((await bytesResponse(html, {}).arrayBuffer()).byteLength).toBe(html.byteLength)
    expect(await (await bytesResponse(html, { headers: { 'Content-Type': 'text/html' } }).blob()).text()).toBe(
      '<p>hi</p>',
    )
    const reader = bytesResponse(html, {}).body!.getReader()
    expect((await reader.read()).value).toEqual(html)
    expect(bytesResponse(null, {}).body).toBeNull()
    const { inspect } = await import('node:util')
    expect(inspect(bytesResponse(html, { status: 202 }))).toMatch(/status: 202/)
  })

  it('keeps a Headers it is given as its own (no copy); makes one from anything else', () => {
    const headers = new Headers({ 'Cache-Control': 'no-cache' })
    const response = bytesResponse(html, { headers })
    expect(response.headers).toBe(headers)
    headers.set('ETag', '"a"')
    expect(response.headers.get('etag')).toBe('"a"')
    expect(bytesResponse(html, { headers: [['X-A', '1']] }).headers.get('x-a')).toBe('1')
    expect([...bytesResponse(html, {}).headers]).toEqual([])
  })

  it('says a string is UTF-8 text/plain as fetch does when the headers name no type, and keeps a given type', async () => {
    const plain = bytesResponse('héllo', {})
    expect(new TextDecoder().decode(heldBody(plain)!)).toBe('héllo')
    expect(plain.headers.get('content-type')).toBe(new Response('x').headers.get('content-type'))
    expect(await plain.text()).toBe('héllo')
    const json = bytesResponse('{}', { headers: { 'Content-Type': 'application/json' } })
    expect(json.headers.get('content-type')).toBe('application/json')
  })

  it('clones: the copy has the headers as they are now, apart from the original’s; a used body cannot be cloned', async () => {
    const response = bytesResponse(html, { status: 203, headers: { 'X-A': '1' } })
    response.headers.set('X-B', '2')
    const copy = response.clone()
    copy.headers.set('X-C', '3')
    expect([copy.status, copy.headers.get('x-b'), response.headers.has('x-c')]).toEqual([203, '2', false])
    expect(await copy.text()).toBe('<p>hi</p>')
    expect(await response.text()).toBe('<p>hi</p>')
    expect(() => response.clone()).toThrow(TypeError)
    const streamed = bytesResponse(html, {})
    expect(streamed.body).not.toBeNull()
    expect(await streamed.clone().text()).toBe('<p>hi</p>')
    expect(await streamed.text()).toBe('<p>hi</p>')
  })
})

describe('heldBody', () => {
  it('gives the bytes as they are while the body is untouched, null for none, undefined for any other response', () => {
    expect(heldBody(bytesResponse(html, {}))).toBe(html)
    expect(heldBody(bytesResponse(null, { status: 304 }))).toBeNull()
    expect(heldBody(new Response('not made here'))).toBeUndefined()
  })

  it('gives nothing once the body is read or locked to a reader; the stream asked for alone keeps the bytes', async () => {
    const read = bytesResponse('read', {})
    await read.text()
    expect(heldBody(read)).toBeUndefined()
    const locked = bytesResponse('locked', {})
    locked.body!.getReader()
    expect(heldBody(locked)).toBeUndefined()
    const asked = bytesResponse(html, {})
    expect(asked.body).not.toBeNull()
    expect(heldBody(asked)).toBe(html)
  })
})

describe('fetchResponse', () => {
  it('makes a look-alike fetch’s own Response: its status, headers as they are now, and body', async () => {
    const response = bytesResponse(html, { status: 201, statusText: 'Made', headers: { 'X-A': '1' } })
    response.headers.set('X-B', '2')
    const real = fetchResponse(response)
    expect(Object.getPrototypeOf(real)).toBe(Response.prototype)
    expect([real.status, real.statusText, real.headers.get('x-a'), real.headers.get('x-b')]).toEqual([
      201,
      'Made',
      '1',
      '2',
    ])
    expect(await real.text()).toBe('<p>hi</p>')
    expect(Object.getPrototypeOf(fetchResponse(bytesResponse(null, { status: 304 })))).toBe(Response.prototype)
  })

  it('leaves another response as it is; a look-alike whose body was read throws, as wrapping it would', async () => {
    const plain = new Response('x')
    expect(fetchResponse(plain)).toBe(plain)
    const read = bytesResponse(html, {})
    await read.text()
    expect(() => fetchResponse(read)).toThrow(TypeError)
    const asked = bytesResponse(html, {})
    expect(asked.body).not.toBeNull()
    expect(await fetchResponse(asked).text()).toBe('<p>hi</p>')
  })
})

describe('writesHeld', () => {
  it('is true only for a context carrying the mark', () => {
    expect(writesHeld({ address: '::1', [WRITES_HELD]: true })).toBe(true)
    expect([writesHeld(undefined), writesHeld({ address: '::1' }), writesHeld(null)]).toEqual([false, false, false])
  })
})
