import { NextRequest } from 'next/server.js'
import { describe, expect, it } from 'vitest'
import { marinerProxy, marinerRequest, URL_HEADER } from './proxy'

describe('marinerRequest', () => {
  it('gives a new visitor a seed, on the request for the renders and as the response’s cookie', () => {
    const { headers, cookie } = marinerRequest(
      new Request('https://shop.test/catalog?x=1', { headers: { cookie: 'session=1', [URL_HEADER]: 'forged' } }),
    )
    const seed = /mariner_seed=([\w-]+)/.exec(headers.get('cookie')!)![1]
    expect(headers.get('cookie')).toBe(`session=1; mariner_seed=${seed}`)
    expect(cookie).toBe(`mariner_seed=${seed}; Max-Age=2592000; Path=/; SameSite=Lax; HttpOnly; Secure`)
    // The page's URL, never the visitor's own value
    expect(headers.get(URL_HEADER)).toBe('https://shop.test/catalog?x=1')
  })

  it('notes the app’s basePath, never a visitor’s own', () => {
    const request = new NextRequest('https://shop.test/app/a', {
      headers: { 'mariner-base-path': '/forged' },
      nextConfig: { basePath: '/app' },
    })
    const { headers } = marinerRequest(request)
    expect(headers.get('mariner-base-path')).toBe('/app')
    expect(headers.get(URL_HEADER)).toBe('https://shop.test/app/a')
    const plain = new NextRequest('https://shop.test/a', { headers: { 'mariner-base-path': '/forged' } })
    expect(marinerRequest(plain).headers.get('mariner-base-path')).toBeNull()
  })

  it('keeps a visitor’s seed', () => {
    const { headers, cookie } = marinerRequest(
      new Request('http://shop.test/', { headers: { cookie: 'mariner_seed=mine' } }),
    )
    expect(cookie).toBeUndefined()
    expect(headers.get('cookie')).toBe('mariner_seed=mine')
    expect(marinerRequest(new Request('http://shop.test/')).cookie).not.toContain('Secure')
  })
})

describe('marinerProxy', () => {
  it('goes on to the page with the headers and sets the seed cookie', () => {
    const response = marinerProxy(new Request('http://shop.test/a'))
    expect(response.headers.get('x-middleware-next')).toBe('1')
    expect(response.headers.get(`x-middleware-request-${URL_HEADER}`)).toBe('http://shop.test/a')
    expect(response.headers.get('x-middleware-request-cookie')).toMatch(/^mariner_seed=[\w-]+$/)
    expect(response.headers.get('set-cookie')).toMatch(/^mariner_seed=[\w-]+; Max-Age/)
  })
})
