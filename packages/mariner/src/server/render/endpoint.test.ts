import { describe, expect, it, vi } from 'vitest'
import type { RenderIslandsInput, RenderIslandsResult } from './call'
import { createRenderEndpoint, readBody, RENDER_MAX_BODY, RENDER_MAX_ISLANDS } from './endpoint'
import type { RenderStreamPart } from './stream'

const RESULT: RenderIslandsResult = { islands: [], head: '', context: 'c', cacheControl: 'no-store', cookies: [] }

/** Parts as an iterator, each after `delay` ms; `returned` counts the early leaves (a cancel) */
const partsOf = (parts: RenderStreamPart[], delay = 0) => {
  let at = 0
  const state = { returned: 0 }
  const iterator: AsyncIterableIterator<RenderStreamPart> = {
    async next() {
      if (state.returned || at >= parts.length) return { done: true, value: undefined }
      await new Promise((resolve) => setTimeout(resolve, delay))
      return { done: false, value: parts[at++]! }
    },
    async return() {
      state.returned++
      return { done: true, value: undefined }
    },
    [Symbol.asyncIterator]() {
      return this
    },
  }
  return { iterator, state }
}

const PARTS: RenderStreamPart[] = [
  { type: 'start', head: '<link rel="modulepreload" href="/b/navigator-1.js">' },
  { type: 'app', app: 'b', islands: [], head: '<b>', markup: '<template data-mariner-result="b"></template>' },
  { type: 'app', app: 'a', islands: [], head: '', markup: '<template data-mariner-result="a"></template>' },
  { type: 'end', context: 'c', cacheControl: 'no-cache', cookies: ['mariner_seed=s'] },
]

const endpointOf = (secret?: string) => {
  const render = vi.fn(async (_input: RenderIslandsInput) => RESULT)
  const stream = vi.fn((_input: RenderIslandsInput, _signal: AbortSignal) => partsOf(PARTS).iterator)
  return { answer: createRenderEndpoint({ render, stream, ...(secret && { secret }) }), render, stream }
}

const STREAM = { accept: 'application/x-ndjson' }

const problem = async (response: Response) => [response.status, ((await response.json()) as { error: string }).error]

const post = (body: string, headers: Record<string, string> = {}) =>
  new Request('http://localhost/_mariner/render', { method: 'POST', body, headers })

describe('createRenderEndpoint', () => {
  it('renders a checked input and answers the result as JSON with its Cache-Control, no CORS', async () => {
    const { answer, render } = endpointOf()
    const response = await answer(post(JSON.stringify({ islands: [{ app: 'app1', props: { n: 1 } }] })))
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('application/json')
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('access-control-allow-origin')).toBeNull()
    expect(await response.json()).toEqual(RESULT)
    expect(render).toHaveBeenCalledWith({ islands: [{ app: 'app1', props: { n: 1 } }] })
  })

  it('answers 405 with Allow: POST for any other method, and renders nothing', async () => {
    const { answer, render } = endpointOf()
    for (const method of ['GET', 'HEAD', 'OPTIONS', 'PUT']) {
      const response = await answer(new Request('http://localhost/_mariner/render', { method }))
      expect(response.status, method).toBe(405)
      expect(response.headers.get('allow')).toBe('POST')
    }
    expect(render).not.toHaveBeenCalled()
  })

  it('with a secret: 401 and WWW-Authenticate unless the caller sends it as a Bearer token', async () => {
    const { answer, render } = endpointOf('s3cret')
    for (const authorization of [undefined, 'Bearer nope', 'Basic s3cret']) {
      const response = await answer(post('{"islands":[]}', authorization ? { Authorization: authorization } : {}))
      expect(response.status, authorization).toBe(401)
      expect(response.headers.get('www-authenticate')).toBe('Bearer realm="mariner"')
      expect(response.headers.get('cache-control')).toBe('no-store')
    }
    expect(render).not.toHaveBeenCalled()
    expect((await answer(post('{"islands":[]}', { Authorization: 'bearer s3cret' }))).status).toBe(200)
  })

  it('answers 413 past the body limit, 400 naming what is wrong for the rest', async () => {
    const { answer, render } = endpointOf()
    expect(await problem(await answer(post('x'.repeat(RENDER_MAX_BODY + 1))))).toEqual([
      413,
      `the body is larger than ${RENDER_MAX_BODY} bytes`,
    ])
    expect((await problem(await answer(post('{'))))[0]).toBe(400)
    const many = JSON.stringify({ islands: Array.from({ length: RENDER_MAX_ISLANDS + 1 }, () => ({ app: 'a' })) })
    expect(await problem(await answer(post(many)))).toEqual([
      400,
      `islands: at most ${RENDER_MAX_ISLANDS} in one call (${RENDER_MAX_ISLANDS + 1} given)`,
    ])
    expect(await problem(await answer(post('{"islands":[{"app":"a","props":[]}]}')))).toEqual([
      400,
      'islands[0].props: an object',
    ])
    expect(render).not.toHaveBeenCalled()
  })

  it("rejects when the renderer does (the server's 500)", async () => {
    const answer = createRenderEndpoint({ render: () => Promise.reject(new Error('down')), stream: vi.fn() })
    await expect(answer(post('{"islands":[]}'))).rejects.toThrow('down')
  })

  it('streams the call as NDJSON with Accept: application/x-ndjson: a line per part as it comes, no-store', async () => {
    const { answer, render, stream } = endpointOf()
    const response = await answer(post(JSON.stringify({ islands: [{ app: 'a', id: 'i1' }] }), STREAM))
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/x-ndjson; charset=utf-8')
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('x-accel-buffering')).toBe('no')
    expect(response.headers.get('access-control-allow-origin')).toBeNull()
    const text = await response.text()
    expect(text.endsWith('\n')).toBe(true)
    expect(
      text
        .trimEnd()
        .split('\n')
        .map((line) => JSON.parse(line)),
    ).toEqual(PARTS)
    expect(stream).toHaveBeenCalledWith({ islands: [{ app: 'a', id: 'i1' }] }, expect.any(AbortSignal))
    expect(render).not.toHaveBeenCalled()
  })

  it('pulls a line only when the reader asks (backpressure), each as the renderer gives it', async () => {
    const { iterator } = partsOf(PARTS, 20)
    const answer = createRenderEndpoint({ render: vi.fn(), stream: () => iterator })
    const response = await answer(post(JSON.stringify({ islands: [{ app: 'a', id: 'i1' }] }), STREAM))
    const reader = response.body!.getReader()
    const first = JSON.parse(new TextDecoder().decode((await reader.read()).value))
    expect(first).toEqual(PARTS[0])
    reader.releaseLock()
  })

  it('answers a streamed call whose islands lack an id, or name one twice, with 400 before any render', async () => {
    const { answer, stream } = endpointOf()
    expect(await problem(await answer(post('{"islands":[{"app":"a"}]}', STREAM)))).toEqual([
      400,
      "islands[0].id: a streamed call needs each island's id (the page's <mariner-island id stream>)",
    ])
    expect(
      await problem(await answer(post('{"islands":[{"app":"a","id":"x"},{"app":"b","id":"x"}]}', STREAM))),
    ).toEqual([400, 'islands[1].id: x is given twice'])
    expect(stream).not.toHaveBeenCalled()
  })

  it('keeps its other answers JSON for a streamed call (401, 413, 400)', async () => {
    const { answer } = endpointOf('s3cret')
    const unauthorized = await answer(post('{"islands":[]}', STREAM))
    expect(unauthorized.status).toBe(401)
    expect(unauthorized.headers.get('content-type')).toContain('application/json')
    const auth = { ...STREAM, authorization: 'Bearer s3cret' }
    expect((await answer(post('x'.repeat(RENDER_MAX_BODY + 1), auth))).status).toBe(413)
    expect(await problem(await answer(post('nope', auth)))).toEqual([
      400,
      'the body is not JSON: { islands: [{ app, props?, id? }], request?, context?, nonce? }',
    ])
  })

  it("cancels the renderer's parts when the reader goes away, and hands it the request's signal", async () => {
    const { iterator, state } = partsOf(PARTS, 20)
    let given: AbortSignal | undefined
    const answer = createRenderEndpoint({
      render: vi.fn(),
      stream: (_input, signal) => {
        given = signal
        return iterator
      },
    })
    const controller = new AbortController()
    const request = new Request('http://localhost/_mariner/render', {
      method: 'POST',
      body: JSON.stringify({ islands: [{ app: 'a', id: 'i1' }] }),
      headers: STREAM,
      signal: controller.signal,
    })
    const response = await answer(request)
    const reader = response.body!.getReader()
    await reader.read()
    await reader.cancel()
    expect(state.returned).toBe(1)
    controller.abort()
    expect(given?.aborted).toBe(true)
  })

  it('ends the body without the end line when the parts fail after the first byte', async () => {
    let calls = 0
    const failing: AsyncIterableIterator<RenderStreamPart> = {
      async next() {
        if (calls++ === 0) return { done: false, value: PARTS[0]! }
        throw new Error('broken')
      },
      [Symbol.asyncIterator]() {
        return this
      },
    }
    const answer = createRenderEndpoint({ render: vi.fn(), stream: () => failing })
    const response = await answer(post(JSON.stringify({ islands: [{ app: 'a', id: 'i1' }] }), STREAM))
    const reader = response.body!.getReader()
    expect(JSON.parse(new TextDecoder().decode((await reader.read()).value))).toEqual(PARTS[0])
    await expect(reader.read()).rejects.toThrow('broken')
  })
})

describe('readBody', () => {
  it('reads the body as text up to the limit, null past it (by Content-Length or as it streams)', async () => {
    expect(await readBody(post('héllo'), 16)).toBe('héllo')
    expect(await readBody(post('x'.repeat(17)), 16)).toBeNull()
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('x'.repeat(10)))
        controller.enqueue(new TextEncoder().encode('x'.repeat(10)))
        controller.close()
      },
    })
    const streamed = new Request('http://localhost/', { method: 'POST', body: stream, duplex: 'half' } as RequestInit)
    expect(await readBody(streamed, 16)).toBeNull()
    expect(await readBody(new Request('http://localhost/', { method: 'POST' }), 16)).toBe('')
  })
})
