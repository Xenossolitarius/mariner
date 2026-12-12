import { describe, it, expect, vi } from 'vitest'
import type { SsrPrerender } from '../../config'
import type { RenderIslandsInput, RenderIslandsResult } from '../render/call'
import { answerPrerendered, NO_SUCH_RENDER, prerenderedFile } from './prerendered'

// `sail dev`'s answers at the URLs of a build's prerendered files, over a renderer of the test's own (the real one's:
// the E2E project `ssr`)

const renderIslands = vi.fn(async ({ islands }: RenderIslandsInput): Promise<RenderIslandsResult> => ({
  islands: islands.map(({ app, id, props }) => ({
    app,
    id,
    html: `<p>${JSON.stringify(props ?? null)}</p>`,
    attributes: { src: `http://localhost:3000/${app}/navigator.js`, ssr: '' },
    ms: 3,
  })),
  head: '<link rel="stylesheet" href="/app1/a.css" data-mariner-dev>',
  context: 'token',
  cacheControl: 'no-store',
  cookies: [],
}))

const answer = async (prerender: SsrPrerender | undefined, file: string, base?: string) => {
  renderIslands.mockClear()
  const onError = vi.fn()
  const answered = await answerPrerendered({
    app: 'app1',
    file: prerenderedFile(`/prerendered/${file}`)!,
    config: { mariner: 'app1', ssr: prerender === undefined ? true : { prerender } },
    renderer: { renderIslands },
    ...(base !== undefined && { base }),
    onError,
  })
  return { ...answered, onError }
}

describe('prerenderedFile', () => {
  it("is the render a path under an app's URL names, and which file of it", () => {
    expect(prerenderedFile('/prerendered/default.html')).toEqual({ name: 'default', extension: 'html' })
    expect(prerenderedFile('/prerendered/shop-4.2.json')).toEqual({ name: 'shop-4.2', extension: 'json' })
    for (const path of [
      '/prerendered/a.txt',
      '/prerendered/',
      '/prerendered/a/b.html',
      '/a.html',
      '/prerendered/.html',
    ]) {
      expect(prerenderedFile(path), path).toBeUndefined()
    }
  })
})

describe('answerPrerendered', () => {
  it('renders the entry of that name as the build does, and answers its file', async () => {
    const list = async () => [{ name: 'one' }, { name: 'two', props: { id: 2 }, url: '/shop/2', cargo: 'given' }]
    const html = await answer(list, 'two.html', '/site')
    expect(html).toMatchObject({ status: 200, type: 'text/html; charset=utf-8' })
    expect(html.body).toBe(
      '<link rel="stylesheet" href="/app1/a.css" data-mariner-dev>\n' +
        '<mariner-island id="app1-two" name="app1" props="{&quot;id&quot;:2}" src="http://localhost:3000/app1/navigator.js" ssr data-mariner-rendered><p>{"id":2}</p></mariner-island>\n',
    )
    expect(renderIslands).toHaveBeenCalledExactlyOnceWith(
      {
        islands: [{ app: 'app1', id: 'app1-two', props: { id: 2 } }],
        request: { url: 'http://localhost/site/shop/2' },
        cargo: { app1: 'given' },
        base: '/site',
      },
      { timeout: 30_000 },
    )

    const json = await answer(undefined, 'default.json')
    expect(json).toMatchObject({ status: 200, type: 'application/json; charset=utf-8' })
    expect(JSON.parse(json.body)).toMatchObject({
      islands: [{ app: 'app1', id: 'app1-default', attributes: { 'data-mariner-rendered': '' }, ms: 0 }],
      context: '',
    })
  })

  it('says which names there are for one the list has not', async () => {
    expect(await answer([{ name: 'one' }, { name: 'two' }], 'three.html')).toMatchObject({
      status: 404,
      body: `${NO_SUCH_RENDER('app1', 'three', ['one', 'two'])}\n`,
    })
    expect((await answer(false, 'default.html')).body).toContain('lists none')
    expect(renderIslands).not.toHaveBeenCalled()
  })

  it('answers 500 with why for a list or a render that fails, and says it in the terminal', async () => {
    const down = await answer(() => Promise.reject(new Error('no such table')), 'one.html')
    expect(down).toMatchObject({ status: 500, body: 'app1: ssr.prerender() failed: no such table\n' })
    expect(down.onError).toHaveBeenCalledWith('prerendered/one.html: ssr.prerender() failed: no such table')

    const lossy = await answer([{ name: 'one', props: { when: new Date(0) } }], 'one.html')
    expect(lossy).toMatchObject({ status: 500, body: expect.stringContaining('its props are JSON only') })

    renderIslands.mockResolvedValueOnce({
      islands: [{ app: 'app1', attributes: {}, ms: 1, error: 'boom' }],
      head: '',
      context: '',
      cacheControl: 'no-store',
      cookies: [],
    })
    expect(await answer(undefined, 'default.html')).toMatchObject({ status: 500, body: 'app1: boom\n' })
  })
})
