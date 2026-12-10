import { describe, expect, it } from 'vitest'
import type { PreviewIsland } from '../preview/page'
import { servicePreviewRenderer } from './preview-renderer'
import type { RenderedIsland, RenderIslandsInput, RenderIslandsResult, RenderService } from './service'

// `sail serve --preview`'s server render over the render service (server rendering, experimental): a fake service

const islands: PreviewIsland[] = [
  { id: 'mariner-preview-shop-1', name: 'shop', props: { title: 'a' } },
  { id: 'mariner-preview-shop-2', name: 'shop', props: {} },
]

const serviceOf = (renderIslands: (input: RenderIslandsInput) => Promise<RenderIslandsResult>) =>
  ({ renderIslands, close: () => {} }) as RenderService

describe('servicePreviewRenderer', () => {
  it("asks the service for the page view's islands and gives the page each one's HTML, attributes and the cookies", async () => {
    const calls: RenderIslandsInput[] = []
    const renderer = servicePreviewRenderer(
      serviceOf(async (input) => {
        calls.push(input)
        const islands: RenderedIsland[] = [
          {
            app: 'shop',
            id: input.islands[0].id,
            html: '<p>a</p>',
            attributes: { src: '/shop/n-v1.js', ssr: '' },
            ms: 3,
            // A kept render (ssr: { cache }): the panel says so
            cached: true,
          },
          { app: 'shop', id: input.islands[1].id, attributes: {}, ms: 1, error: 'boom' },
        ]
        return {
          islands,
          head: '<link data-mariner-css="shop">',
          context: 'token',
          cacheControl: 'no-store',
          cookies: ['mariner_seed=x; Path=/'],
        }
      }),
      (app) => app === 'shop',
    )
    expect(renderer.enabled).toBe(true)
    expect([renderer.renders('shop'), renderer.renders('other')]).toEqual([true, false])
    const request = { url: 'http://localhost:3000/_preview/shop', headers: { cookie: 'mariner_seed=y' } }
    const result = await renderer.render(islands, { nonce: 'abc', request, base: '/_preview/shop' })
    expect(calls).toEqual([
      {
        islands: [
          { app: 'shop', props: { title: 'a' }, id: 'mariner-preview-shop-1' },
          { app: 'shop', props: {}, id: 'mariner-preview-shop-2' },
        ],
        request,
        nonce: 'abc',
        base: '/_preview/shop',
      },
    ])
    expect(result).toEqual({
      head: '<link data-mariner-css="shop">',
      islands: new Map([
        [
          'mariner-preview-shop-1',
          { ms: 3, html: '<p>a</p>', attributes: { src: '/shop/n-v1.js', ssr: '' }, cached: true },
        ],
        ['mariner-preview-shop-2', { ms: 1, error: 'boom' }],
      ]),
      cookies: ['mariner_seed=x; Path=/'],
    })
  })

  it('never rejects: a service that throws leaves every island its fallback, saying why', async () => {
    const renderer = servicePreviewRenderer(
      serviceOf(async () => {
        throw new TypeError('origin: an origin has no path')
      }),
      () => true,
    )
    const result = await renderer.render(islands, {})
    expect(result.head).toBe('')
    expect([...result.islands.values()]).toEqual([
      { ms: 0, error: 'origin: an origin has no path' },
      { ms: 0, error: 'origin: an origin has no path' },
    ])
  })
})
