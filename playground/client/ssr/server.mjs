/**
 * `pnpm client:ssr`: the ssr fleet's production build, rendered on the server and hydrated in the browser (server
 * rendering is experimental), as a backend does it with Mariner's render service in its own process
 * (`createMarinerRenderer`, the Server rendering guide's "Rendering a page in your server"):
 *
 * 1. `sail build -n tides,logbook,buoy --rootBase ssr` from `playground/` (the built CLI: build mariner-fe first),
 *    into `playground/dist/ssr`; `--no-build` serves what is there.
 * 2. One server on port 8082 (`--port <n>`): `/` is `index.html` with its islands rendered by the render service in
 *    one call per page view (each app's release chosen once, its cargo run once, every island rendered by that
 *    release's server module; each island's `src` pinned to that release's module, logbook's (inline cargo) with
 *    `?mariner_cargo=page`; the head part, each app's CSS file and cargo once, before `</head>`; the page's
 *    `Cache-Control` and cookies from the answer); `/?ssr=0` the same page with client-only islands; every other path
 *    is the dist dir, answered by `createMarinerHandler` (`sail serve`'s handler: runtime cargo per request, inline
 *    cargo in `navigator.js`, none for a module asked with `?mariner_cargo=page`, 404 for the server modules).
 *    `/?stream=1` streams the page (server rendering's streamed pages) over one `renderIslandsStream` call: the
 *    headers before the first byte (`no-store, private`, `X-Accel-Buffering: no`, a seed cookie for a new visitor,
 *    sent as the call's `seed`), the head with the call's start part (each app's stylesheet and pinned module, before
 *    any render; within 1 s, else where the stream is), the island runtime loaded `async`. In any order (default), the
 *    page at once, each island with `stream` and a fallback, then each app's result (`markup`) as it finishes;
 *    `&order=in`, the page written top to bottom, each island in its place (`inOrderMarkup`) once its app's result
 *    came. `slow=logbook:1500` (`app:ms`, comma-separated) holds an app's result back, so the order is visible on
 *    localhost, where both render in milliseconds.
 *
 * `inspector.js` is the page's table of what each island got from the server and what the browser did with it.
 */
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { createMarinerHandler, createMarinerRenderer, inOrderMarkup, toNodeListener } from 'mariner-fe/server'

const here = import.meta.dirname
const playground = path.resolve(here, '../..')
const cli = path.resolve(playground, '../packages/mariner/bin/index.mjs')
const ROOT_BASE = 'ssr'
const APPS = ['tides', 'logbook', 'buoy']
const args = process.argv.slice(2)
const port = Number(args[args.indexOf('--port') + 1]) || 8082
const origin = `http://localhost:${port}`
const dist = path.join(playground, 'dist', ROOT_BASE)

if (!args.includes('--no-build')) {
  fs.rmSync(dist, { recursive: true, force: true })
  const built = spawnSync(process.execPath, [cli, 'build', '-n', APPS.join(','), '--rootBase', ROOT_BASE], {
    cwd: playground,
    stdio: 'inherit',
    env: { ...process.env, CI: '1' },
  })
  if (built.status !== 0) process.exit(built.status ?? 1)
}

// The render service over the build, its URLs (the islands' `src`, the head's links, the apps' asset URLs) on the
// origin the browser loads the build from: this server's
const renderer = createMarinerRenderer({ dist: path.join(playground, 'dist'), rootBase: ROOT_BASE, origin })

/** The page request's headers the service may read: the canary seed and overrides (cookies), what apps may read */
const FORWARDED = ['cookie', 'mariner-release', 'accept-language', 'user-agent']

const attribute = (value) => value.replace(/&/g, '&amp;').replace(/'/g, '&#39;')
const quoted = (value) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;')

// The page's islands, as index.html writes them: `<mariner-island id="…" name="…" props='…'></mariner-island>` (the
// id optional, either quote)
const ISLAND = /<mariner-island (?:id="([\w-]+)" )?name="([\w-]+)" props=(?:'([^']*)'|"([^"]*)")><\/mariner-island>/g

const renderPage = async (ssr, request, url) => {
  const template = fs.readFileSync(path.join(here, 'index.html'), 'utf8')
  const mode = (page) => page.replace(/data-mode="[^"]*"/, `data-mode="${ssr ? 'ssr' : 'client'}"`)
  if (!ssr) return { html: mode(template.replace('<!-- mariner:head -->', '')), cacheControl: 'no-store', cookies: [] }

  const islands = [...template.matchAll(ISLAND)].map(([tag, id, app, single, double]) => ({
    tag,
    id,
    app,
    props: JSON.parse(single ?? double.replace(/&quot;/g, '"')),
  }))
  // One page view, one call: every island of the page, the request it answers. Each island's id: the app's ids
  // (`useId`) include it, in the browser too
  const result = await renderer.renderIslands({
    islands: islands.map(({ id, app, props }) => ({ app, props, ...(id && { id }) })),
    request: {
      url: url.href,
      headers: Object.fromEntries(FORWARDED.map((name) => [name, request.headers[name]])),
    },
  })
  let page = template
  islands.forEach((island, i) => {
    const rendered = result.islands[i]
    // An island the service could not render keeps its content (here none) and mounts in the browser
    if (rendered.error) console.error(`[ssr] ${island.app}: ${rendered.error}`)
    // Its attributes: `src` (the release's module) and, with HTML, `ssr`; the release, for the inspector
    const attributes = Object.entries({
      ...rendered.attributes,
      ...(rendered.release && { 'data-release': rendered.release }),
    })
      .map(([name, value]) => (value === '' ? ` ${name}` : ` ${name}="${quoted(value)}"`))
      .join('')
    // A function: the HTML is not a replacement pattern (`$&` in it stays as it is)
    page = page.replace(
      island.tag,
      () =>
        `<mariner-island${island.id ? ` id="${island.id}"` : ''} name="${island.app}"${attributes} props='${attribute(JSON.stringify(island.props))}'>${rendered.html ?? ''}</mariner-island>`,
    )
  })
  return {
    html: mode(page.replace('<!-- mariner:head -->', () => result.head)),
    cacheControl: result.cacheControl,
    cookies: result.cookies,
  }
}

/** `slow=logbook:1500,tides:300`: app → how long its result is held back, in ms */
const delaysOf = (url) =>
  Object.fromEntries(
    (url.searchParams.get('slow') ?? '')
      .split(',')
      .map((pair) => pair.split(':'))
      .filter(([app, ms]) => APPS.includes(app) && Number(ms) > 0)
      .map(([app, ms]) => [app, Math.min(Number(ms), 10_000)]),
  )

const SEED = /(?:^|;\s*)mariner_seed=([\w-]{1,64})/

/** How long a streamed page waits for the call's start part before it ends its head (a later one: where the stream is) */
const START_WAIT = 1000

/**
 * A streamed page view: the headers at once, the head with the call's start part, then in any order the page up to
 * `</body>` (each island with `stream` and a fallback) and each app's result as its part of `renderIslandsStream`
 * arrives; in order, the page top to bottom, each island in its place once its app's part came. `slow=` holds a part
 * back
 */
const streamPage = async (request, response, url, inOrder) => {
  const template = fs.readFileSync(path.join(here, 'index.html'), 'utf8')
  const islands = [...template.matchAll(ISLAND)].map(([tag, id, app, single, double]) => ({
    tag,
    id: id ?? `${app}-${Math.random().toString(36).slice(2, 8)}`,
    app,
    props: JSON.parse(single ?? double.replace(/&quot;/g, '"')),
  }))
  // Headers go before any app has rendered: a streamed page is never stored, and a new visitor's canary seed is drawn
  // here and given to the call, so every app's side comes from the cookie the page sets
  const seed = SEED.test(request.headers.cookie ?? '') ? undefined : randomBytes(12).toString('base64url')
  response.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store, private',
    'X-Accel-Buffering': 'no',
    ...(seed && { 'Set-Cookie': `mariner_seed=${seed}; Max-Age=${30 * 24 * 60 * 60}; Path=/; SameSite=Lax; HttpOnly` }),
  })

  // The call at once: its start part first, then each app's part as it finishes (held back by `slow=`)
  const delays = delaysOf(url)
  let started
  const start = new Promise((resolve) => (started = resolve))
  const results = new Map(
    islands.map(({ app }) => {
      let give
      const part = new Promise((resolve) => (give = resolve))
      return [app, { part, give }]
    }),
  )
  const reading = (async () => {
    const held = []
    for await (const part of renderer.renderIslandsStream({
      islands: islands.map(({ id, app, props }) => ({ app, props, id })),
      request: { url: url.href, headers: Object.fromEntries(FORWARDED.map((name) => [name, request.headers[name]])) },
      ...(seed && { seed }),
    })) {
      if (part.type === 'start') started(part.head)
      if (part.type !== 'app') continue
      for (const island of part.islands) if (island.error) console.error(`[ssr] ${part.app}: ${island.error}`)
      const give = () => results.get(part.app)?.give(part)
      const delay = delays[part.app] ?? 0
      if (delay) held.push(new Promise((done) => setTimeout(done, delay)).then(give))
      else give()
    }
    await Promise.all(held)
  })()
    // The islands with no result mount in the browser
    .catch((error) => console.error('[ssr] the stream failed:', error))
    .finally(() => {
      started('')
      for (const [app, { give }] of results) give({ app, head: '', islands: [] })
    })

  let page = template
    .replace(/data-mode="[^"]*"/, `data-mode="${inOrder ? 'in-order' : 'stream'}"`)
    // A deferred module would start nothing before the document ends
    .replace(
      '<script type="module" src="/ssr/mariner-island.js">',
      '<script type="module" async src="/ssr/mariner-island.js">',
    )
    // The inspector a classic script, run as the parser reaches it: in any order below the islands (before any
    // result), in order in the head (it sees each island arrive)
    .replace(
      '<script type="module" src="/inspector.js"></script>',
      inOrder ? '<script src="/inspector.js"></script>' : '',
    )
  if (!inOrder) page = page.replace('</main>', '</main>\n    <script src="/inspector.js"></script>')
  for (const island of islands) {
    page = page.replace(island.tag, () =>
      inOrder
        ? island.tag
        : `<mariner-island id="${island.id}" name="${island.app}" stream props='${attribute(JSON.stringify(island.props))}'><p class="island-waiting">Waiting for ${island.app}'s server render…</p></mariner-island>`,
    )
  }

  // The head up to Mariner's part, the start part (each app's stylesheet and module, before any render), the rest
  const [top, rest] = page.split('<!-- mariner:head -->')
  response.write(top)
  const early = await Promise.race([start, new Promise((resolve) => setTimeout(resolve, START_WAIT, null))])
  if (early) response.write(early)
  // Later: where the stream is
  else void start.then((head) => head && response.write(head))

  const end = rest.lastIndexOf('</body>')
  if (inOrder) {
    // The page top to bottom: each island in its place once its app's part came, its app's head part before its first
    let at = 0
    const seen = new Set()
    for (const island of islands) {
      const index = rest.indexOf(island.tag, at)
      response.write(rest.slice(at, index))
      const part = await results.get(island.app).part
      response.write(
        inOrderMarkup(part, {
          id: island.id,
          props: island.props,
          fallback: `<p class="island-waiting">Loading ${island.app}…</p>`,
          head: !seen.has(island.app),
        }),
      )
      seen.add(island.app)
      at = index + island.tag.length
    }
    response.write(rest.slice(at, end))
  } else {
    response.write(rest.slice(0, end))
    await Promise.all(
      [...results.values()].map(({ part }) => part.then((one) => one.markup && response.write(one.markup))),
    )
  }
  await reading
  response.end(rest.slice(end))
}

const handler = toNodeListener(createMarinerHandler({ dist: path.join(playground, 'dist'), rootBase: ROOT_BASE }))

const server = http.createServer((request, response) => {
  const url = new URL(request.url ?? '/', origin)
  if (url.pathname === '/inspector.js') {
    response.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' })
    response.end(fs.readFileSync(path.join(here, 'inspector.js')))
    return
  }
  if (url.pathname !== '/' && url.pathname !== '/index.html') return handler(request, response)
  if (url.searchParams.get('stream') === '1') {
    streamPage(request, response, url, url.searchParams.get('order') === 'in').catch((error) => {
      console.error(error)
      response.destroy(error)
    })
    return
  }
  renderPage(url.searchParams.get('ssr') !== '0', request, url).then(
    ({ html, cacheControl, cookies }) => {
      response.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': cacheControl,
        ...(cookies.length > 0 && { 'Set-Cookie': cookies }),
      })
      response.end(html)
    },
    (error) => {
      console.error(error)
      response.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
      response.end(`The render failed:\n\n${error?.stack ?? error}`)
    },
  )
})
server.listen(port, 'localhost', () => {
  console.log(
    `\nServer rendering (production build): ${origin}/  ·  streamed: ${origin}/?stream=1&slow=logbook:1500  ·  in order: ${origin}/?stream=1&order=in&slow=logbook:1500  ·  browser only: ${origin}/?ssr=0\n`,
  )
})
