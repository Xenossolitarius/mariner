import { describe, expect, it } from 'vitest'
import { bytesResponse, heldBytes } from './bytes-response'

describe('bytesResponse', () => {
  it('is a Response whose body is the bytes, which it holds as they are', async () => {
    const bytes = new TextEncoder().encode('<p>hi</p>')
    const response = bytesResponse(bytes, { status: 201, headers: { 'Content-Type': 'text/html' } })
    expect(response).toBeInstanceOf(Response)
    expect(response.status).toBe(201)
    expect(heldBytes(response)).toBe(bytes)
    expect(await response.text()).toBe('<p>hi</p>')
  })

  it('holds a string as UTF-8, typed text/plain as fetch types one when the headers name no type', async () => {
    const plain = bytesResponse('héllo', {})
    expect(new TextDecoder().decode(heldBytes(plain))).toBe('héllo')
    expect(plain.headers.get('content-type')).toBe(new Response('x').headers.get('content-type'))
    expect(await plain.text()).toBe('héllo')
    const json = bytesResponse('{}', { headers: { 'Content-Type': 'application/json' } })
    expect(json.headers.get('content-type')).toBe('application/json')
  })

  it('holds nothing for no body, and nothing once the body is read or locked to a reader', async () => {
    expect(heldBytes(bytesResponse(null, { status: 204 }))).toBeUndefined()
    expect(heldBytes(new Response('not made here'))).toBeUndefined()
    const read = bytesResponse('read', {})
    await read.text()
    expect(heldBytes(read)).toBeUndefined()
    const locked = bytesResponse('locked', {})
    locked.body!.getReader()
    expect(heldBytes(locked)).toBeUndefined()
  })
})
