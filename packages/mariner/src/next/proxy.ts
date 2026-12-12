import { NextResponse } from 'next/server.js'
import { marinerCookies, newSeed, pageSeedCookie, SEED_COOKIE } from '../server/releases/choice'
import { SEED_PATTERN } from '../server/render/call'
import { BASE_PATH_HEADER, URL_HEADER } from './proxy-headers'

// `mariner-fe/next/proxy` (server rendering, experimental): what a Next.js app's `proxy.ts` does for Mariner's islands
// before a page renders. A Server Component cannot set a cookie, nor knows the page's path: the proxy gives a new
// visitor the canary seed (`mariner_seed`, set on the response and added to the request, so the page's islands render
// with the seed the browser keeps) and notes the page's URL in the request's `mariner-url` header (the apps' routes,
// `context.request`). No React, no renderer: the proxy is built apart from the pages

export { URL_HEADER } from './proxy-headers'

/** The request headers a page's renders read, and the seed cookie for the response (a new visitor) */
export type MarinerRequest = { headers: Headers; cookie?: string }

/** The request's headers as the page's renders need them (compose them with your own proxy's) */
export const marinerRequest = (request: Request): MarinerRequest => {
  const headers = new Headers(request.headers)
  headers.set(URL_HEADER, request.url)
  // A `NextRequest`'s: the app's `basePath`, which the URL has
  const basePath = (request as { nextUrl?: { basePath?: string } }).nextUrl?.basePath
  if (basePath) headers.set(BASE_PATH_HEADER, basePath)
  else headers.delete(BASE_PATH_HEADER)
  const seed = marinerCookies(headers.get('cookie') ?? undefined)[SEED_COOKIE]
  if (seed !== undefined && SEED_PATTERN.test(seed)) return { headers }
  const drawn = newSeed()
  const cookie = headers.get('cookie')
  headers.set('cookie', cookie ? `${cookie}; ${SEED_COOKIE}=${drawn}` : `${SEED_COOKIE}=${drawn}`)
  return { headers, cookie: pageSeedCookie(drawn, new URL(request.url).protocol === 'https:') }
}

/**
 * The proxy for Mariner's islands: `export const proxy = marinerProxy` (or `return marinerProxy(request)` in your own).
 * Goes on to the page with the request's headers for the renders, and the seed cookie for a new visitor
 */
export const marinerProxy = (request: Request) => {
  const { headers, cookie } = marinerRequest(request)
  const response = NextResponse.next({ request: { headers } })
  if (cookie) response.headers.append('set-cookie', cookie)
  return response
}
