import fs from 'node:fs'
import type http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { createElement, Fragment } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DevServerNote } from '../server/dev/registry'
import type { RenderIslandsInput, RenderIslandsResult } from '../server/render/call'
import { type EndpointDouble, startEndpointDouble } from '../server/render/endpoint-double'
import type { RenderCallOptions } from '../server/render/service'
import { cssLink, embeddedCargo, embeddedState } from '../server/render/page'

// `next/headers.js` as a Server Component sees it: one object per request
let current = new Headers()
vi.mock('next/headers.js', () => ({ headers: () => Promise.resolve(current) }))

// The in-process renderer, made on first use: what was made (`dist`), and whether anything imported it at all
const renderers = vi.hoisted(() => ({ imported: false, made: [] as { options: unknown; close: () => void }[] }))
vi.mock('../server/render/renderer', () => {
  renderers.imported = true
  return {
    createMarinerRenderer: (options: unknown) => {
      const one = {
        options,
        renderIslands: () => Promise.reject(new Error('no such dir')),
        close: vi.fn(),
      }
      renderers.made.push(one)
      return one
    },
  }
})

const { createMariner } = await import('./index')

const SRC = 'https://cdn.test/mfe'

/** A renderer answering each island with its app's HTML, the call's context counting the calls */
const fakeRenderer = (delay = 0) => {
  const calls: RenderIslandsInput[] = []
  let gate: Promise<void> = Promise.resolve()
  const renderer = {
    calls,
    hold: () => {
      let open!: () => void
      gate = new Promise((resolve) => (open = resolve))
      return open
    },
    renderIslands: vi.fn(
      async (input: RenderIslandsInput, _options?: RenderCallOptions): Promise<RenderIslandsResult> => {
        const call = calls.push(input)
        await gate
        if (delay) await new Promise((resolve) => setTimeout(resolve, delay))
        const apps = [...new Set(input.islands.map((island) => island.app))]
        return {
          islands: input.islands.map(({ app, id, props }) => ({
            app,
            ...(id !== undefined && { id }),
            html: `<p>${app} ${JSON.stringify(props ?? {})}</p>`,
            attributes: { src: `${SRC}/${app}/navigator-a.js`, ssr: '' },
            ms: 1,
          })),
          head: input.context
            ? ''
            : apps.map((app) => cssLink(app, `${SRC}/${app}/style.css`, input.nonce)).join('') +
              (input.cargo
                ? Object.entries(input.cargo)
                    .map(([app, data]) => embeddedCargo(app, data))
                    .join('')
                : ''),
          context: `${apps.join('+')}#${call}`,
          cacheControl: 'no-store',
          cookies: [],
        }
      },
    ),
  }
  return renderer
}

const markup = (elements: Awaited<ReturnType<ReturnType<typeof createMariner>['MarinerIsland']>>) =>
  renderToStaticMarkup(createElement(Fragment, null, ...elements))

beforeEach(() => {
  current = new Headers({
    host: 'shop.test',
    cookie: 'mariner_seed=visitorseed; other=1',
    'mariner-url': 'https://shop.test/catalog/7?x=1',
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

describe('MarinerIsland', () => {
  it('renders the islands React meets in one pass in one call per app, with the request’s seed, URL and nonce', async () => {
    current.set('content-security-policy', "script-src 'nonce-abc' 'strict-dynamic'")
    const renderer = fakeRenderer()
    const { MarinerIsland } = createMariner({ renderer, base: '/catalog' })
    const [first, second, other] = await Promise.all([
      MarinerIsland({ name: 'shop', props: { a: 1 }, fallback: 'loading' }),
      MarinerIsland({ name: 'shop', id: 'two' }),
      MarinerIsland({ name: 'cart', className: 'side', loading: 'idle' }),
    ])
    expect(renderer.calls).toHaveLength(2)
    const shop = renderer.calls.find((call) => call.islands[0]!.app === 'shop')!
    expect(shop).toMatchObject({
      islands: [
        { app: 'shop', id: 'mariner-1', props: { a: 1 } },
        { app: 'shop', id: 'two' },
      ],
      request: { url: 'https://shop.test/catalog/7?x=1' },
      seed: 'visitorseed',
      nonce: 'abc',
      base: '/catalog',
    })
    expect(shop.request!.headers).toMatchObject({ host: 'shop.test', cookie: 'mariner_seed=visitorseed; other=1' })
    expect(shop.context).toBeUndefined()

    // The call's head before its first island, the HTML in the island
    expect(markup(first)).toBe(
      '<link rel="stylesheet" href="https://cdn.test/mfe/shop/style.css" data-mariner-css="shop" nonce="abc" data-precedence="mariner"/>' +
        '<mariner-island id="mariner-1" name="shop" props="{&quot;a&quot;:1}" src="https://cdn.test/mfe/shop/navigator-a.js" ssr=""><p>shop {"a":1}</p></mariner-island>',
    )
    expect(markup(second)).toBe(
      '<mariner-island id="two" name="shop" src="https://cdn.test/mfe/shop/navigator-a.js" ssr=""><p>shop {}</p></mariner-island>',
    )
    expect(markup(other)).toContain(
      '<mariner-island id="mariner-2" name="cart" loading="idle" class="side" src="https://cdn.test/mfe/cart/navigator-a.js" ssr="">',
    )
  })

  it('chains an app’s later islands to its earlier call: they carry its context, other apps never wait', async () => {
    const renderer = fakeRenderer()
    const { MarinerIsland } = createMariner({ renderer })
    const open = renderer.hold()
    const first = MarinerIsland({ name: 'shop' })
    await vi.waitFor(() => expect(renderer.calls).toHaveLength(1))
    // React meets these later (a boundary): shop's waits for its first call, cart's goes at once
    const late = MarinerIsland({ name: 'shop', id: 'late' })
    const cart = MarinerIsland({ name: 'cart' })
    await vi.waitFor(() => expect(renderer.calls).toHaveLength(2))
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(renderer.calls.map((call) => call.islands.map((island) => island.id))).toEqual([
      ['mariner-1'],
      ['mariner-2'],
    ])
    open()
    await Promise.all([first, late, cart])
    expect(renderer.calls.map((call) => [call.islands[0]!.id, call.context])).toEqual([
      ['mariner-1', undefined],
      ['mariner-2', undefined],
      ['late', 'shop#1'],
    ])
    // Its head part was the first call's
    expect(markup(await late)).toBe(
      '<mariner-island id="late" name="shop" src="https://cdn.test/mfe/shop/navigator-a.js" ssr=""><p>shop {}</p></mariner-island>',
    )
    // Another request: another page view
    current = new Headers({ host: 'shop.test' })
    await MarinerIsland({ name: 'shop' })
    expect(renderer.calls.at(-1)).toMatchObject({ islands: [{ id: 'mariner-1' }] })
    expect(renderer.calls.at(-1)).not.toHaveProperty('context')
    expect(renderer.calls.at(-1)!.request!.url).toBe('http://shop.test/')
  })

  it('draws one seed for a request without one, and says once that a canary’s cookie needs the proxy', async () => {
    current = new Headers({ host: 'shop.test', 'x-forwarded-proto': 'https' })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const renderer = fakeRenderer()
    renderer.renderIslands.mockImplementation(async (input) => ({
      islands: input.islands.map((island) => ({ app: island.app, attributes: {}, ms: 0 })),
      head: '',
      context: '',
      cacheControl: 'no-store',
      cookies: [`mariner_seed=${input.seed}; Path=/`],
    }))
    const { MarinerIsland } = createMariner({ renderer })
    await Promise.all([MarinerIsland({ name: 'shop' }), MarinerIsland({ name: 'cart' })])
    const seeds = renderer.renderIslands.mock.calls.map(([input]) => input.seed)
    expect(seeds[0]).toMatch(/^[\w-]{16}$/)
    expect(seeds[1]).toBe(seeds[0])
    expect(renderer.renderIslands.mock.calls[0]![0].request!.url).toBe('https://shop.test/')
    expect(warn.mock.calls.filter(([message]) => String(message).includes('marinerProxy'))).toHaveLength(1)
  })

  it('leaves an island its call failed to the browser: its fallback, no ssr', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const renderer = fakeRenderer()
    renderer.renderIslands.mockRejectedValueOnce(new Error('down'))
    const { MarinerIsland } = createMariner({ renderer })
    expect(markup(await MarinerIsland({ name: 'shop', fallback: 'the <shop>' }))).toBe(
      '<mariner-island id="mariner-1" name="shop">the &lt;shop&gt;</mariner-island>',
    )
    expect(warn).toHaveBeenCalledWith(
      "[mariner] next /catalog/7: shop's islands left to the browser:",
      expect.any(Error),
    )
    // The app's next call starts afresh
    await MarinerIsland({ name: 'shop' })
    expect(renderer.calls.at(-1)!.context).toBeUndefined()
  })

  it('writes a client-only island with no call, its cargo once, which the app’s later calls leave out', async () => {
    const renderer = fakeRenderer()
    const { MarinerIsland } = createMariner({ renderer })
    expect(markup(await MarinerIsland({ name: 'shop', ssr: false, cargo: { a: 1 } }))).toBe(
      '<script type="application/json" data-mariner="cargo" data-app="shop">{"a":1}</script><mariner-island id="mariner-1" name="shop"></mariner-island>',
    )
    expect(markup(await MarinerIsland({ name: 'shop', ssr: false, cargo: { a: 1 } }))).toBe(
      '<mariner-island id="mariner-2" name="shop"></mariner-island>',
    )
    expect(renderer.calls).toEqual([])
    await MarinerIsland({ name: 'shop' })
    expect(renderer.calls[0]).toMatchObject({ cargo: { shop: { a: 1 } }, embedded: ['shop'] })
  })

  it('follows an island’s redirect through Next’s with islandRedirects, as its basePath has it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const going = (target: string) => {
      const renderer = fakeRenderer()
      return {
        renderIslands: async (input: RenderIslandsInput, options?: RenderCallOptions) => {
          const result = await renderer.renderIslands(input, options)
          const islands = result.islands.map(({ html: _html, ...island }) => ({
            ...island,
            attributes: { src: island.attributes!.src! },
            error: `redirected to ${target}`,
            redirect: target,
          }))
          return { ...result, islands }
        },
      }
    }
    const digest = (target: string, options: { islandRedirects?: boolean } = { islandRedirects: true }) =>
      createMariner({ renderer: going(target), ...options })
        .MarinerIsland({ name: 'shop', fallback: 'loading' })
        .then(
          (elements) => markup(elements),
          (error: { digest?: string }) => error.digest,
        )
    const page = await digest('https://shop.test/login', {})
    expect(page).toContain('>loading</mariner-island>')
    // A redirect is no failure
    expect(warn).not.toHaveBeenCalled()

    expect(await digest('https://shop.test/login?to=7')).toBe('NEXT_REDIRECT;replace;/login?to=7;307;')
    expect(await digest('https://id.test/in')).toBe('NEXT_REDIRECT;replace;https://id.test/in;307;')
    // The page itself: nothing to follow
    expect(await digest('https://shop.test/catalog/7?x=1#top')).toContain('>loading</mariner-island>')
    // Next puts the app's basePath before a path
    current.set('mariner-base-path', '/catalog')
    expect(await digest('https://shop.test/catalog/8')).toBe('NEXT_REDIRECT;replace;/8;307;')
    expect(await digest('https://shop.test/catalog?a=1')).toBe('NEXT_REDIRECT;replace;/?a=1;307;')
    expect(await digest('https://shop.test/catalogue')).toBe('NEXT_REDIRECT;replace;http://shop.test/catalogue;307;')
    current.delete('mariner-base-path')
    expect(warn).not.toHaveBeenCalled()
    // Without marinerProxy the page's URL is not known: said once
    current.delete('mariner-url')
    expect(await digest('http://shop.test/login')).toContain('>loading</mariner-island>')
    expect(await digest('http://shop.test/login')).toContain('>loading</mariner-island>')
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]![0]).toContain('call marinerProxy')
    current.set('mariner-url', 'https://shop.test/catalog/7?x=1')

    // The Pages Router: for getServerSideProps to answer with
    const context = { req: { headers: { host: 'shop.test' } }, res: {}, resolvedUrl: '/account' } as never
    const pages = (target: string) =>
      createMariner({ renderer: going(target) }).pageIslands(context, [{ name: 'shop', fallback: 'loading' }])
    expect(await pages('http://shop.test/login')).toMatchObject({ redirect: '/login', islands: [{}] })
    expect(await pages('http://shop.test/account')).not.toHaveProperty('redirect')
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('refuses an island without an app and a base that is no path', async () => {
    const { MarinerIsland } = createMariner({ renderer: fakeRenderer() })
    await expect(MarinerIsland({ name: '' })).rejects.toThrow(TypeError)
    await expect(MarinerIsland({ name: 'shop', base: 'shop' })).rejects.toThrow(TypeError)
    expect(() => createMariner({ renderer: fakeRenderer(), base: 'x?y' })).toThrow(TypeError)
  })

  it('writes the runtime’s script with the request’s nonce (x-nonce, as Next’s recipe sets it)', async () => {
    current.set('x-nonce', 'n0nce')
    const { MarinerRuntime } = createMariner({
      renderer: fakeRenderer(),
      origin: 'https://cdn.test',
      rootBase: '/mfe/',
    })
    expect(renderToStaticMarkup(await MarinerRuntime())).toBe(
      '<script type="module" async="" src="https://cdn.test/mfe/mariner-island.js" nonce="n0nce"></script>',
    )
  })
})

describe('under Trusted Types (require-trusted-types-for)', () => {
  const POLICY = "script-src 'nonce-abc' 'strict-dynamic'; require-trusted-types-for 'script'; trusted-types mariner"

  /** A renderer whose head adds each app's Lighthouse state script after its cargo */
  const stateRenderer = () => {
    const renderer = fakeRenderer()
    const plain = renderer.renderIslands.getMockImplementation()!
    renderer.renderIslands.mockImplementation(async (input, options) => {
      const result = await plain(input, options)
      const apps = [...new Set(input.islands.map((island) => island.app))]
      return { ...result, head: result.head + apps.map((app) => embeddedState(app, { [`${app}:n`]: 1 })).join('') }
    })
    return renderer
  }

  it('gives a client navigation’s islands no innerHTML: mounted in the browser, the cargo in a template', async () => {
    current.set('content-security-policy', POLICY)
    current.set('sec-fetch-mode', 'cors')
    const renderer = stateRenderer()
    const { MarinerIsland } = createMariner({ renderer })
    const [shop, client] = await Promise.all([
      MarinerIsland({ name: 'shop', props: { a: 1 }, fallback: 'the <shop>', cargo: { n: 2 } }),
      MarinerIsland({ name: 'cart', ssr: false, cargo: { c: 3 }, fallback: 'cart' }),
    ])
    // Rendered all the same (the seed, the release, the cargo): only the elements differ
    expect(renderer.calls).toHaveLength(1)
    expect(markup(shop)).toBe(
      '<link rel="stylesheet" href="https://cdn.test/mfe/shop/style.css" data-mariner-css="shop" nonce="abc" data-precedence="mariner"/>' +
        '<template data-mariner="cargo" data-app="shop" data-json="{&quot;n&quot;:2}"></template>' +
        '<mariner-island id="mariner-1" name="shop" props="{&quot;a&quot;:1}" src="https://cdn.test/mfe/shop/navigator-a.js">the &lt;shop&gt;</mariner-island>',
    )
    expect(markup(client)).toBe(
      '<template data-mariner="cargo" data-app="cart" data-json="{&quot;c&quot;:3}"></template>' +
        '<mariner-island id="mariner-2" name="cart">cart</mariner-island>',
    )
    // No element React would write through innerHTML
    for (const element of [...shop, ...client]) {
      expect(element.type).not.toBe('script')
      expect((element.props as Record<string, unknown>).dangerouslySetInnerHTML).toBeUndefined()
    }
  })

  it('keeps a first load’s HTML (React hydrates it), and follows the option over the request’s policy', async () => {
    current.set('content-security-policy', POLICY)
    current.set('sec-fetch-mode', 'navigate')
    const first = createMariner({ renderer: stateRenderer() })
    const loaded = markup(await first.MarinerIsland({ name: 'shop', cargo: { n: 2 } }))
    expect(loaded).toContain('ssr=""><p>shop {}</p></mariner-island>')
    expect(loaded).toContain('<script type="application/json" data-mariner="cargo" data-app="shop">{"n":2}</script>')
    expect(loaded).toContain('data-mariner="lighthouse"')

    // A client navigation with trustedTypes: false: as it was
    current = new Headers({ 'content-security-policy': POLICY, 'sec-fetch-mode': 'cors' })
    const off = createMariner({ renderer: stateRenderer(), trustedTypes: false })
    expect(markup(await off.MarinerIsland({ name: 'shop' }))).toContain('ssr=""><p>shop {}</p>')

    // A policy the request does not carry (a header of next.config's): trustedTypes: true
    current = new Headers({ 'sec-fetch-mode': 'cors' })
    expect(markup(await createMariner({ renderer: stateRenderer() }).MarinerIsland({ name: 'shop' }))).toContain(
      'ssr=""><p>shop {}</p>',
    )
    current = new Headers({ 'sec-fetch-mode': 'same-origin' })
    const on = markup(
      await createMariner({ renderer: stateRenderer(), trustedTypes: true }).MarinerIsland({ name: 'shop' }),
    )
    expect(on).toContain(
      '<mariner-island id="mariner-1" name="shop" src="https://cdn.test/mfe/shop/navigator-a.js"></mariner-island>',
    )
    expect(on).not.toContain('<script')

    // No Fetch Metadata (no browser): the document's HTML
    current = new Headers({ 'content-security-policy': POLICY })
    expect(markup(await createMariner({ renderer: stateRenderer() }).MarinerIsland({ name: 'shop' }))).toContain(
      'ssr=""><p>shop {}</p>',
    )
  })

  it('gives a Pages Router client navigation’s data the same views', async () => {
    const renderer = stateRenderer()
    const res = { getHeader: () => undefined, setHeader: () => {} } as unknown as http.ServerResponse
    const req = (mode: string) =>
      ({
        url: '/_next/data/b/legacy.json',
        headers: { host: 'shop.test', 'content-security-policy': POLICY, 'sec-fetch-mode': mode },
      }) as unknown as http.IncomingMessage
    const { pageIslands } = createMariner({ renderer })
    const islands = [{ name: 'shop', cargo: { n: 2 }, fallback: 'shop' }]
    const navigated = await pageIslands({ req: req('cors'), res, resolvedUrl: '/legacy' }, islands)
    expect(navigated.islands[0]).toMatchObject({ trustedTypes: true, fallback: 'shop' })
    expect(navigated.islands[0]!.html).toBeUndefined()
    expect(navigated.islands[0]!.attributes.ssr).toBeUndefined()
    expect(navigated.islands[0]!.head.map((tag) => tag.tag)).toEqual(['link', 'template'])
    expect(JSON.parse(JSON.stringify(navigated))).toEqual(navigated)
    const loaded = await pageIslands({ req: req('navigate'), res, resolvedUrl: '/legacy' }, islands)
    expect(loaded.islands[0]!.html).toBe('<p>shop {}</p>')
    expect(loaded.islands[0]!.head.map((tag) => tag.tag)).toEqual(['link', 'script', 'script'])
  })
})

describe('pageIslands', () => {
  it('renders a Pages Router page’s islands in one call, sets the seed cookie and gives JSON-safe data', async () => {
    const renderer = fakeRenderer()
    renderer.renderIslands.mockImplementation(async (input) => ({
      islands: input.islands.map(({ app, id }) => ({
        app,
        ...(id && { id }),
        html: `<p>${app}</p>`,
        attributes: { src: `${SRC}/${app}/navigator-a.js`, ssr: '' },
        ms: 1,
      })),
      head: cssLink('shop', `${SRC}/shop/style.css`),
      context: '',
      cacheControl: 'no-store',
      cookies: ['mariner_seed=drawn; Path=/'],
    }))
    const headers: Record<string, string> = {}
    const res = {
      getHeader: (name: string) => headers[name.toLowerCase()],
      setHeader: (name: string, value: string | string[]) => (headers[name.toLowerCase()] = String(value)),
    } as unknown as http.ServerResponse
    res.setHeader('Set-Cookie', 'session=1')
    const req = { url: '/_next/data/b/legacy.json', headers: { host: 'shop.test' } } as unknown as http.IncomingMessage
    const { pageIslands } = createMariner({ renderer, origin: 'https://cdn.test', rootBase: 'mfe' })
    const data = await pageIslands({ req, res, resolvedUrl: '/legacy?x=1' }, [
      { name: 'cart', ssr: false, cargo: { n: 1 }, fallback: 'cart' },
      { name: 'shop', props: { a: 1 } },
      { name: 'who', cargo: { user: 'Ada' } },
    ])
    expect(renderer.renderIslands).toHaveBeenCalledTimes(1)
    expect(renderer.renderIslands.mock.calls[0]![0]).toMatchObject({
      islands: [
        { app: 'shop', id: 'mariner-2', props: { a: 1 } },
        { app: 'who', id: 'mariner-3' },
      ],
      request: { url: 'http://shop.test/legacy?x=1' },
      cargo: { cart: { n: 1 }, who: { user: 'Ada' } },
    })
    expect(renderer.renderIslands.mock.calls[0]![1]).toEqual({ context: false })
    expect(headers['set-cookie']).toBe('session=1,mariner_seed=drawn; Path=/')
    // What getServerSideProps returns: no undefined anywhere
    expect(JSON.parse(JSON.stringify(data))).toEqual(data)
    expect(data.runtime).toBe('https://cdn.test/mfe/mariner-island.js')
    expect(data.islands.map((island) => [island.id, island.html, island.head.map((tag) => tag.tag)])).toEqual([
      ['mariner-1', undefined, ['script']],
      ['mariner-2', '<p>shop</p>', ['link']],
      ['mariner-3', '<p>who</p>', []],
    ])
    expect(data.islands[0]!.fallback).toBe('cart')
  })
})

describe('over HTTP (url, MARINER_RENDER_URL)', () => {
  let endpoint: EndpointDouble
  beforeAll(async () => {
    endpoint = await startEndpointDouble({ secret: 's3cret' })
  })
  afterAll(() => endpoint.close())
  beforeEach(() => {
    endpoint.calls.length = 0
  })

  it('renders the islands of one pass in one call per app to the endpoint, chained by its context', async () => {
    current.set('content-security-policy', "script-src 'nonce-abc'")
    current.set('authorization', 'Basic visitor')
    const { MarinerIsland, MarinerRuntime } = createMariner({ url: endpoint.url, secret: 's3cret', base: '/catalog' })
    const [first, second, cart] = await Promise.all([
      MarinerIsland({ name: 'shop', props: { a: 1 } }),
      MarinerIsland({ name: 'shop', id: 'two' }),
      MarinerIsland({ name: 'cart' }),
    ])
    expect(endpoint.calls).toHaveLength(2)
    const shop = endpoint.calls.find((call) => call.body.islands[0]!.app === 'shop')!
    expect(shop.headers.authorization).toBe('Bearer s3cret')
    expect(shop.body).toMatchObject({
      islands: [
        { app: 'shop', id: 'mariner-1', props: { a: 1 } },
        { app: 'shop', id: 'two' },
      ],
      request: { url: 'https://shop.test/catalog/7?x=1', headers: { cookie: 'mariner_seed=visitorseed; other=1' } },
      seed: 'visitorseed',
      nonce: 'abc',
      base: '/catalog',
    })
    // The visitor's other headers stay here
    expect(Object.keys(shop.body.request!.headers!)).toEqual(['cookie'])
    expect(markup(first)).toBe(
      '<link rel="stylesheet" href="https://cdn.test/mfe/shop/style.css" data-mariner-css="shop" nonce="abc" data-precedence="mariner"/>' +
        '<mariner-island id="mariner-1" name="shop" props="{&quot;a&quot;:1}" src="https://cdn.test/mfe/shop/navigator-a.js" ssr=""><p>shop {"a":1}</p></mariner-island>',
    )
    expect(markup(second)).toBe(
      '<mariner-island id="two" name="shop" src="https://cdn.test/mfe/shop/navigator-a.js" ssr=""><p>shop {}</p></mariner-island>',
    )
    expect(markup(cart)).toContain('<p>cart {}</p>')

    // A later island of the app (a Suspense boundary): its call carries the first one's context, no head part again
    const later = await MarinerIsland({ name: 'shop', id: 'three' })
    expect(endpoint.calls[2]!.body.context).toBe('apps:shop')
    expect(markup(later)).toBe(
      '<mariner-island id="three" name="shop" src="https://cdn.test/mfe/shop/navigator-a.js" ssr=""><p>shop {}</p></mariner-island>',
    )
    // The runtime's script from the root base the URL names
    expect(renderToStaticMarkup(await MarinerRuntime())).toBe(
      '<script type="module" async="" src="/mfe/mariner-island.js" nonce="abc"></script>',
    )
    // Nothing of the in-process renderer was loaded
    expect(renderers.imported).toBe(false)
  })

  it('takes the endpoint, its secret and timeout from the environment; the options win', async () => {
    vi.stubEnv('MARINER_RENDER_URL', endpoint.url)
    vi.stubEnv('MARINER_RENDER_SECRET', 's3cret')
    vi.stubEnv('MARINER_RENDER_TIMEOUT', '0.1')
    const { MarinerIsland } = createMariner({ origin: 'https://cdn.test' })
    expect(markup(await MarinerIsland({ name: 'shop' }))).toContain('<p>shop {}</p>')
    expect(endpoint.calls[0]!.headers.authorization).toBe('Bearer s3cret')

    // 100 ms from the environment: a slow answer is too late, the island falls back
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    current = new Headers({ host: 'shop.test', 'mariner-url': 'https://shop.test/slow' })
    expect(markup(await MarinerIsland({ name: 'shop', props: { delay: 500 } }))).toBe(
      '<mariner-island id="mariner-1" name="shop" props="{&quot;delay&quot;:500}"></mariner-island>',
    )
    expect(String(warn.mock.calls[0]![1])).toContain('did not answer within 100 ms')
    // The option's secret over the environment's
    const wrong = createMariner({ secret: 'wrong' })
    current = new Headers({ host: 'shop.test', 'mariner-url': 'https://shop.test/wrong' })
    expect(markup(await wrong.MarinerIsland({ name: 'shop' }))).not.toContain('ssr')
    expect(String(warn.mock.calls[1]![1])).toContain('answered 401')
  })

  it('leaves every island of a page view to the browser when the endpoint fails, with one warning', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { MarinerIsland } = createMariner({ url: endpoint.url, secret: 's3cret' })
    const islands = await Promise.all([
      MarinerIsland({ name: 'shop', props: { status: 500 }, fallback: 'shop…' }),
      MarinerIsland({ name: 'cart', props: { answer: 'text' }, fallback: 'cart…' }),
    ])
    expect(islands.map(markup)).toEqual([
      '<mariner-island id="mariner-1" name="shop" props="{&quot;status&quot;:500}">shop…</mariner-island>',
      '<mariner-island id="mariner-2" name="cart" props="{&quot;answer&quot;:&quot;text&quot;}">cart…</mariner-island>',
    ])
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]![0]).toMatch(
      /^\[mariner\] next \/catalog\/7: (shop|cart)'s islands left to the browser:$/,
    )
  })

  it('without an endpoint renders nothing: the islands mount in the browser, one warning in the process', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { MarinerIsland, pageIslands } = createMariner()
    expect(markup(await MarinerIsland({ name: 'shop', fallback: 'shop…' }))).toBe(
      '<mariner-island id="mariner-1" name="shop">shop…</mariner-island>',
    )
    current = new Headers({ host: 'shop.test' })
    await MarinerIsland({ name: 'shop' })
    const req = { url: '/legacy', headers: { host: 'shop.test' } } as unknown as http.IncomingMessage
    const res = { getHeader: () => undefined, setHeader: () => {} } as unknown as http.ServerResponse
    const data = await pageIslands({ req, res }, [{ name: 'shop' }])
    expect(data.islands[0]!.attributes).toEqual({})
    expect(data.islands[0]!.html).toBeUndefined()
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]![0]).toMatch(/no render endpoint/)
  })

  it('renders a Pages Router page in one call, the seed cookie the endpoint drew set on the response', async () => {
    const headers: Record<string, string> = {}
    const res = {
      getHeader: (name: string) => headers[name.toLowerCase()],
      setHeader: (name: string, value: string | string[]) => (headers[name.toLowerCase()] = String(value)),
    } as unknown as http.ServerResponse
    const req = { url: '/legacy', headers: { host: 'shop.test' } } as unknown as http.IncomingMessage
    const { pageIslands } = createMariner({ url: endpoint.url, secret: 's3cret' })
    const data = await pageIslands({ req, res }, [{ name: 'shop', props: { a: 1 } }])
    expect(endpoint.calls).toHaveLength(1)
    expect(data.islands[0]!.html).toBe('<p>shop {"a":1}</p>')
    expect(data.islands[0]!.attributes).toMatchObject({ src: 'https://cdn.test/mfe/shop/navigator-a.js', ssr: '' })
    expect(headers['set-cookie']).toBe(`mariner_seed=${endpoint.calls[0]!.body.seed}; Path=/; SameSite=Lax`)
  })

  it('refuses dist and url together', () => {
    expect(() => createMariner({ dist: 'dist', url: endpoint.url })).toThrow(/dist and url are both given/)
    expect(() => createMariner({ url: 'mariner:3000' })).toThrow(/url is the http\(s\) URL/)
  })
})

describe('over a Unix domain socket (socket, MARINER_RENDER_SOCKET)', () => {
  it('calls the endpoint on the socket in Node’s runtime; the edge runtime calls the URL with one warning', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mnx-'))
    const socket = path.join(dir, 'r.sock')
    const onSocket = await startEndpointDouble({ secret: 's3cret', socket })
    const overTcp = await startEndpointDouble({ secret: 's3cret' })
    try {
      // The option, then the environment
      const { MarinerIsland } = createMariner({ url: onSocket.url, secret: 's3cret', socket })
      expect(markup(await MarinerIsland({ name: 'shop', props: { a: 1 } }))).toContain('<p>shop {"a":1}</p>')
      vi.stubEnv('MARINER_RENDER_URL', 'https://mariner.test/mfe/_mariner/render')
      vi.stubEnv('MARINER_RENDER_SECRET', 's3cret')
      vi.stubEnv('MARINER_RENDER_SOCKET', socket)
      current = new Headers({ host: 'shop.test', 'mariner-url': 'https://shop.test/two' })
      expect(markup(await createMariner().MarinerIsland({ name: 'cart' }))).toContain('<p>cart {}</p>')
      expect(onSocket.calls.map((call) => [call.body.islands[0]!.app, call.headers.host])).toEqual([
        ['shop', 'mariner.test'],
        ['cart', 'mariner.test'],
      ])

      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const edge = await import('./edge')
      const onEdge = edge.createMariner({ url: overTcp.url, secret: 's3cret' })
      for (const page of ['/three', '/four']) {
        current = new Headers({ host: 'shop.test', 'mariner-url': `https://shop.test${page}` })
        expect(markup(await onEdge.MarinerIsland({ name: 'shop' }))).toContain('<p>shop {}</p>')
      }
      expect(overTcp.calls).toHaveLength(2)
      expect(onSocket.calls).toHaveLength(2)
      expect(warn).toHaveBeenCalledTimes(1)
      expect(warn.mock.calls[0]![0]).toMatch(/next: MARINER_RENDER_SOCKET \(socket\) needs Node's runtime/)
    } finally {
      vi.unstubAllEnvs()
      await onSocket.close()
      await overTcp.close()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('in process (dist)', () => {
  it('imports the renderer on first use, one per options in a process until closed', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.stubEnv('MARINER_RENDER_URL', 'https://ignored.test/_mariner/render')
    const first = createMariner({ dist: '/nowhere/dist', rootBase: 'mfe' })
    const second = createMariner({ dist: '/nowhere/dist', rootBase: 'mfe' })
    const other = createMariner({ dist: '/nowhere/dist', rootBase: 'other' })
    expect(renderers.made).toHaveLength(0)
    // Each falls back with the renderer's error: no dir there
    expect(markup(await first.MarinerIsland({ name: 'shop', fallback: 'shop…' }))).toBe(
      '<mariner-island id="mariner-1" name="shop">shop…</mariner-island>',
    )
    expect(String(warn.mock.calls[0]![1])).toContain('no such dir')
    current = new Headers({ host: 'shop.test' })
    await second.MarinerIsland({ name: 'shop' })
    expect(renderers.made).toHaveLength(1)
    expect(renderers.made[0]!.options).toEqual({ dist: '/nowhere/dist', rootBase: 'mfe' })
    await other.MarinerIsland({ name: 'shop' })
    expect(renderers.made).toHaveLength(2)
    first.close()
    await vi.waitFor(() => expect(renderers.made[0]!.close).toHaveBeenCalled())
    const again = createMariner({ dist: '/nowhere/dist', rootBase: 'mfe' })
    current = new Headers({ host: 'shop.test' })
    await again.MarinerIsland({ name: 'shop' })
    expect(renderers.made).toHaveLength(3)
    again.close()
  })

  it('shares a renderer for a cache store`s spec, never for a store object (its methods are no JSON)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const before = renderers.made.length
    const spec = { dist: '/nowhere/dist', rootBase: 'kept', cache: { store: 'fs:/nowhere/cache' } }
    const one = createMariner(spec)
    const two = createMariner({ ...spec, cache: { ...spec.cache } })
    await one.MarinerIsland({ name: 'shop' })
    current = new Headers({ host: 'shop.test' })
    await two.MarinerIsland({ name: 'shop' })
    expect(renderers.made).toHaveLength(before + 1)
    const store = { getItem: async () => null, setItem: async () => {} }
    const objects = [
      createMariner({ dist: '/nowhere/dist', rootBase: 'kept', cache: { store } }),
      createMariner({ dist: '/nowhere/dist', rootBase: 'kept', cache: { store: { ...store } } }),
    ]
    for (const mariner of objects) {
      current = new Headers({ host: 'shop.test' })
      await mariner.MarinerIsland({ name: 'shop' })
    }
    expect(renderers.made).toHaveLength(before + 3)
    for (const mariner of [one, ...objects]) mariner.close()
  })
})

describe('in the edge runtime (edge.ts: the edge-light condition)', () => {
  it('renders over HTTP; dist leaves the islands to the browser with one warning, never loading the renderer', async () => {
    const made = renderers.made.length
    const edge = await import('./edge')
    const endpoint = await startEndpointDouble({ secret: 's3cret' })
    try {
      const { MarinerIsland } = edge.createMariner({ url: endpoint.url, secret: 's3cret' })
      expect(markup(await MarinerIsland({ name: 'shop', props: { a: 1 } }))).toContain('<p>shop {"a":1}</p>')
      expect(endpoint.calls).toHaveLength(1)
    } finally {
      await endpoint.close()
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const inProcess = edge.createMariner({ dist: '/nowhere/dist', rootBase: 'mfe' })
    for (const path of ['/one', '/two']) {
      current = new Headers({ host: 'shop.test', 'mariner-url': `https://shop.test${path}` })
      expect(markup(await inProcess.MarinerIsland({ name: 'shop', fallback: 'shop…' }))).toBe(
        '<mariner-island id="mariner-1" name="shop">shop…</mariner-island>',
      )
    }
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]![0]).toMatch(/dist renders in Node’s runtime only/)
    expect(() => edge.createMariner({ dist: 'dist', url: 'https://mariner.test/_mariner/render' })).toThrow(
      /dist and url are both given/,
    )
    expect(renderers.made).toHaveLength(made)
  })
})

describe('in development (next dev): a running sail dev', () => {
  let endpoint: EndpointDouble
  beforeAll(async () => {
    endpoint = await startEndpointDouble({ rootBase: 'mfe', origin: 'http://localhost:3000' })
  })
  afterAll(() => endpoint.close())
  beforeEach(() => {
    endpoint.calls.length = 0
  })

  /** The double as a noted sail dev: its origin and root base */
  const noted = (): DevServerNote => ({
    v: 1,
    pid: process.pid,
    url: new URL(endpoint.url).origin,
    rootBase: 'mfe',
    cwd: process.cwd(),
    started: 1,
  })

  it('renders through it (no secret), and the runtime is its importmap.js, which loads the island runtime', async () => {
    vi.stubEnv('NODE_ENV', 'development')
    vi.stubEnv('MARINER_RENDER_SECRET', 'not for sail dev')
    current.set('x-nonce', 'abc')
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const { createMarinerWith } = await import('./create')
    const found = vi.fn((_rootBase?: string) => noted())
    const { MarinerIsland, MarinerRuntime, pageIslands } = createMarinerWith({}, undefined, undefined, found)
    expect(markup(await MarinerIsland({ name: 'shop', props: { a: 1 } }))).toContain(
      '<mariner-island id="mariner-1" name="shop" props="{&quot;a&quot;:1}" src="http://localhost:3000/mfe/shop/navigator-a.js" ssr=""><p>shop {"a":1}</p></mariner-island>',
    )
    expect(endpoint.calls).toHaveLength(1)
    expect(endpoint.calls[0]!.headers.authorization).toBeUndefined()
    expect(found).toHaveBeenCalledWith(undefined)
    // A classic script, async (React hoists it once): the map and React's preamble before the runtime it loads
    const origin = new URL(endpoint.url).origin
    expect(renderToStaticMarkup(await MarinerRuntime())).toBe(
      `<script async="" src="${origin}/mfe/importmap.js?island" nonce="abc"></script>`,
    )
    expect(log.mock.calls).toEqual([
      [`[mariner] next: the islands render with sail dev at ${origin}/mfe (its sources)`],
    ])
    const req = { url: '/legacy', headers: { host: 'shop.test' } } as unknown as http.IncomingMessage
    const res = { getHeader: () => undefined, setHeader: () => {} } as unknown as http.ServerResponse
    const data = await pageIslands({ req, res }, [{ name: 'shop' }])
    expect(data).toMatchObject({ runtime: `${origin}/mfe/importmap.js?island`, dev: true })
    const pages = await import('./pages')
    expect(renderToStaticMarkup(pages.MarinerRuntime({ data }))).toBe(
      `<script async="" src="${origin}/mfe/importmap.js?island"></script>`,
    )
  })

  it('with none running: dist in process, else nothing with one warning; found later, used', async () => {
    vi.stubEnv('NODE_ENV', 'development')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const { createMarinerWith } = await import('./create')
    const running: { note?: DevServerNote } = {}
    const find = (rootBase?: string) => (rootBase === 'mfe' ? running.note : undefined)
    const inProcess = fakeRenderer()
    const withDist = createMarinerWith(
      { dist: '/work/mfe/dist', rootBase: 'mfe' },
      () => Promise.resolve({ createMarinerRenderer: () => inProcess as never }),
      undefined,
      find,
    )
    expect(markup(await withDist.MarinerIsland({ name: 'shop' }))).toContain('https://cdn.test/mfe/shop/navigator-a.js')
    expect(renderToStaticMarkup(await withDist.MarinerRuntime())).toBe(
      '<script type="module" async="" src="/mfe/mariner-island.js"></script>',
    )
    expect(warn).not.toHaveBeenCalled()
    withDist.close()

    const without = createMarinerWith({ rootBase: 'mfe' }, undefined, undefined, find)
    for (const path of ['/one', '/two']) {
      current = new Headers({ host: 'shop.test', 'mariner-url': `https://shop.test${path}` })
      expect(markup(await without.MarinerIsland({ name: 'shop', fallback: 'shop…' }))).toBe(
        '<mariner-island id="mariner-1" name="shop">shop…</mariner-island>',
      )
    }
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]![0]).toMatch(/no sail dev runs on this machine/)
    // Started now: the next request renders through it
    running.note = noted()
    current = new Headers({ host: 'shop.test', 'mariner-url': 'https://shop.test/three' })
    expect(markup(await without.MarinerIsland({ name: 'shop' }))).toContain('<p>shop {}</p>')
    expect(endpoint.calls).toHaveLength(1)
  })

  it('not with an endpoint of its own (url, MARINER_RENDER_URL), dev: false, or outside development', async () => {
    const { createMarinerWith } = await import('./create')
    const find = vi.fn(() => noted())
    vi.stubEnv('NODE_ENV', 'development')
    const elsewhere = await startEndpointDouble({ rootBase: 'other' })
    try {
      await createMarinerWith({ url: elsewhere.url }, undefined, undefined, find).MarinerIsland({ name: 'shop' })
      vi.stubEnv('MARINER_RENDER_URL', elsewhere.url)
      await createMarinerWith({}, undefined, undefined, find).MarinerIsland({ name: 'shop' })
      vi.unstubAllEnvs()
      vi.stubEnv('NODE_ENV', 'development')
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      await createMarinerWith({ url: elsewhere.url, dev: false }, undefined, undefined, find).MarinerIsland({
        name: 'shop',
      })
      vi.stubEnv('NODE_ENV', 'production')
      await createMarinerWith({ url: elsewhere.url }, undefined, undefined, find).MarinerIsland({ name: 'shop' })
      expect(elsewhere.calls).toHaveLength(4)
    } finally {
      await elsewhere.close()
    }
    expect(find).not.toHaveBeenCalled()
    expect(endpoint.calls).toHaveLength(0)
  })

  it('finds it by its note (createMariner, Node’s entry)', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-next-dev-'))
    vi.stubEnv('TMPDIR', tmp)
    vi.stubEnv('NODE_ENV', 'development')
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const { noteDevServer } = await import('../server/dev/registry')
    const remove = noteDevServer({ url: new URL(endpoint.url).origin, rootBase: 'mfe', cwd: process.cwd() })
    try {
      const { MarinerIsland } = createMariner()
      expect(markup(await MarinerIsland({ name: 'shop' }))).toContain('<p>shop {}</p>')
      expect(endpoint.calls).toHaveLength(1)
    } finally {
      remove()
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
