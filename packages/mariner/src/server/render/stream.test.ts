import { describe, expect, it } from 'vitest'
import type { RenderedApp, RenderIslandsResult } from './call'
import { checkStreamInput, type PartsRender, type RenderStreamPart, streamParts } from './stream'

const RESULT: RenderIslandsResult = {
  islands: [],
  head: '',
  context: 'ctx',
  cacheControl: 'no-store',
  cookies: ['mariner_seed=s; Path=/'],
}
const part = (app: string): RenderedApp => ({
  app,
  islands: [
    { app, id: `${app}-1`, html: `<p>${app}</p>`, attributes: { src: `/${app}/navigator.js`, ssr: '' }, ms: 1 },
  ],
  head: `<link data-app="${app}">`,
})
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const collect = async (parts: AsyncIterable<RenderStreamPart>) => {
  const seen: RenderStreamPart[] = []
  for await (const one of parts) seen.push(one)
  return seen
}

describe('checkStreamInput', () => {
  it("takes checkRenderInput's input with an id of its own on every island", () => {
    const input = {
      islands: [
        { app: 'a', id: 'x' },
        { app: 'a', id: 'y' },
      ],
    }
    expect(checkStreamInput(input)).toBe(input)
    expect(() => checkStreamInput({ islands: [{ app: 'a', id: '' }] })).toThrow(
      "islands[0].id: a streamed call needs each island's id (the page's <mariner-island id stream>)",
    )
    expect(() =>
      checkStreamInput({
        islands: [
          { app: 'a', id: 'x' },
          { app: 'b', id: 'x' },
        ],
      }),
    ).toThrow('islands[1].id: x is given twice')
    expect(() => checkStreamInput({ islands: 'no' })).toThrow(TypeError)
  })
})

describe('streamParts', () => {
  const kind = (one: RenderStreamPart) => (one.type === 'app' ? one.app : one.type)

  it("gives the start part, each app's part as it finishes with its markup, then the end part", async () => {
    const render: PartsRender = async ({ onStart, onApp }) => {
      onStart('<link rel="modulepreload" href="/a.js">')
      await wait(5)
      onApp(part('slow-first'))
      onApp(part('next'))
      return RESULT
    }
    const parts = await collect(streamParts(render))
    expect(parts.map(kind)).toEqual(['start', 'slow-first', 'next', 'end'])
    const [start, first] = parts
    expect(start).toEqual({ type: 'start', head: '<link rel="modulepreload" href="/a.js">' })
    expect(first).toMatchObject({ type: 'app', ...part('slow-first') })
    expect(first?.type === 'app' && first.markup).toBe(
      '<template data-mariner-result="slow-first"><link data-app="slow-first"><template data-mariner-island="slow-first-1" src="/slow-first/navigator.js" ssr><p>slow-first</p></template></template><mariner-swap hidden></mariner-swap>',
    )
    expect(parts.at(-1)).toEqual({ type: 'end', context: 'ctx', cacheControl: 'no-store', cookies: RESULT.cookies })
  })

  it('holds an app part given before the start part until it comes; once only; empty when it never comes', async () => {
    let start!: () => void
    const late: PartsRender = async ({ onStart, onApp }) => {
      onApp(part('early'))
      await new Promise<void>((resolve) => (start = resolve))
      onStart('<link>')
      onStart('again')
      return RESULT
    }
    const parts = streamParts(late)
    const first = parts.next()
    await wait(5)
    start()
    expect((await first).value).toEqual({ type: 'start', head: '<link>' })
    expect((await parts.next()).value).toMatchObject({ type: 'app', app: 'early' })
    expect((await parts.next()).value).toMatchObject({ type: 'end' })

    const none = await collect(
      streamParts(async ({ onApp }) => {
        onApp(part('a'))
        return RESULT
      }),
    )
    expect(none.map(kind)).toEqual(['start', 'a', 'end'])
    expect(none[0]).toEqual({ type: 'start', head: '' })
  })

  it('hands a part to the reader waiting for it, without waiting for the others', async () => {
    let finish!: () => void
    const render: PartsRender = async ({ onStart, onApp }) => {
      onStart('')
      onApp(part('fast'))
      await new Promise<void>((resolve) => (finish = resolve))
      onApp(part('slow'))
      return RESULT
    }
    const parts = streamParts(render)
    expect((await parts.next()).value).toMatchObject({ type: 'start' })
    expect((await parts.next()).value).toMatchObject({ type: 'app', app: 'fast' })
    const next = parts.next()
    finish()
    expect((await next).value).toMatchObject({ type: 'app', app: 'slow' })
    expect((await parts.next()).value).toMatchObject({ type: 'end' })
    expect(await parts.next()).toEqual({ done: true, value: undefined })
  })

  it('cancels the renders when the reader leaves early, and gives nothing after', async () => {
    let signal: AbortSignal | undefined
    const render: PartsRender = async ({ onStart, onApp }, given) => {
      signal = given
      onStart('')
      onApp(part('a'))
      await new Promise((resolve) => given.addEventListener('abort', resolve))
      onApp(part('late'))
      return RESULT
    }
    for await (const one of streamParts(render)) {
      if (one.type === 'start') continue
      expect(one).toMatchObject({ app: 'a' })
      break
    }
    expect(signal?.aborted).toBe(true)
  })

  it("cancels the renders on the caller's signal, with its reason", async () => {
    const outer = new AbortController()
    let signal: AbortSignal | undefined
    const render: PartsRender = async (_hooks, given) => {
      signal = given
      await new Promise((resolve) => given.addEventListener('abort', resolve))
      return RESULT
    }
    const parts = streamParts(render, outer.signal)
    const next = parts.next()
    outer.abort(new Error('client gone'))
    expect(signal?.reason).toEqual(new Error('client gone'))
    expect((await next).value).toMatchObject({ type: 'start', head: '' })
    expect((await parts.next()).value).toMatchObject({ type: 'end' })

    const early = new AbortController()
    early.abort()
    let aborted: boolean | undefined
    await collect(
      streamParts(async (_hooks, given) => {
        aborted = given.aborted
        return RESULT
      }, early.signal),
    )
    expect(aborted).toBe(true)
  })

  it('throws the render’s failure from next(), after the parts it gave', async () => {
    const parts = streamParts(async ({ onApp }) => {
      onApp(part('a'))
      throw new Error('broken')
    })
    expect((await parts.next()).value).toEqual({ type: 'start', head: '' })
    expect((await parts.next()).value).toMatchObject({ app: 'a' })
    await expect(parts.next()).rejects.toThrow('broken')
    expect(await parts.next()).toEqual({ done: true, value: undefined })
  })
})
