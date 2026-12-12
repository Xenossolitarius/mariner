import { describe, it, expect, vi } from 'vitest'
import { forApp as helmForApp } from '../../helm/index'
import { formModule } from '../../helm/react-router-form.fixture'
import { forApp } from '../../lighthouse/index'
import type { CargoMode } from '../../config/cargo'
import type { AnyProps, RenderContext } from '../../navigator/types'
import type { RenderIslandsInput } from '../render/call'
import { type RenderGlobal, renderScope } from '../render/scope'
import type { ResolveCargoApi } from '../plugins/resolve-cargo'
import type { PreviewIsland } from '../preview/page'
import { IMPORT_FAILED } from '../render/page'
import {
  createDevRenderer,
  cssLinks,
  embeddedCargo,
  NO_RENDER,
  NOT_CACHEABLE,
  NOT_RUNNING,
  NOT_SSR,
  reachedModules,
  REDIRECTED,
  RENDER_TIMED_OUT,
  routerOf,
  ROUTED_NOTE,
  type DevRenderModule,
  type DevRenderTarget,
} from './render'

const node = (url: string, imported: DevRenderModule[] = [], deps: string[] = []): DevRenderModule => ({
  id: `/app${url.split('?')[0]}`,
  url,
  importedModules: new Set(imported),
  transformResult: { deps },
})

/** A fake Vite server: the navigator module `module`, the graph from `graph`, its files at `base` */
const target = (
  module: () => Promise<Record<string, unknown>>,
  graph: DevRenderModule,
  cargo?: ResolveCargoApi,
  base = '/root/app1/',
) =>
  ({
    navigator: '/app/navigator.ts',
    vite: {
      config: { base },
      environments: {
        ssr: {
          runner: { import: module },
          moduleGraph: {
            getModulesByFile: (file: string) => (file === '/app/navigator.ts' ? new Set([graph]) : undefined),
          },
        },
      },
    },
    ...(cargo && { cargo }),
  }) satisfies DevRenderTarget

const cargoApi = (data: unknown) => {
  const run = vi.fn(async () => ({ data, ms: 1, at: 1 }))
  return { api: { hasCargo: () => true, lastRun: () => undefined, run } satisfies ResolveCargoApi, run }
}

/** The page view's cargo the rendering island's app has (each app reads its own), as `{ [app]: value }` */
const ownCargo = () => {
  const scope = renderScope()
  const app = scope?.island?.app ?? ''
  return scope?.cargo && Object.hasOwn(scope.cargo, app) ? { [app]: scope.cargo[app] } : {}
}

const islands = (app: string, count: number): PreviewIsland[] =>
  Array.from({ length: count }, (_, i) => ({ id: `${app}-${i + 1}`, name: app, props: { n: i + 1 } }))

describe('createDevRenderer', () => {
  it("runs each app's cargo once for the page view, then renders every island with it in one scope", async () => {
    const { api, run } = cargoApi({ greeting: 'hi' })
    const css = node('/style.css')
    const graph = node('/navigator.ts', [node('/App.vue', [css, node('/App.vue?vue&type=style&index=0&lang.css')])])
    const render = vi.fn(async (props: { n: number }, _context?: RenderContext) => ({
      html: `<p>${JSON.stringify(renderScope()?.cargo)} ${props.n}</p>`,
      ...(props.n === 2 && { head: '<meta name="x">' }),
    }))
    const renderer = createDevRenderer({
      enabled: true,
      renders: () => true,
      target: () => target(async () => ({ navigator: { render } }), graph, api),
      origin: 'http://localhost:3000',
    })
    const result = await renderer.render(islands('app1', 2), {})
    expect(run).toHaveBeenCalledTimes(1)
    // Each island's id (the preview page's), which the app's ids (`useId`) include, as in the browser
    expect(render.mock.calls.map(([, context]) => context?.id)).toEqual(['app1-1', 'app1-2'])
    expect([...result.islands.values()].map((one) => one.html)).toEqual([
      '<p>{"app1":{"greeting":"hi"}} 1</p>',
      '<p>{"app1":{"greeting":"hi"}} 2</p>',
    ])
    expect(result.head).toBe(
      [
        '',
        '<link rel="stylesheet" href="http://localhost:3000/root/app1/style.css" data-mariner-css="app1" data-mariner-dev>',
        '<link rel="stylesheet" href="http://localhost:3000/root/app1/App.vue?vue&#38;type=style&#38;index=0&#38;lang.css" data-mariner-css="app1" data-mariner-dev>',
        '<script type="application/json" data-mariner="cargo" data-app="app1">{"greeting":"hi"}</script>',
        '<meta name="x">',
      ].join('\n'),
    )
    expect(renderer.enabled).toBe(true)
  })

  it('reports a failed import, a navigator without render() and a failed render; the cargo still embedded', async () => {
    const { api } = cargoApi(1)
    const graph = node('/navigator.ts')
    const failing = createDevRenderer({
      enabled: true,
      renders: () => true,
      target: (app) =>
        app === 'missing'
          ? undefined
          : app === 'broken'
            ? target(async () => Promise.reject(new Error('does not compile')), graph, api)
            : app === 'plain'
              ? target(async () => ({ navigator: { mount: () => ({}) } }), graph)
              : target(async () => ({ navigator: { render: async () => Promise.reject(new Error('boom')) } }), graph),
      origin: '',
    })
    const result = await failing.render(
      [...islands('broken', 1), ...islands('plain', 1), ...islands('throws', 1), ...islands('missing', 1)],
      {},
    )
    expect([...result.islands.values()].map((one) => one.error)).toEqual([
      'does not compile',
      NO_RENDER('plain'),
      'boom',
      'missing is not running',
    ])
    expect([...result.islands.values()].every((one) => one.html === undefined)).toBe(true)
    // No CSS for an app nothing of rendered; its cargo for the browser (it ran)
    expect(result.head).toBe('\n<script type="application/json" data-mariner="cargo" data-app="broken">1</script>')
  })

  it('gives up on a page view past the timeout: each island falls back, saying so', async () => {
    const renderer = createDevRenderer({
      enabled: false,
      renders: () => true,
      target: () => target(async () => ({ navigator: { render: () => new Promise(() => {}) } }), node('/navigator.ts')),
      origin: '',
      timeout: 30,
    })
    const result = await renderer.render(islands('slow', 2), {})
    expect([...result.islands.values()].map((one) => one.error)).toEqual([RENDER_TIMED_OUT(30), RENDER_TIMED_OUT(30)])
  })

  it('says why a routed app failed: its router has no window on the server', async () => {
    const graph = node('/navigator.ts', [node('/router.tsx', [], ['vue', '@tanstack/vue-router'])])
    const renderer = createDevRenderer({
      enabled: true,
      renders: () => true,
      target: () => target(async () => Promise.reject(new ReferenceError('window is not defined')), graph),
      origin: '',
    })
    const result = await renderer.render(islands('shop', 1), {})
    expect(result.islands.get('shop-1')).toEqual({
      ms: expect.any(Number),
      error: 'window is not defined',
      note: ROUTED_NOTE('shop', 'TanStack Router'),
    })
  })
})

/** A context token's JSON */
const tokenOf = (context: string) =>
  JSON.parse(Buffer.from(context, 'base64url').toString('utf8')) as Record<string, unknown>

describe('createDevRenderer: renderIslands (the render endpoint)', () => {
  /** A renderer of app1 (cargo, a CSS module) and app2 (no cargo); `plain` runs without ssr: true */
  const endpointRenderer = (
    render = vi.fn(async (props: AnyProps, _context?: RenderContext) => ({
      html: `<p>${JSON.stringify(ownCargo())} ${String(props.n)}</p>`,
      ...(props.n === 2 && { head: '<meta name="x">' }),
    })),
  ) => {
    const { api, run } = cargoApi({ greeting: 'hi' })
    const graph = node('/navigator.ts', [node('/App.vue', [node('/style.css')])])
    const renderer = createDevRenderer({
      // The preview pages' switch (--no-ssr): not the endpoint's
      enabled: false,
      renders: (app) => app !== 'plain',
      target: (app) =>
        app === 'missing'
          ? undefined
          : target(async () => ({ navigator: { render } }), graph, app === 'app1' ? api : undefined, `/root/${app}/`),
      origin: 'http://localhost:3000',
      root: '/root',
    })
    return { renderer, render, run }
  }

  it("answers the service's JSON: the dev navigator.js as src, the head part marked dev, no-store, no cookies", async () => {
    const { renderer, render, run } = endpointRenderer()
    const result = await renderer.renderIslands({
      islands: [
        { app: 'app1', props: { n: 1 }, id: 'a' },
        { app: 'app1', props: { n: 2 } },
        { app: 'app2', id: 'b' },
      ],
      request: { url: 'https://shop.test/cart?x=1', headers: { 'accept-language': 'de' } },
      nonce: 'n1',
    })
    expect(run).toHaveBeenCalledTimes(1)
    expect(result.islands).toEqual([
      {
        app: 'app1',
        id: 'a',
        html: '<p>{"app1":{"greeting":"hi"}} 1</p>',
        attributes: { src: 'http://localhost:3000/root/app1/navigator.js', ssr: '' },
        ms: expect.any(Number),
      },
      {
        app: 'app1',
        html: '<p>{"app1":{"greeting":"hi"}} 2</p>',
        attributes: { src: 'http://localhost:3000/root/app1/navigator.js', ssr: '' },
        ms: expect.any(Number),
      },
      {
        app: 'app2',
        id: 'b',
        html: '<p>{} undefined</p>',
        attributes: { src: 'http://localhost:3000/root/app2/navigator.js', ssr: '' },
        ms: expect.any(Number),
      },
    ])
    expect(result.head).toBe(
      [
        // Each app's part in the page's app order: app1's CSS, cargo and its render's head, then app2's
        '<link rel="stylesheet" href="http://localhost:3000/root/app1/style.css" data-mariner-css="app1" data-mariner-dev nonce="n1">',
        '<script type="application/json" data-mariner="cargo" data-app="app1" nonce="n1">{"greeting":"hi"}</script>',
        '<meta name="x">',
        '<link rel="stylesheet" href="http://localhost:3000/root/app2/style.css" data-mariner-css="app2" data-mariner-dev nonce="n1">',
      ].join('\n'),
    )
    expect(result.cacheControl).toBe('no-store')
    expect(result.cookies).toEqual([])
    expect(tokenOf(result.context)).toEqual({
      v: 1,
      releases: {},
      cargo: { app1: { greeting: 'hi' } },
      apps: ['app1', 'app2'],
    })
    // Each island's id, and the page's request with the forwarded headers
    const contexts = render.mock.calls.map(([, context]) => context)
    expect(contexts.map((context) => context?.id)).toEqual(['a', undefined, 'b'])
    expect(contexts[0]?.request?.url).toBe('https://shop.test/cart?x=1')
    expect(contexts[0]?.request?.headers.get('accept-language')).toBe('de')
  })

  it('reuses the context: no second cargo run, the carried value rendered, no head part for the apps it lists', async () => {
    const { renderer, run } = endpointRenderer()
    const first = await renderer.renderIslands({ islands: [{ app: 'app1', props: { n: 1 } }] })
    expect(run).toHaveBeenCalledTimes(1)
    const second = await renderer.renderIslands({
      islands: [
        { app: 'app1', props: { n: 3 } },
        { app: 'app2', props: { n: 4 } },
      ],
      context: first.context,
    })
    expect(run).toHaveBeenCalledTimes(1)
    expect(second.islands.map((island) => island.html)).toEqual(['<p>{"app1":{"greeting":"hi"}} 3</p>', '<p>{} 4</p>'])
    // app2 is new to the page view: its part only
    expect(second.head).toBe(
      '<link rel="stylesheet" href="http://localhost:3000/root/app2/style.css" data-mariner-css="app2" data-mariner-dev>',
    )
    expect(tokenOf(second.context)).toMatchObject({ cargo: { app1: { greeting: 'hi' } }, apps: ['app1', 'app2'] })
    // A token it cannot read: a page view of its own
    await renderer.renderIslands({ islands: [{ app: 'app1' }], context: 'not a token' })
    expect(run).toHaveBeenCalledTimes(2)
  })

  it("takes the call's cargo in place of a run or the context's, refusing it for a build app or one without cargo", async () => {
    const { api, run } = cargoApi({ greeting: 'hi' })
    const graph = node('/navigator.ts', [node('/App.vue', [node('/style.css')])])
    const render = vi.fn(async (props: AnyProps) => ({
      html: `<p>${JSON.stringify(ownCargo())} ${String(props.n)}</p>`,
    }))
    const modes: Record<string, CargoMode | null> = { app1: 'runtime', page: 'page', built: 'build', none: null }
    const renderer = createDevRenderer({
      enabled: true,
      renders: () => true,
      target: (app) =>
        target(async () => ({ navigator: { render } }), graph, app === 'page' ? undefined : api, `/root/${app}/`),
      cargoMode: (app) => modes[app] ?? null,
      origin: 'http://localhost:3000',
      root: '/root',
    })
    const result = await renderer.renderIslands({
      islands: [
        { app: 'app1', props: { n: 1 } },
        { app: 'page', props: { n: 2 } },
        { app: 'built', props: { n: 3 } },
        { app: 'none', props: { n: 4 } },
      ],
      cargo: { app1: { user: 'ada' }, page: [1, 2], built: 1, none: 2 },
    })
    expect(run).not.toHaveBeenCalled()
    expect(result.islands.map((island) => island.html)).toEqual([
      '<p>{"app1":{"user":"ada"}} 1</p>',
      '<p>{"page":[1,2]} 2</p>',
      undefined,
      undefined,
    ])
    expect(result.islands[2]).toMatchObject({
      attributes: { src: 'http://localhost:3000/root/built/navigator.js' },
      error: expect.stringContaining("built cannot take the call's cargo: its cargo is built into its code"),
    })
    expect(result.islands[3].error).toContain("none cannot take the call's cargo: it has no cargo")
    expect(result.head).toContain('data-app="app1">{"user":"ada"}</script>')
    expect(result.head).toContain('data-app="page">[1,2]</script>')
    expect(result.head).not.toContain('data-app="built"')
    expect(tokenOf(result.context).cargo).toEqual({ app1: { user: 'ada' }, page: [1, 2] })
    // The call's wins over the context's; without either, a page app without a sample renders with null
    const next = await renderer.renderIslands({
      islands: [{ app: 'app1', props: { n: 5 } }],
      context: result.context,
      cargo: { app1: { user: 'grace' } },
    })
    expect(next.islands[0].html).toBe('<p>{"app1":{"user":"grace"}} 5</p>')
    const alone = await renderer.renderIslands({ islands: [{ app: 'page', props: { n: 6 } }] })
    expect(alone.islands[0].html).toBe('<p>{} 6</p>')
    expect(alone.head).not.toContain('data-mariner="cargo"')
    expect(run).not.toHaveBeenCalled()
  })

  it("merges the tokens of a page view's parallel calls (one per app), and takes a seed (no releases: unused)", async () => {
    const { renderer, run } = endpointRenderer()
    const [app1, app2] = await Promise.all([
      renderer.renderIslands({ islands: [{ app: 'app1', props: { n: 1 } }], seed: 'seed-1' }),
      renderer.renderIslands({ islands: [{ app: 'app2', props: { n: 3 } }], seed: 'seed-1' }),
    ])
    expect(run).toHaveBeenCalledTimes(1)
    expect([app1!.cookies, app2!.cookies]).toEqual([[], []])
    const next = await renderer.renderIslands({
      islands: [
        { app: 'app1', props: { n: 4 } },
        { app: 'app2', props: { n: 5 } },
      ],
      context: [app1!.context, app2!.context],
    })
    // Both apps listed: no run, no head part again, app1's cargo carried
    expect(run).toHaveBeenCalledTimes(1)
    expect(next.head).toBe('')
    expect(next.islands.map((island) => island.html)).toEqual(['<p>{"app1":{"greeting":"hi"}} 4</p>', '<p>{} 5</p>'])
    expect(tokenOf(next.context)).toMatchObject({ cargo: { app1: { greeting: 'hi' } }, apps: ['app1', 'app2'] })
  })

  it('says why an island did not render: not running, no ssr: true, a failed import, a failed render', async () => {
    const graph = node('/navigator.ts', [node('/router.tsx', [], ['@tanstack/vue-router'])])
    const renderer = createDevRenderer({
      enabled: true,
      renders: (app) => app !== 'plain',
      target: (app) =>
        app === 'missing'
          ? undefined
          : app === 'broken'
            ? target(async () => Promise.reject(new ReferenceError('window is not defined')), graph)
            : target(
                async () => ({ navigator: { render: async () => Promise.reject(new Error('boom')) } }),
                node('/n.ts'),
              ),
      origin: '',
    })
    const result = await renderer.renderIslands({
      islands: [{ app: 'missing' }, { app: 'plain' }, { app: 'broken' }, { app: 'throws' }],
    })
    expect(result.islands.map(({ error, attributes, html }) => ({ error, attributes, html }))).toEqual([
      { error: NOT_RUNNING('missing'), attributes: {}, html: undefined },
      { error: NOT_SSR('plain'), attributes: {}, html: undefined },
      // The browser mounts it from the dev server: src, no ssr
      {
        error: `window is not defined; ${ROUTED_NOTE('broken', 'TanStack Router')}`,
        attributes: { src: '/broken/navigator.js' },
        html: undefined,
      },
      { error: 'boom', attributes: { src: '/throws/navigator.js' }, html: undefined },
    ])
    expect(tokenOf(result.context)).toMatchObject({ apps: ['broken', 'throws'] })
  })

  it('leaves out of the context an app whose cargo did not come in time: the next call runs it', async () => {
    const run = vi.fn(() => new Promise<never>(() => {}))
    const renderer = createDevRenderer({
      enabled: true,
      renders: () => true,
      target: () =>
        target(async () => ({ navigator: { render: async () => ({ html: '<p></p>' }) } }), node('/n.ts'), {
          hasCargo: () => true,
          lastRun: () => undefined,
          run,
        }),
      origin: '',
      timeout: 30,
    })
    const result = await renderer.renderIslands({ islands: [{ app: 'slow' }] })
    expect(result.islands[0].error).toBe(RENDER_TIMED_OUT(30))
    expect(result.head).toBe('')
    expect(tokenOf(result.context)).toEqual({ v: 1, releases: {}, cargo: {}, apps: [] })
  })

  it('throws a TypeError naming what is wrong in the input', async () => {
    const { renderer } = endpointRenderer()
    await expect(renderer.renderIslands({ islands: [{ app: '' }] } as RenderIslandsInput)).rejects.toThrow(TypeError)
    await expect(renderer.renderIslands({} as RenderIslandsInput)).rejects.toThrow('islands')
  })

  /** app1's navigator imported only when `release` is called; app2's at once */
  const heldRenderer = () => {
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    const started: string[] = []
    const renderOf = (app: string) => async (props: AnyProps) => {
      started.push(app)
      return { html: `<p>${app} ${String(props.n)}</p>` }
    }
    const graph = node('/navigator.ts', [node('/style.css')])
    const renderer = createDevRenderer({
      enabled: true,
      renders: () => true,
      target: (app) =>
        target(
          async () => {
            if (app === 'app1') await held
            return { navigator: { render: renderOf(app) } }
          },
          graph,
          undefined,
          `/root/${app}/`,
        ),
      origin: 'http://localhost:3000',
      root: '/root',
    })
    return { renderer, release, started }
  }
  const input: RenderIslandsInput = {
    islands: [
      { app: 'app1', props: { n: 1 }, id: 'a' },
      { app: 'app2', props: { n: 2 }, id: 'b' },
    ],
  }

  it('renders each app as soon as it is ready, not after every app loaded', async () => {
    const { renderer, release, started } = heldRenderer()
    const result = renderer.renderIslands(input)
    await vi.waitFor(() => expect(started).toEqual(['app2']))
    release()
    expect((await result).islands.map((island) => island.html)).toEqual(['<p>app1 1</p>', '<p>app2 2</p>'])
    expect(started).toEqual(['app2', 'app1'])
  })

  it("streams the start part once the navigators are imported, then each app's part as it finishes, then the end", async () => {
    const { renderer, release, started } = heldRenderer()
    const parts = renderer.renderIslandsStream({ ...input, nonce: 'n1' })
    const first = parts.next()
    // app2's navigator is ready while app1's loads, but no render starts before the start part went out: the start
    // part waits for app1's navigator, and the renders for a turn of the event loop after it
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(started).toEqual([])
    release()
    // Each app's CSS modules and its dev navigator.js, in first-island order, with the nonce
    const css = (app: string) =>
      `<link rel="stylesheet" href="http://localhost:3000/root/${app}/style.css" data-mariner-css="${app}" data-mariner-dev nonce="n1">`
    const preload = (app: string) =>
      `<link rel="modulepreload" href="http://localhost:3000/root/${app}/navigator.js" nonce="n1">`
    expect((await first).value).toEqual({
      type: 'start',
      head: [css('app1'), preload('app1'), css('app2'), preload('app2')].join('\n'),
    })
    const rest: unknown[] = []
    for await (const part of parts) rest.push(part)
    // Both rendered after the start part, in page order
    expect(started).toEqual(['app1', 'app2'])
    expect(rest).toMatchObject([
      { type: 'app', app: 'app1', islands: [{ id: 'a', html: '<p>app1 1</p>' }] },
      {
        type: 'app',
        app: 'app2',
        islands: [{ app: 'app2', id: 'b', html: '<p>app2 2</p>', attributes: { ssr: '' } }],
      },
      { type: 'end', cacheControl: 'no-store', cookies: [] },
    ])
    const again = heldRenderer()
    again.release()
    const buffered = await again.renderer.renderIslands({ ...input, nonce: 'n1' })
    const [app1, app2, end] = rest as { head?: string; markup?: string; context?: string }[]
    // The app parts without their CSS: the buffered head is the start part's CSS and theirs
    expect(app1!.head).toBe('')
    expect(app2!.head).toBe('')
    expect(buffered.head).toBe([css('app1'), css('app2')].join('\n'))
    expect(app1!.markup).toContain(
      '<template data-mariner-island="a" src="http://localhost:3000/root/app1/navigator.js" ssr><p>app1 1</p></template>',
    )
    expect(tokenOf(end!.context!)).toEqual(tokenOf(buffered.context))
  })

  it('a streamed call: nothing in the start part for an app that is not running, not ssr or the context lists', async () => {
    const { renderer } = endpointRenderer()
    const call = (context?: string) =>
      renderer.renderIslandsStream({
        islands: [
          { app: 'missing', id: 'm' },
          { app: 'plain', id: 'p' },
          { app: 'app1', id: 'a' },
        ],
        ...(context && { context }),
      })
    const parts: { type: string; head?: string; context?: string }[] = []
    for await (const part of call()) parts.push(part)
    expect(parts.map((part) => part.type)).toEqual(['start', 'app', 'app', 'app', 'end'])
    expect(parts[0]!.head).toBe(
      '<link rel="stylesheet" href="http://localhost:3000/root/app1/style.css" data-mariner-css="app1" data-mariner-dev>\n' +
        '<link rel="modulepreload" href="http://localhost:3000/root/app1/navigator.js">',
    )
    const again = call(parts.at(-1)!.context)
    expect((await again.next()).value).toEqual({ type: 'start', head: '' })
    await again.return?.()
  })

  it('throws a TypeError for a streamed call whose island has no id', () => {
    const { renderer } = endpointRenderer()
    expect(() => renderer.renderIslandsStream({ islands: [{ app: 'app1' }] })).toThrow(TypeError)
  })

  it('in order (inOrder): an island’s HTML in parts, each a rest part before the end; else whole', async () => {
    const contexts: (RenderContext | undefined)[] = []
    async function* pieces() {
      yield '<div hidden>part</div>'
      yield '<script>$RC()</script>'
    }
    const { renderer } = endpointRenderer(
      vi.fn(async (_props: AnyProps, context?: RenderContext) => {
        contexts.push(context)
        return { html: '<p>shell</p>', ...(context?.stream && { rest: pieces() }) }
      }),
    )
    const island = { app: 'app2', id: 'b' }
    const parts: Record<string, unknown>[] = []
    for await (const part of renderer.renderIslandsStream({ islands: [island], inOrder: true, nonce: 'n1' }))
      parts.push(part)
    expect(parts.map((part) => part.type)).toEqual(['start', 'app', 'rest', 'rest', 'rest', 'end'])
    expect(parts[1]).toMatchObject({ islands: [{ id: 'b', html: '<p>shell</p>', rest: true }] })
    expect(parts.slice(2, 5)).toEqual([
      { type: 'rest', app: 'app2', id: 'b', html: '<div hidden>part</div>' },
      { type: 'rest', app: 'app2', id: 'b', html: '<script>$RC()</script>' },
      { type: 'rest', app: 'app2', id: 'b', html: '', last: true },
    ])
    expect(contexts[0]).toMatchObject({ stream: true, nonce: 'n1', id: 'b' })
    // Without inOrder, and buffered: the context asks for no parts
    for await (const part of renderer.renderIslandsStream({ islands: [island] })) expect(part.type).not.toBe('rest')
    const whole = await renderer.renderIslands({ islands: [island], inOrder: true })
    expect(whole.islands[0]).not.toHaveProperty('rest')
    expect(contexts.slice(1).map((context) => context?.stream)).toEqual([undefined, undefined])
  })
})

describe('createDevRenderer: Lighthouse (each app renders alone, its state in the head per app)', () => {
  // app1 defines its count (an action) and renders it after a bump; app2 renders app1's count, another app's beacon:
  // the literal initial `importmap.js` notes (`beacons`), never what app1 did
  const app1 = () => {
    const count = forApp('app1').defineBeacon('app1:count', {
      initial: 0,
      owner: 'app1',
      actions: { bump: (n: number) => n + 1 },
    })
    return { render: async () => ({ html: `<p>app1 ${count.bump() ? count.get() : 'not bumped'}</p>` }) }
  }
  const app2 = () => {
    const count = forApp('app2').lighthouse<number>('app1:count')
    return { render: async () => ({ html: `<p>app2 ${String(count.get())}</p>` }) }
  }
  const lighthouseRenderer = () =>
    createDevRenderer({
      enabled: true,
      renders: () => true,
      target: (app) => target(async () => ({ navigator: app === 'app1' ? app1() : app2() }), node('/n.ts')),
      origin: '',
      beacons: async () => ({ initial: { 'app1:count': 0 }, actions: { 'app1:count': ['bump'] } }),
    })

  it("embeds each app's state script in the preview page, with the nonce; another app's beacon its noted initial", async () => {
    const result = await lighthouseRenderer().render([...islands('app1', 2), ...islands('app2', 1)], { nonce: 'n1' })
    expect([...result.islands.values()].map((one) => one.html)).toEqual([
      '<p>app1 1</p>',
      '<p>app1 1</p>',
      '<p>app2 0</p>',
    ])
    expect(result.head.split('\n').filter((line) => line.includes('data-mariner="lighthouse"'))).toEqual([
      '<script type="application/json" data-mariner="lighthouse" data-app="app1" nonce="n1">{"state":{"app1:count":1}}</script>',
      '<script type="application/json" data-mariner="lighthouse" data-app="app2" nonce="n1">{"seen":[["app1:count",0]]}</script>',
    ])
  })

  it("carries each app's state in the endpoint's context: the next call starts there and embeds only its changes", async () => {
    const renderer = lighthouseRenderer()
    const first = await renderer.renderIslands({ islands: [{ app: 'app1' }, { app: 'app2' }] })
    expect(first.head).toContain('data-app="app1">{"state":{"app1:count":1}}</script>')
    expect(tokenOf(first.context).state).toEqual({ app1: { 'app1:count': 1 } })
    const second = await renderer.renderIslands({ islands: [{ app: 'app1' }, { app: 'app2' }], context: first.context })
    expect(second.islands.map((island) => island.html)).toEqual(['<p>app1 2</p>', '<p>app2 0</p>'])
    expect(second.head).toContain('data-app="app1">{"state":{"app1:count":2}}</script>')
    expect(tokenOf(second.context).state).toEqual({ app1: { 'app1:count': 2 } })
    // app2 alone: app1's state carried on, no script for it
    const third = await renderer.renderIslands({ islands: [{ app: 'app2' }], context: second.context })
    expect(third.head).not.toContain('data-app="app1"')
    expect(tokenOf(third.context).state).toEqual({ app1: { 'app1:count': 2 } })
  })
})

describe('createDevRenderer: Helm (each app at the page URL under its base, its own loaders)', () => {
  // A help app whose module defines its routes with a loader (no source: the dev module runner's), as its dev server
  // runs it once
  const helpTarget = () => {
    const loader = vi.fn(async ({ params }: { params: { topic: string } }) => `about ${params.topic}`)
    const help = helmForApp('help')
    const routes = help.defineRoutes({ topic: '/topic/:topic' }, { load: { topic: loader } })
    const render = async () => {
      const match = routes.current()
      if (match?.params.topic === 'old') void help.navigate('help:topic', { params: { topic: 'new' } })
      return { html: `<p>${JSON.stringify(match)}</p>` }
    }
    return { loader, target: target(async () => ({ navigator: { render } }), node('/navigator.ts')) }
  }

  it("renders a preview page's route: its URL under the page's base, the loader's data in the app's state", async () => {
    const { loader, target: help } = helpTarget()
    const renderer = createDevRenderer({ enabled: true, renders: () => true, target: () => help, origin: '' })
    const result = await renderer.render(islands('help', 1), {
      request: { url: 'http://localhost:3000/_preview/help/topic/returns', headers: {} },
      base: '/_preview/help',
    })
    expect(result.islands.get('help-1')!.html).toBe(
      '<p>{"name":"topic","params":{"topic":"returns"},"search":"","data":"about returns"}</p>',
    )
    expect(loader).toHaveBeenCalledTimes(1)
    expect(result.head).toContain(
      '<script type="application/json" data-mariner="lighthouse" data-app="help">{"seen":[["mariner:helm:data",{"path":"/topic/returns","search":"","base":"/_preview/help","loaded":{"topic":"about returns"}}]]}</script>',
    )
  })

  it("answers the endpoint with the call's base, carries the data in the context, and names a redirect", async () => {
    const { loader, target: help } = helpTarget()
    const renderer = createDevRenderer({ enabled: true, renders: () => true, target: () => help, origin: 'http://o' })
    const first = await renderer.renderIslands({
      islands: [{ app: 'help' }],
      request: { url: 'https://shop.example/docs/topic/faq' },
      base: '/docs',
    })
    expect(first.islands[0]!.html).toContain('"data":"about faq"')
    const again = await renderer.renderIslands({
      islands: [{ app: 'help' }],
      request: { url: 'https://shop.example/docs/topic/faq' },
      base: '/docs',
      context: first.context,
    })
    expect(again.islands[0]!.html).toBe(first.islands[0]!.html)
    expect(loader).toHaveBeenCalledTimes(1)

    const moved = await renderer.renderIslands({
      islands: [{ app: 'help' }],
      request: { url: 'https://shop.example/docs/topic/old' },
      base: '/docs',
    })
    expect(moved.islands[0]).toEqual({
      app: 'help',
      attributes: { src: 'http://o/help/navigator.js' },
      ms: expect.any(Number),
      error: REDIRECTED('https://shop.example/docs/topic/new'),
      redirect: 'https://shop.example/docs/topic/new',
    })
  })
})

describe("createDevRenderer: a form an app's React Router action takes", () => {
  const form = (body: string) => ({
    url: 'https://shop.example/contact',
    method: 'POST',
    body,
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
  })

  it('runs the action before the islands render: its data, its cookies, its redirect; once per page view', async () => {
    const ran: string[] = []
    const renderer = createDevRenderer({
      enabled: true,
      renders: () => true,
      target: () => target(async () => module, node('/navigator.ts')),
      origin: 'http://o',
    })
    // After the renderer, which installs the runtimes
    const module = formModule('dev-form', ran)
    const input = { islands: [{ app: 'dev-form' }], request: form('message=hi') }
    const sent = await renderer.renderIslands(input)
    expect(sent.islands[0]).toMatchObject({ submitted: true, html: expect.stringContaining('guest: got hi') })
    expect(sent.cookies).toEqual(['flash=sent; Path=/'])
    const again = await renderer.renderIslands({ ...input, context: sent.context })
    expect(again.islands[0]!.html).toContain('guest: got hi')
    expect(ran).toEqual(['hi'])

    const moved = await renderer.renderIslands({ ...input, request: form('go=/done') })
    expect(moved.islands[0]).toMatchObject({ submitted: true, redirect: 'https://shop.example/done' })
    expect(moved.cookies).toEqual(['flash=sent; Path=/'])
    const read = await renderer.renderIslands({ ...input, request: { url: 'https://shop.example/contact' } })
    expect(read.islands[0]!.html).toContain('guest: nothing sent')
    expect(read.islands[0]).not.toHaveProperty('submitted')
    expect(read.cookies).toEqual([])
  })
})

describe('createDevRenderer: apps whose renders a build keeps (ssr: { cache }, experimental)', () => {
  const POLICY = { maxAge: 60, vary: { headers: ['accept-language'], cookies: ['region'] } }
  const REQUEST = {
    url: 'http://localhost:3000/shop/42?sort=new',
    headers: { 'accept-language': 'de', cookie: 'region=eu; session=s1', authorization: 'Bearer t' },
  }
  /** `kept` (a policy, a counter in its HTML when `counting`) and `plain` (none) */
  const cacheRenderer = (counting = false) => {
    const seen: Record<string, { url?: string; headers?: [string, string][] }[]> = { kept: [], plain: [] }
    let count = 0
    const module = (app: string) => ({
      navigator: {
        render: async (props: AnyProps, context?: RenderContext) => {
          seen[app]!.push({ url: context?.request?.url, headers: context?.request && [...context.request.headers] })
          return { html: `<p>${app} ${String(props.n)}${counting && app === 'kept' ? ` ${++count}` : ''}</p>` }
        },
      },
    })
    const modules = { kept: module('kept'), plain: module('plain') }
    const renderer = createDevRenderer({
      enabled: true,
      renders: () => true,
      target: (app) => target(async () => modules[app as 'kept' | 'plain'], node('/n.ts')),
      origin: 'http://localhost:3000',
      cachePolicy: (app) => (app === 'kept' ? POLICY : undefined),
    })
    return { renderer, seen, modules }
  }

  it('gives such an app the request its render service would: the origin, its vary headers and cookies', async () => {
    const { renderer, seen } = cacheRenderer()
    await renderer.renderIslands({ islands: [{ app: 'kept', props: { n: 1 } }, { app: 'plain' }], request: REQUEST })
    expect(seen.kept).toEqual([
      {
        url: 'http://localhost:3000/',
        headers: [
          ['accept-language', 'de'],
          ['cookie', 'region=eu'],
        ],
      },
    ])
    // Another app sees the whole request
    expect(seen.plain![0]!.url).toBe(REQUEST.url)
    expect(seen.plain![0]!.headers).toContainEqual(['authorization', 'Bearer t'])
    // `cache: false`: the call's renders see the whole request
    await renderer.renderIslands({ islands: [{ app: 'kept', props: { n: 1 } }], request: REQUEST, cache: false })
    expect(seen.kept![1]!.url).toBe(REQUEST.url)
  })

  it('warns once when an island renders other HTML for the same inputs, and marks those islands', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { renderer } = cacheRenderer(true)
      const page = () => renderer.render([...islands('kept', 1), ...islands('plain', 1)], {})
      const first = await page()
      expect([...first.islands.values()].map((one) => one.varies)).toEqual([undefined, undefined])
      const second = await page()
      expect(second.islands.get('kept-1')).toEqual({
        html: '<p>kept 1 2</p>',
        ms: expect.any(Number),
        varies: NOT_CACHEABLE('kept'),
      })
      expect(second.islands.get('plain-1')!.varies).toBeUndefined()
      await page()
      expect(warn.mock.calls.map(([message]) => message)).toEqual([`[mariner] ${NOT_CACHEABLE('kept')}`])
    } finally {
      warn.mockRestore()
    }
  })

  it('says nothing of an app that renders the same for the same inputs, nor of other inputs', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { renderer } = cacheRenderer()
      for (const n of [1, 1, 2]) {
        const result = await renderer.renderIslands({ islands: [{ app: 'kept', props: { n } }], request: REQUEST })
        expect(result.islands[0]!.html).toBe(`<p>kept ${n}</p>`)
      }
      // Another vary cookie: other inputs
      const other = { ...REQUEST, headers: { ...REQUEST.headers, cookie: 'region=us' } }
      await renderer.renderIslands({ islands: [{ app: 'kept', props: { n: 1 } }], request: other })
      expect(warn).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })
})

describe('createDevRenderer: apps importing other apps (navigator:*, server rendering, experimental)', () => {
  type Rendering = { navigator: { render: (props: AnyProps, context?: RenderContext) => Promise<{ html: string }> } }
  /** Another app's module, as a server module's `navigator:{app}` reads it */
  const lookup = (app: string) =>
    (globalThis as unknown as Record<symbol, RenderGlobal>)[Symbol.for('mariner.render')]!.navigator!(app) as
      | Rendering
      | undefined
  /** The page view's cargo of an app, as its server cargo module reads it */
  const cargoOf = (app: string) => renderScope()?.cargo?.[app] as { count?: number } | null | undefined

  /**
   * nav (its own Vite server, its cargo) imports cart (its own Vite server, its cargo, a CSS module) and bundled (in
   * nav's shared fleet: nav's Vite server, the fleet's cargo); `imports` what each app's code imports
   */
  const setup = (imports: Record<string, string[]>) => {
    const loaded: string[] = []
    const runs: string[] = []
    const cargo = (data: Record<string, unknown>): ResolveCargoApi => ({
      hasCargo: (app) => Object.hasOwn(data, app),
      lastRun: () => undefined,
      run: async (app) => {
        runs.push(app)
        return { data: data[app], ms: 1, at: 1 }
      },
    })
    const modules: Record<string, Rendering> = {
      nav: {
        navigator: {
          render: async (props) => {
            const cart = await lookup('cart')!.navigator.render({ label: 'from nav' })
            return { html: `<nav>${String(props.n)} ${cart.html} ${JSON.stringify(cargoOf('bundled'))}</nav>` }
          },
        },
      },
      cart: {
        navigator: {
          render: async (props) => ({ html: `<b>${String(props.label ?? props.n)} ${cargoOf('cart')?.count}</b>` }),
        },
      },
      bundled: { navigator: { render: async () => ({ html: '<i>bundled</i>' }) } },
      // Its own module reads cart's at module scope: loaded after cart's
      stack: { navigator: { render: async () => ({ html: `<s>${lookup('nav') ? 'nav' : 'none'}</s>` }) } },
    }
    const vite = (base: string, apps: string[]) => ({
      config: { base },
      environments: {
        ssr: {
          runner: {
            import: async (file: string) => {
              const app = file.split('/')[1]!
              loaded.push(app)
              return modules[app]!
            },
          },
          moduleGraph: {
            getModulesByFile: (file: string) => {
              const app = file.split('/')[1]!
              return apps.includes(app) ? new Set([node(`/${app}.ts`, [node(`/${app}.css`)])]) : undefined
            },
          },
        },
      },
    })
    const fleet = vite('/root/_fleet/coast/', ['nav', 'bundled'])
    const fleetCargo = cargo({ nav: { count: 1 }, bundled: { count: 3 } })
    const targets: Record<string, DevRenderTarget> = {
      nav: { vite: fleet, navigator: '/nav/navigator.ts', cargo: fleetCargo },
      bundled: { vite: fleet, navigator: '/bundled/navigator.ts', cargo: fleetCargo },
      cart: {
        vite: vite('/root/cart/', ['cart']),
        navigator: '/cart/navigator.ts',
        cargo: cargo({ cart: { count: 2 } }),
      },
      stack: { vite: vite('/root/stack/', ['stack']), navigator: '/stack/navigator.ts' },
      plain: { vite: vite('/root/plain/', ['plain']), navigator: '/plain/navigator.ts' },
    }
    const renderer = createDevRenderer({
      enabled: true,
      renders: (app) => app !== 'plain',
      target: (app) => targets[app],
      origin: 'http://localhost:3000',
      root: '/root',
      needs: async (app) => imports[app] ?? [],
    })
    return { renderer, loaded, runs }
  }
  const css = (app: string, file: string, at = file) =>
    `<link rel="stylesheet" href="http://localhost:3000/root/${at}/${file}.css" data-mariner-css="${app}" data-mariner-dev>`
  const cargoScript = (app: string, count: number) =>
    `<script type="application/json" data-mariner="cargo" data-app="${app}">{"count":${count}}</script>`

  it('renders an app with the modules and cargo of the apps it imports; their CSS and cargo in the head, in the context', async () => {
    const { renderer, loaded, runs } = setup({ nav: ['cart', 'bundled'] })
    const result = await renderer.renderIslands({ islands: [{ app: 'nav', props: { n: 1 } }] })
    expect(result.islands[0]).toMatchObject({ html: '<nav>1 <b>from nav 2</b> {"count":3}</nav>' })
    // cart's module loaded before nav's (nav's module-scope code may read it), bundled's never: nav's graph holds it
    expect(loaded).toEqual(['cart', 'nav'])
    expect(runs.sort()).toEqual(['bundled', 'cart', 'nav'])
    // nav's part: its CSS, its cargo, then cart's CSS under nav's name (removed once nav mounts) and the cargo of cart
    // and bundled (their code in the browser reads it)
    expect(result.head.replaceAll(' nonce=""', '')).toBe(
      [
        css('nav', 'nav', '_fleet/coast'),
        cargoScript('nav', 1),
        css('nav', 'cart', 'cart'),
        cargoScript('cart', 2),
        cargoScript('bundled', 3),
      ].join('\n'),
    )
    expect(tokenOf(result.context)).toEqual({
      v: 1,
      releases: {},
      cargo: { nav: { count: 1 }, cart: { count: 2 }, bundled: { count: 3 } },
      apps: ['nav', 'cart', 'bundled'],
    })

    // The page view's next call: cart's cargo carried, no head part for the apps the context lists
    const next = await renderer.renderIslands({
      islands: [
        { app: 'nav', props: { n: 2 } },
        { app: 'cart', props: { n: 3 } },
      ],
      context: result.context,
    })
    expect(next.islands.map((island) => island.html)).toEqual([
      '<nav>2 <b>from nav 2</b> {"count":3}</nav>',
      '<b>3 2</b>',
    ])
    expect(runs).toHaveLength(3)
    expect(next.head).toBe('')
  })

  it('gives an app the call renders its own head part, and an app two apps import once, by the first', async () => {
    const { renderer } = setup({ nav: ['cart'], stack: ['cart'] })
    const both = await renderer.renderIslands({
      islands: [
        { app: 'cart', props: { n: 5 } },
        { app: 'nav', props: { n: 1 } },
      ],
    })
    expect(both.islands.map((island) => island.html)).toEqual([
      '<b>5 2</b>',
      '<nav>1 <b>from nav 2</b> undefined</nav>',
    ])
    expect(both.head.replaceAll(' nonce=""', '').split('\n')).toEqual([
      css('cart', 'cart', 'cart'),
      cargoScript('cart', 2),
      css('nav', 'nav', '_fleet/coast'),
      cargoScript('nav', 1),
    ])
    const twice = await renderer.renderIslands({ islands: [{ app: 'stack' }, { app: 'nav', props: { n: 1 } }] })
    expect(twice.head.replaceAll(' nonce=""', '').split('\n')).toEqual([
      css('stack', 'stack', 'stack'),
      css('stack', 'cart', 'cart'),
      cargoScript('cart', 2),
      css('nav', 'nav', '_fleet/coast'),
      cargoScript('nav', 1),
    ])
  })

  it('loads the imported modules first, unless they import the app back', async () => {
    const { renderer, loaded } = setup({ stack: ['nav'], nav: ['cart'] })
    const result = await renderer.renderIslands({ islands: [{ app: 'stack' }] })
    expect(result.islands[0]).toMatchObject({ html: '<s>nav</s>' })
    expect(loaded).toEqual(['cart', 'nav', 'stack'])
    const cycle = setup({ nav: ['cart'], cart: ['nav'] })
    const both = await cycle.renderer.renderIslands({ islands: [{ app: 'nav', props: { n: 1 } }] })
    expect(both.islands[0]).toMatchObject({ html: '<nav>1 <b>from nav 2</b> undefined</nav>' })
    expect(cycle.loaded.sort()).toEqual(['cart', 'nav'])
  })

  it("leaves an app's islands to the browser when an app it needs cannot be loaded: not running, no ssr: true", async () => {
    const { renderer } = setup({ nav: ['plain'], stack: ['nav', 'gone'] })
    const result = await renderer.renderIslands({ islands: [{ app: 'nav' }, { app: 'stack' }] })
    expect(result.islands.map(({ error, attributes, html }) => ({ error, attributes, html }))).toEqual([
      {
        error: IMPORT_FAILED('nav', 'plain', NOT_SSR('plain')),
        attributes: { src: 'http://localhost:3000/root/nav/navigator.js' },
        html: undefined,
      },
      {
        error: IMPORT_FAILED('stack', 'gone', NOT_RUNNING('gone')),
        attributes: { src: 'http://localhost:3000/root/stack/navigator.js' },
        html: undefined,
      },
    ])
  })

  it("streams the imported apps' CSS in the start part, after the importing app's module", async () => {
    const { renderer } = setup({ nav: ['cart'] })
    const parts: { type: string; head?: string }[] = []
    for await (const part of renderer.renderIslandsStream({ islands: [{ app: 'nav', id: 'a', props: { n: 1 } }] }))
      parts.push(part)
    expect(parts[0]!.head!.replaceAll(' nonce=""', '').split('\n')).toEqual([
      css('nav', 'nav', '_fleet/coast'),
      '<link rel="modulepreload" href="http://localhost:3000/root/nav/navigator.js">',
      css('nav', 'cart', 'cart'),
    ])
    expect(parts[1]!.head!.split('\n')).toEqual([cargoScript('nav', 1), cargoScript('cart', 2)])
  })

  it("renders a preview page's island with the apps it imports, their CSS and cargo once", async () => {
    const { renderer } = setup({ nav: ['cart', 'bundled'] })
    const page = await renderer.render([{ id: 'nav-1', name: 'nav', props: { n: 1 } }], { nonce: '' })
    expect(page.islands.get('nav-1')).toMatchObject({ html: '<nav>1 <b>from nav 2</b> {"count":3}</nav>' })
    expect(page.head.trim().replaceAll(' nonce=""', '').split('\n')).toEqual([
      css('nav', 'nav', '_fleet/coast'),
      cargoScript('nav', 1),
      css('nav', 'cart', 'cart'),
      cargoScript('cart', 2),
      cargoScript('bundled', 3),
    ])
  })
})

describe("the renderer's parts", () => {
  it('walks the modules the navigator reaches, each once', () => {
    const shared = node('/shared.ts')
    const graph = node('/navigator.ts', [node('/a.ts', [shared]), node('/b.ts', [shared])])
    const vite = target(async () => ({}), graph).vite
    expect(reachedModules(vite, '/app/navigator.ts').map((mod) => mod.url)).toEqual([
      '/navigator.ts',
      '/a.ts',
      '/b.ts',
      '/shared.ts',
    ])
    expect(reachedModules(vite, '/other.ts')).toEqual([])
  })

  it("finds a router among the modules and their imports that does not render on the server: TanStack Router but React's", () => {
    expect(routerOf([node('/a.ts', [], ['@tanstack/vue-router'])])).toBe('TanStack Router')
    expect(routerOf([node('/a.ts', [], ['@tanstack/solid-router'])])).toBe('TanStack Router')
    // TanStack Router for React renders on the server (its server entry)
    expect(routerOf([node('/a.ts', [], ['@tanstack/react-router'])])).toBeUndefined()
    expect(routerOf([node('/a.ts', [], ['@tanstack/react-router/ssr/client'])])).toBeUndefined()
    expect(routerOf([{ ...node('/a.ts'), id: '\0mariner-helm-history:tanstack-router:app1' }])).toBeUndefined()
    // vue-router renders on the server (a router per page view), React Router too (its server entry)
    expect(routerOf([{ ...node('/a.ts'), id: '\0mariner-helm-history:vue-router:app1' }])).toBeUndefined()
    expect(routerOf([node('/a.ts', [], ['vue-router'])])).toBeUndefined()
    expect(routerOf([{ ...node('/a.ts'), id: '\0mariner-helm-history:react-router:app1' }])).toBeUndefined()
    expect(routerOf([node('/a.ts', [], ['react-router', 'mariner-fe/helm/react-router'])])).toBeUndefined()
    // Helm's defineRoutes tables render on the server
    expect(routerOf([node('/a.ts', [], ['mariner-fe/helm'])])).toBeUndefined()
    expect(routerOf([{ ...node('/a.ts'), id: '\0mariner-helm:app1' }])).toBeUndefined()
    expect(routerOf([node('/a.ts', [], ['vue', 'my-vue-router-helper'])])).toBeUndefined()
  })

  it("links the CSS modules that inject styles, marked sail dev's, with the nonce; not ?inline, ?url or ?raw ones", () => {
    const vite = target(async () => ({}), node('/navigator.ts')).vite
    const modules = [node('/a.css'), node('/b.scss?inline'), node('/c.css?url'), node('/d.ts'), node('/e.module.css')]
    expect(cssLinks('app1', vite, modules, 'https://dev.test', 'n"1')).toEqual([
      '<link rel="stylesheet" href="https://dev.test/root/app1/a.css" data-mariner-css="app1" data-mariner-dev nonce="n&#34;1">',
      '<link rel="stylesheet" href="https://dev.test/root/app1/e.module.css" data-mariner-css="app1" data-mariner-dev nonce="n&#34;1">',
    ])
  })

  it("embeds the cargo as JSON that never ends the script: null for what JSON can't say", () => {
    expect(embeddedCargo('a', { html: '</script><b>' })).toBe(
      '<script type="application/json" data-mariner="cargo" data-app="a">{"html":"\\u003c/script>\\u003cb>"}</script>',
    )
    expect(embeddedCargo('a', undefined)).toContain('>null</script>')
    expect(embeddedCargo('a', { n: 1n })).toContain('>null</script>')
  })
})
