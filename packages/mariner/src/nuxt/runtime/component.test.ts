// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSSRApp, defineComponent, h, nextTick, onServerPrefetch, shallowRef } from 'vue'
import { renderToString } from 'vue/server-renderer'
import type { HeadTag } from '../../next/head'
import { NUXT_CONTEXT, type NuxtIslandAnswer, type NuxtIslandRequest } from '../context'
import { createIslandComponent, type HeadInput, headInput, type NuxtComposables } from './component'

/** Nuxt's composables as the component uses them: `useAsyncData` over a payload, `useHead` recorded */
const composables = (mode: 'server' | 'browser', payload: Record<string, unknown>, event?: unknown) => {
  const heads: (() => HeadInput)[] = []
  const navigations: unknown[][] = []
  let inContext = false
  const nuxtApp = {
    runWithContext: (run: () => unknown) => {
      inContext = true
      try {
        return run()
      } finally {
        inContext = false
      }
    },
  }
  const nuxt: NuxtComposables = {
    navigateTo: (...given) => navigations.push([...given, inContext]),
    useAsyncData: (key, handler) => {
      const data = shallowRef<unknown>(payload[key] ?? null)
      if (mode === 'server') {
        onServerPrefetch(async () => {
          data.value = payload[key] = await handler(nuxtApp)
        })
      } else if (!(key in payload)) {
        // A client-side navigation: Nuxt runs the handler in the browser
        void handler(nuxtApp).then((value) => (data.value = value))
      }
      return { data }
    },
    useHead: (input) => heads.push(input),
    useRequestEvent: () => event as ReturnType<NuxtComposables['useRequestEvent']>,
  }
  return { nuxt, heads, navigations }
}

/** The request's Mariner server: each island answered with its app's HTML and a head part */
const fakeServer = () => {
  const requests: NuxtIslandRequest[] = []
  const server = {
    requests,
    island: vi.fn(async (_event: unknown, request: NuxtIslandRequest): Promise<NuxtIslandAnswer> => {
      requests.push(request)
      if (request.ssr === false) {
        return { attributes: {}, head: [{ tag: 'script', attributes: { type: 'application/json' }, text: '{}' }] }
      }
      return {
        attributes: { src: `/mfe/${request.name}/navigator-a.js`, ssr: '' },
        html: `<p class="app">${request.name} ${JSON.stringify(request.props ?? {})}</p>`,
        head: [{ tag: 'link', attributes: { rel: 'stylesheet', href: `/mfe/${request.name}/style.css` } }],
      }
    }),
  }
  return server
}

const Page = (Island: ReturnType<typeof createIslandComponent>) =>
  defineComponent({
    setup: () => () =>
      h('main', [
        h(Island, { name: 'shop', props: { n: 1 }, fallback: 'loading the shop' }),
        h('p', 'between'),
        h(Island, { name: 'cart', id: 'cart', loading: 'idle', cargo: { items: 2 }, base: '/shop' }),
      ]),
  })

const serverRender = async (page = Page) => {
  const server = fakeServer()
  const payload: Record<string, unknown> = {}
  const { nuxt, heads } = composables('server', payload, { context: { [NUXT_CONTEXT]: server } })
  const html = await renderToString(createSSRApp(page(createIslandComponent(nuxt))))
  return { html, payload, server, heads: heads.map((head) => head()) }
}

afterEach(() => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('<MarinerIsland> on the server', () => {
  it('renders each island’s HTML in its element, its attributes in the payload and its head part through useHead', async () => {
    const { html, payload, server, heads } = await serverRender()
    expect(server.requests).toEqual([
      { name: 'shop', id: 'mariner-v-0', props: { n: 1 } },
      { name: 'cart', id: 'cart', cargo: { items: 2 }, base: '/shop' },
    ])
    expect(server.island.mock.calls[0]![0]).toEqual({ context: { [NUXT_CONTEXT]: server } })
    expect(html).toBe(
      '<main><mariner-island id="mariner-v-0" name="shop" src="/mfe/shop/navigator-a.js" ssr props="{&quot;n&quot;:1}" data-allow-mismatch>' +
        '<p class="app">shop {"n":1}</p></mariner-island><p>between</p>' +
        '<mariner-island id="cart" name="cart" loading="idle" src="/mfe/cart/navigator-a.js" ssr data-allow-mismatch>' +
        '<p class="app">cart {}</p></mariner-island></main>',
    )
    // The payload carries the attributes, never the HTML
    expect(payload).toEqual({
      'mariner:shop:mariner-v-0': { attributes: { src: '/mfe/shop/navigator-a.js', ssr: '' } },
      'mariner:cart:cart': { attributes: { src: '/mfe/cart/navigator-a.js', ssr: '' } },
    })
    expect(heads).toEqual([
      { link: [{ rel: 'stylesheet', href: '/mfe/shop/style.css' }] },
      { link: [{ rel: 'stylesheet', href: '/mfe/cart/style.css' }] },
    ])
  })

  it('redirects the page through navigateTo, in Nuxt’s context, when the island did', async () => {
    const server = fakeServer()
    server.island.mockResolvedValueOnce({ attributes: { src: '/a.js' }, head: [], redirect: '/login?to=7' })
    const { nuxt, navigations } = composables('server', {}, { context: { [NUXT_CONTEXT]: server } })
    await renderToString(createSSRApp(Page(createIslandComponent(nuxt))))
    expect(navigations).toEqual([['/login?to=7', { external: true, redirectCode: 302 }, true]])
  })

  it('asks for a client-only island’s cargo alone (ssr: false): the fallback, no HTML or src', async () => {
    const { html, server, heads } = await serverRender((Island) =>
      defineComponent({ setup: () => () => h(Island, { name: 'cart', ssr: false, cargo: 1, fallback: 'later' }) }),
    )
    expect(server.requests).toEqual([{ name: 'cart', id: 'mariner-v-0', cargo: 1, ssr: false }])
    expect(html).toBe('<mariner-island id="mariner-v-0" name="cart" data-allow-mismatch>later</mariner-island>')
    expect(heads).toEqual([{ script: [{ type: 'application/json', innerHTML: '{}' }] }])
  })

  it('renders the fallback when the request has no Mariner server (the module’s plugin not there)', async () => {
    const payload: Record<string, unknown> = {}
    const { nuxt, heads } = composables('server', payload, { context: {} })
    const html = await renderToString(createSSRApp(Page(createIslandComponent(nuxt))))
    expect(html).toBe(
      '<main><mariner-island id="mariner-v-0" name="shop" props="{&quot;n&quot;:1}" data-allow-mismatch>loading the shop</mariner-island>' +
        '<p>between</p><mariner-island id="cart" name="cart" loading="idle" data-allow-mismatch></mariner-island></main>',
    )
    expect(payload).toEqual({ 'mariner:shop:mariner-v-0': null, 'mariner:cart:cart': null })
    expect(heads).toEqual([])
  })

  it('refuses an island without its app', async () => {
    const { nuxt } = composables('server', {}, undefined)
    const Island = createIslandComponent(nuxt)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await expect(
      renderToString(createSSRApp(defineComponent({ setup: () => () => h(Island, { name: '' }) }))),
    ).rejects.toThrow(/needs its app as name/)
    warn.mockRestore()
  })
})

describe('<MarinerIsland> in the browser', () => {
  it('hydrates without touching what the server rendered inside the element, nor reporting a mismatch', async () => {
    const { html, payload } = await serverRender()
    const container = document.createElement('div')
    container.innerHTML = html
    document.body.append(container)
    const inner = [...container.querySelectorAll('mariner-island')].map((island) => island.firstChild)
    const warn = vi.spyOn(console, 'warn')
    const error = vi.spyOn(console, 'error')

    const { nuxt, heads } = composables('browser', payload)
    createSSRApp(Page(createIslandComponent(nuxt))).mount(container)
    await nextTick()

    expect(warn).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
    expect(container.innerHTML).toBe(
      html.replaceAll(' ssr ', ' ssr="" ').replaceAll(' data-allow-mismatch>', ' data-allow-mismatch="">'),
    )
    expect([...container.querySelectorAll('mariner-island')].map((island) => island.firstChild)).toEqual(inner)
    // No head in the browser: the page has it
    expect(heads).toEqual([])
  })

  it('leaves the island’s content to its runtime: a re-render never writes it again', async () => {
    // A counter whose value is the island's props
    const Counter = (Island: ReturnType<typeof createIslandComponent>) =>
      defineComponent({
        setup() {
          const n = shallowRef(1)
          return () =>
            h('div', [
              h('button', { onClick: () => n.value++ }, String(n.value)),
              h(Island, { name: 'shop', props: { n: n.value } }),
            ])
        },
      })
    const { html, payload } = await serverRender(Counter)
    const container = document.createElement('div')
    container.innerHTML = html
    document.body.append(container)
    const { nuxt } = composables('browser', payload)
    createSSRApp(Counter(createIslandComponent(nuxt))).mount(container)
    const island = container.querySelector('mariner-island')!
    // The island runtime's app replaced what it holds
    island.innerHTML = '<p class="running">the app</p>'
    container.querySelector('button')!.click()
    await nextTick()
    expect(island.getAttribute('props')).toBe('{"n":2}')
    expect(island.innerHTML).toBe('<p class="running">the app</p>')
  })

  it('mounts an island of a client-side navigation with its fallback, and the src the server gave its app', async () => {
    const { html, payload } = await serverRender()
    const container = document.createElement('div')
    container.innerHTML = html
    document.body.append(container)
    const { nuxt } = composables('browser', payload)
    const Island = createIslandComponent(nuxt)
    createSSRApp(Page(Island)).mount(container)

    // Another page: no payload for its islands
    const next = document.createElement('div')
    document.body.append(next)
    createSSRApp(
      defineComponent({
        setup: () => () => [
          h(Island, { name: 'shop', id: 'shop-2', props: { n: 2 }, fallback: 'loading' }),
          h(Island, { name: 'other', id: 'other', fallback: 'loading other' }),
        ],
      }),
    ).mount(next)
    await nextTick()
    expect(next.innerHTML).toBe(
      '<mariner-island id="shop-2" name="shop" src="/mfe/shop/navigator-a.js" props="{&quot;n&quot;:2}" data-allow-mismatch="">loading</mariner-island>' +
        '<mariner-island id="other" name="other" data-allow-mismatch="">loading other</mariner-island>',
    )
  })
})

describe('headInput', () => {
  it('gives useHead the head part’s elements, their text as innerHTML', () => {
    const tags: HeadTag[] = [
      { tag: 'link', attributes: { rel: 'stylesheet', href: '/a.css', nonce: 'n' } },
      { tag: 'script', attributes: { type: 'application/json', 'data-mariner': 'cargo' }, text: '{"a":"\\u003c"}' },
      { tag: 'template', attributes: {}, text: 'never' },
      { tag: 'link', attributes: { rel: 'modulepreload', href: '/b.js' } },
      { tag: 'style', attributes: {}, text: 'p{}' },
    ]
    expect(headInput(tags)).toEqual({
      link: [
        { rel: 'stylesheet', href: '/a.css', nonce: 'n' },
        { rel: 'modulepreload', href: '/b.js' },
      ],
      script: [{ type: 'application/json', 'data-mariner': 'cargo', innerHTML: '{"a":"\\u003c"}' }],
      style: [{ innerHTML: 'p{}' }],
    })
  })

  it('keys an app’s JSON scripts by their kind and app: two apps with the same cargo keep a script each', () => {
    const script = (kind: string, app: string): HeadTag => ({
      tag: 'script',
      attributes: { type: 'application/json', 'data-mariner': kind, 'data-app': app },
      text: '{"greeting":"same"}',
    })
    const tags = [script('cargo', 'one'), script('cargo', 'two'), script('lighthouse', 'one'), script('pinia', 'two')]
    expect(headInput(tags).script!.map((entry) => entry.key)).toEqual([
      'mariner:cargo:one',
      'mariner:cargo:two',
      'mariner:lighthouse:one',
      'mariner:pinia:two',
    ])
  })
})
