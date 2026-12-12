#!/usr/bin/env node
// A fake page endpoint (`POST /{rootBase}/_mariner/page`) for the per-language packages' tests.
// Node with no dependencies. It answers as the contract says Mariner does (the checks, the
// answer's shape), with a pretend render in place of Mariner's:
//
//   node page-endpoint.mjs [--port 0] [--secret <secret>] [--root-base mariner] [--socket <path>]
//
// prints one line, `ready <render URL>` (`http://127.0.0.1:{port}/{rootBase}/_mariner/render`:
// the packages' MARINER_RENDER_URL; the page endpoint is its sibling `…/_mariner/page`), and
// exits when its stdin ends (the test process that started it went away).
//
// With `--socket <path>` it listens on that Unix domain socket instead of a port (a socket file
// left there before is replaced; anything else there stops it; the file is removed when it
// exits), the ready line names `http://localhost/{rootBase}/_mariner/render` (the URL a package
// keeps, its socket setting saying where to connect), and the echo adds `socket`: `{ host,
// connection }`, the call's `Host` header and the number of the connection it came on (1, 2, …
// in the order they were accepted: a kept connection's calls share one).
//
// The pretend render. Each island that renders here (`<mariner-island` with `ssr`, not
// `stream`, not `data-mariner-rendered`) gets `src="/fixture/{app}/navigator.js"` and
// `<fixture-render app="{app}">{its props as JSON, HTML-escaped}</fixture-render>` as its
// content; an island named `broken…`, or whose props are not JSON, fails: `ssr` removed, its
// fallback kept, an `error` in `islands`. One named `redirect…` redirects to its `to` prop: as a
// failed one, and the answer's `redirect` names the first island's target. The head part goes before `</head>` (else after
// `<body>`, else before the first island): per app a stylesheet link and, last, the echo
// `<script type="application/json" id="fixture-echo">`, what the fixture read from the call
// (`request`, `headers`, `base`, `authorization`, `cargo`: each page cargo script's JSON by app,
// `islands`: `{ app, id, props }`), with the page's CSP nonce on both. The answer:
//   cache-control  `no-store, private` when it drew a seed (the request's cookie has no
//                  `mariner_seed`), else `no-cache`, `private` added when the page's has it
//   vary           `Cookie`
//   cookies        `mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly` when it drew one
//   rendered       false when no island renders here (`html` as sent, nothing added, `headers` empty)
//
// Markers in the page drive the failure paths: `<!-- fixture:status=500 -->` (that status with
// `{ error }`), `<!-- fixture:delay=2000 -->` (the answer that many ms late),
// `<!-- fixture:bad-json -->` (a 200 that is not JSON), `<!-- fixture:bad-answer -->` (a 200
// JSON without `html`).
//
// The pipe (`Content-Type: text/html`): the page's bytes as the body, the call's metadata as
// headers, as Mariner takes them: `Mariner-Url` (an absolute http(s) URL, else 400), the
// visitor's headers as they came (the call's own left out: `host`, `content-type`,
// `content-length`, `authorization`, `accept`, `accept-encoding`, `connection` and the other connection
// headers, `expect`, every `mariner-*` but `mariner-release`), `Mariner-Page-Cache-Control`,
// `-Content-Security-Policy`, `-Vary` (the page's headers), `Mariner-Base`, `Mariner-Stream`
// (`buffered`/`false`, `in-order`, `any-order`/`true`; else 400); a charset other than UTF-8 is a
// 400. The same pretend render; the echo adds `stream` (the mode). The answer is the page itself,
// `text/html; charset=utf-8`, its metadata as headers: buffered, `Cache-Control` and `Vary` (the
// page's with `Cookie`) when an island renders here, `Set-Cookie` when it drew a seed, the
// islands' errors as `Mariner-Island-Errors` (JSON, `[{ app, id?, error }]`), an island's redirect
// as `Mariner-Island-Redirect` (its target; never on a streamed page), a `Content-Length`;
// streamed (`in-order`, `any-order`), `Cache-Control: no-store, private`, `X-Accel-Buffering: no`,
// `Set-Cookie` for a visitor without a seed, chunked, the page in two parts (before its first
// island, then the rest). The status and delay markers work as above (the delay before the
// headers: the first byte late); two more: `<!-- fixture:pause=500 -->` (that many ms between the
// two parts: a first byte in time, the rest later) and `<!-- fixture:cut -->` (the connection
// closed after the first part: Mariner gone mid-page).
import { lstatSync, unlinkSync } from 'node:fs'
import { createServer } from 'node:http'

const PAGE_MAX_BODY = 8 * 1024 * 1024

const options = { port: 0, secret: process.env.FIXTURE_SECRET ?? '', rootBase: 'mariner', socket: '' }
for (let index = 2; index < process.argv.length; index += 2) {
  const name = process.argv[index]
  const value = process.argv[index + 1] ?? ''
  if (name === '--port') options.port = Number(value)
  else if (name === '--secret') options.secret = value
  else if (name === '--root-base') options.rootBase = value.replace(/^\/+|\/+$/g, '')
  else if (name === '--socket') options.socket = value
  else {
    console.error(`page-endpoint: unknown option ${name}`)
    process.exit(2)
  }
}

const json = (status, value, headers = {}) => ({
  status,
  headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers },
  body: JSON.stringify(value),
})
const problem = (status, error, headers) => json(status, { error }, headers)

const escapeHtml = (text) =>
  String(text)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
const scriptJson = (value) =>
  JSON.stringify(value).replaceAll('<', '\\u003c').replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029')

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' }
const decodeAttribute = (value) =>
  value.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, name) => {
    if (name[0] === '#') {
      const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10)
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole
    }
    return NAMED[name.toLowerCase()] ?? whole
  })

// One start tag's attributes from `from` (just past the tag name): { attributes, end } where
// `end` is the offset after `>`.
function readTag(html, from) {
  const attributes = []
  let at = from
  for (;;) {
    while (at < html.length && /\s/.test(html[at])) at++
    if (at >= html.length) return { attributes, end: html.length }
    if (html[at] === '>') return { attributes, end: at + 1 }
    if (html.startsWith('/>', at)) return { attributes, end: at + 2 }
    const nameStart = at
    while (at < html.length && !/[\s=>]/.test(html[at]) && !html.startsWith('/>', at)) at++
    const name = html.slice(nameStart, at).toLowerCase()
    while (at < html.length && /\s/.test(html[at])) at++
    if (html[at] !== '=') {
      attributes.push({ name, value: '' })
      continue
    }
    at++
    while (at < html.length && /\s/.test(html[at])) at++
    let value
    if (html[at] === '"' || html[at] === "'") {
      const quote = html[at]
      const close = html.indexOf(quote, at + 1)
      const stop = close === -1 ? html.length : close
      value = html.slice(at + 1, stop)
      at = stop + 1
    } else {
      const start = at
      while (at < html.length && !/[\s>]/.test(html[at])) at++
      value = html.slice(start, at)
    }
    attributes.push({ name, value: decodeAttribute(value) })
  }
}

const attributeOf = (attributes, name) => attributes.find((attribute) => attribute.name === name)

function writeTag(attributes) {
  const parts = attributes.map(({ name, value }) =>
    value === '' && name === 'ssr' ? name : `${name}="${escapeHtml(value)}"`,
  )
  return `<mariner-island ${parts.join(' ')}>`
}

function cargoScripts(html) {
  const cargo = {}
  const pattern = /<script\b/gi
  let match
  while ((match = pattern.exec(html))) {
    const { attributes, end } = readTag(html, match.index + '<script'.length)
    const close = html.toLowerCase().indexOf('</script', end)
    if (close === -1) break
    if (attributeOf(attributes, 'data-mariner')?.value === 'cargo') {
      const app = attributeOf(attributes, 'data-app')?.value ?? ''
      try {
        cargo[app] = JSON.parse(html.slice(end, close))
      } catch (error) {
        cargo[app] = { fixtureError: `not JSON: ${error.message}` }
      }
    }
    pattern.lastIndex = close
  }
  return cargo
}

function nonceOf(policy) {
  const match = /'nonce-([^']+)'/.exec(policy ?? '')
  return match ? match[1] : ''
}

function render(input) {
  const html = input.html
  const lower = html.toLowerCase()
  const edits = []
  const islands = []
  const echoed = []
  const apps = []
  let firstIsland = -1
  let redirect
  let index = 0
  for (;;) {
    const start = lower.indexOf('<mariner-island', index)
    if (start === -1) break
    const after = lower[start + '<mariner-island'.length]
    if (after !== undefined && !/[\s>/]/.test(after)) {
      index = start + 1
      continue
    }
    const { attributes, end } = readTag(html, start + '<mariner-island'.length)
    const close = lower.indexOf('</mariner-island>', end)
    const contentEnd = close === -1 ? end : close
    index = close === -1 ? end : close + '</mariner-island>'.length
    if (
      !attributeOf(attributes, 'ssr') ||
      attributeOf(attributes, 'stream') ||
      attributeOf(attributes, 'data-mariner-rendered')
    )
      continue
    if (firstIsland === -1) firstIsland = start
    const app = attributeOf(attributes, 'name')?.value ?? ''
    const id = attributeOf(attributes, 'id')?.value
    let props = {}
    let error
    const propsText = attributeOf(attributes, 'props')?.value
    if (propsText !== undefined) {
      try {
        props = JSON.parse(propsText)
      } catch (cause) {
        error = `fixture: ${app}'s props are not JSON (${cause.message})`
      }
    }
    if (!error && app.startsWith('broken')) error = `fixture: ${app} failed`
    if (!error && app.startsWith('redirect')) {
      error = `fixture: ${app} redirected to ${props.to}`
      redirect ??= props.to
    }
    echoed.push({ app, ...(id === undefined ? {} : { id }), props })
    if (error) {
      edits.push({ from: start, to: end, text: writeTag(attributes.filter((attribute) => attribute.name !== 'ssr')) })
      islands.push({ app, ...(id === undefined ? {} : { id }), error })
      continue
    }
    const kept = attributes.filter((attribute) => attribute.name !== 'src')
    kept.push({ name: 'src', value: `/fixture/${app}/navigator.js` })
    edits.push({ from: start, to: end, text: writeTag(kept) })
    edits.push({
      from: end,
      to: contentEnd,
      text: `<fixture-render app="${escapeHtml(app)}">${escapeHtml(JSON.stringify(props))}</fixture-render>`,
    })
    islands.push({ app, ...(id === undefined ? {} : { id }) })
    if (!apps.includes(app)) apps.push(app)
  }
  if (firstIsland === -1) return { html, islands: [], rendered: false }

  const nonce = nonceOf(input.headers?.['content-security-policy'])
  const nonceAttribute = nonce ? ` nonce="${escapeHtml(nonce)}"` : ''
  const echo = {
    request: input.request,
    headers: input.headers ?? null,
    base: input.base ?? null,
    authorization: input.authorization,
    cargo: cargoScripts(html),
    islands: echoed,
    ...(input.stream !== undefined && { stream: input.stream }),
    ...(input.socket !== undefined && { socket: input.socket }),
  }
  const head =
    apps
      .map(
        (app) =>
          `<link rel="stylesheet" href="/fixture/${escapeHtml(app)}.css" data-mariner-css="${escapeHtml(app)}"${nonceAttribute}>`,
      )
      .join('') + `<script type="application/json" id="fixture-echo"${nonceAttribute}>${scriptJson(echo)}</script>`
  const headEnd = lower.indexOf('</head>')
  const body = /<body\b[^>]*>/i.exec(html)
  const headAt = headEnd !== -1 ? headEnd : body ? body.index + body[0].length : firstIsland
  edits.push({ from: headAt, to: headAt, text: head })

  edits.sort((a, b) => a.from - b.from || a.to - b.to)
  let out = ''
  let at = 0
  for (const edit of edits) {
    out += html.slice(at, edit.from) + edit.text
    at = edit.to
  }
  out += html.slice(at)
  return { html: out, islands, rendered: true, redirect }
}

function checkInput(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return 'the body is not a JSON object'
  if (typeof input.html !== 'string') return '`html` must be a string'
  const request = input.request
  if (request === null || typeof request !== 'object' || Array.isArray(request)) return '`request` must be an object'
  if (request.url !== undefined && typeof request.url !== 'string') return '`request.url` must be a string'
  if (request.headers !== undefined) {
    if (request.headers === null || typeof request.headers !== 'object' || Array.isArray(request.headers))
      return '`request.headers` must be an object'
    for (const [name, value] of Object.entries(request.headers)) {
      if (name !== name.toLowerCase()) return `request header names must be lower case: ${name}`
      if (typeof value !== 'string') return `request header ${name} must be a string`
    }
  }
  if (input.headers !== undefined) {
    if (input.headers === null || typeof input.headers !== 'object' || Array.isArray(input.headers))
      return '`headers` must be an object'
    for (const [name, value] of Object.entries(input.headers)) {
      if (!['cache-control', 'content-security-policy', 'vary'].includes(name))
        return `\`headers\` takes cache-control, content-security-policy and vary: ${name}`
      if (typeof value !== 'string') return `header ${name} must be a string`
    }
  }
  if (
    input.base !== undefined &&
    (typeof input.base !== 'string' || !input.base.startsWith('/') || input.base.startsWith('//'))
  ) {
    return '`base` must be a path starting with one /'
  }
  return undefined
}

// The call's own headers: never the visitor's
const CALL_HEADERS = new Set([
  'accept',
  'accept-encoding',
  'authorization',
  'connection',
  'content-length',
  'content-type',
  'expect',
  'host',
  'keep-alive',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
])
const PIPE_MODES = {
  buffered: 'buffered',
  false: 'buffered',
  'in-order': 'in-order',
  'any-order': 'any-order',
  true: 'any-order',
}

const islandErrors = (islands) => {
  const failed = islands.filter((island) => island.error !== undefined)
  if (!failed.length) return undefined
  return JSON.stringify(failed).replace(
    /[\u007f-\uffff]/g,
    (one) => `\\u${one.charCodeAt(0).toString(16).padStart(4, '0')}`,
  )
}

// A piped page: { status, headers, parts, cut? } (the body in parts: before the first island, the rest)
async function pipe(request, type, text) {
  const charset = /;\s*charset\s*=\s*"?([^";\s]+)/i.exec(type)?.[1]?.toLowerCase()
  if (charset !== undefined && charset !== 'utf-8' && charset !== 'utf8')
    return problem(400, `Content-Type: the page in UTF-8, not ${charset}`)
  const url = (request.headers['mariner-url'] ?? '').trim()
  if (!/^https?:\/\/[^/]/i.test(url) || !URL.canParse(url))
    return problem(400, 'Mariner-Url: the visitor’s URL, an absolute http(s) URL')
  const stream = request.headers['mariner-stream']?.trim().toLowerCase()
  const mode = stream ? PIPE_MODES[stream] : 'buffered'
  if (!mode) return problem(400, `Mariner-Stream: buffered, in-order or any-order (${stream} given)`)
  const base = request.headers['mariner-base']?.trim()
  if (base !== undefined && base !== '' && (!base.startsWith('/') || /[?#]/.test(base)))
    return problem(400, 'Mariner-Base: the page base, a path starting with / (or empty)')
  const visitor = {}
  const pageHeaders = {}
  for (const [name, value] of Object.entries(request.headers)) {
    if (name.startsWith('mariner-page-')) {
      const header = name.slice('mariner-page-'.length)
      if (['cache-control', 'content-security-policy', 'vary'].includes(header)) pageHeaders[header] = value
    } else if (!CALL_HEADERS.has(name) && (!name.startsWith('mariner-') || name === 'mariner-release')) {
      visitor[name] = value
    }
  }

  const delay = /<!--\s*fixture:delay=(\d+)\s*-->/.exec(text)
  if (delay) await new Promise((resolve) => setTimeout(resolve, Number(delay[1])))
  const status = /<!--\s*fixture:status=(\d+)\s*-->/.exec(text)
  if (status) return problem(Number(status[1]), `fixture: status ${status[1]}`)

  const input = {
    html: text,
    request: { url, headers: visitor },
    ...(Object.keys(pageHeaders).length && { headers: pageHeaders }),
    ...(base !== undefined && { base }),
  }
  const result = render({
    ...input,
    authorization: request.headers.authorization ?? null,
    stream: mode,
    socket: socketOf(request),
  })
  const cookie = visitor.cookie ?? ''
  const fresh = !/(?:^|;\s*)mariner_seed=/.test(cookie)
  const seedCookie = 'mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly'
  const first = result.html.toLowerCase().indexOf('<mariner-island')
  const split = first === -1 ? result.html.length : first
  const parts = [result.html.slice(0, split), result.html.slice(split)]
  const pause = Number(/<!--\s*fixture:pause=(\d+)\s*-->/.exec(text)?.[1] ?? 0)
  const cut = /<!--\s*fixture:cut\s*-->/.test(text)
  const headers = { 'content-type': 'text/html; charset=utf-8' }
  if (mode !== 'buffered') {
    headers['cache-control'] = 'no-store, private'
    headers['x-accel-buffering'] = 'no'
    if (fresh) headers['set-cookie'] = [seedCookie]
    return { status: 200, headers, parts, pause, cut, streamed: true }
  }
  if (result.rendered) {
    const drew = fresh
    const pagePrivate = /\bprivate\b/i.test(pageHeaders['cache-control'] ?? '')
    headers['cache-control'] = drew ? 'no-store, private' : pagePrivate ? 'no-cache, private' : 'no-cache'
    const vary = pageHeaders.vary
    headers.vary = !vary ? 'Cookie' : /(^|,)\s*(cookie|\*)\s*(,|$)/i.test(vary) ? vary : `${vary}, Cookie`
    if (drew) headers['set-cookie'] = [seedCookie]
    const errors = islandErrors(result.islands)
    if (errors) headers['mariner-island-errors'] = errors
    if (result.redirect !== undefined) headers['mariner-island-redirect'] = result.redirect
  }
  return { status: 200, headers, parts, pause, cut }
}

async function answer(request, text) {
  if (request.method !== 'POST') return problem(405, 'POST only', { allow: 'POST' })
  if (options.secret) {
    const match = /^Bearer +(\S+) *$/i.exec(request.headers.authorization ?? '')
    if (!match || match[1] !== options.secret) {
      return problem(401, 'a valid Authorization: Bearer token is required', {
        'www-authenticate': 'Bearer realm="mariner"',
      })
    }
  }
  if (text === undefined) return problem(413, `the page is larger than ${PAGE_MAX_BODY} bytes`)
  const type = request.headers['content-type'] ?? ''
  if (/^\s*text\/html\s*(;|$)/i.test(type)) return pipe(request, type, text)
  let input
  try {
    input = JSON.parse(text)
  } catch {
    return problem(400, 'the body is not JSON')
  }
  const wrong = checkInput(input)
  if (wrong) return problem(400, wrong)

  const delay = /<!--\s*fixture:delay=(\d+)\s*-->/.exec(input.html)
  if (delay) await new Promise((resolve) => setTimeout(resolve, Number(delay[1])))
  const status = /<!--\s*fixture:status=(\d+)\s*-->/.exec(input.html)
  if (status) return problem(Number(status[1]), `fixture: status ${status[1]}`)
  if (/<!--\s*fixture:bad-json\s*-->/.test(input.html)) {
    return {
      status: 200,
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
      body: '{"html": "not finished',
    }
  }
  if (/<!--\s*fixture:bad-answer\s*-->/.test(input.html))
    return json(200, { headers: {}, cookies: [], islands: [], rendered: true })

  const result = render({
    ...input,
    authorization: request.headers.authorization ?? null,
    socket: socketOf(request),
  })
  const cookie = input.request.headers?.cookie ?? ''
  const drew = result.rendered && !/(?:^|;\s*)mariner_seed=/.test(cookie)
  const pagePrivate = /\bprivate\b/i.test(input.headers?.['cache-control'] ?? '')
  const cacheControl = drew ? 'no-store, private' : pagePrivate ? 'no-cache, private' : 'no-cache'
  return json(200, {
    html: result.html,
    headers: result.rendered ? { 'cache-control': cacheControl, vary: 'Cookie' } : {},
    cookies: drew ? ['mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly'] : [],
    islands: result.islands,
    rendered: result.rendered,
    ...(result.redirect !== undefined && { redirect: result.redirect }),
  })
}

const pagePath = `${options.rootBase ? `/${options.rootBase}` : ''}/_mariner/page`

// On a socket: each connection numbered as it is accepted, for the echo
const connections = new WeakMap()
let accepted = 0
function socketOf(request) {
  if (!options.socket) return undefined
  return { host: request.headers.host ?? null, connection: connections.get(request.socket) ?? null }
}

const server = createServer((request, response) => {
  const path = new URL(request.url, 'http://fixture').pathname
  if (path !== pagePath) {
    request.resume()
    response.writeHead(404, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    response.end(JSON.stringify({ error: 'not found' }))
    return
  }
  const chunks = []
  let size = 0
  let tooLarge = false
  request.on('data', (chunk) => {
    size += chunk.length
    if (size > PAGE_MAX_BODY) tooLarge = true
    else chunks.push(chunk)
  })
  request.on('end', async () => {
    const reply = await answer(request, tooLarge ? undefined : Buffer.concat(chunks).toString('utf8'))
    if (!reply.parts) {
      response.writeHead(reply.status, { ...reply.headers, 'content-length': Buffer.byteLength(reply.body) })
      response.end(reply.body)
      return
    }
    // A piped page: its first part, then (after the pause) the rest; streamed ones chunked
    const [first, rest] = reply.parts
    const length = reply.streamed ? {} : { 'content-length': Buffer.byteLength(first) + Buffer.byteLength(rest) }
    response.writeHead(reply.status, { ...reply.headers, ...length })
    response.flushHeaders()
    // The first part on the wire before the pause (or the cut: destroying the socket drops what it has not sent)
    if (first) await new Promise((resolve) => response.write(first, () => resolve()))
    if (reply.pause) await new Promise((resolve) => setTimeout(resolve, reply.pause))
    if (reply.cut) {
      response.destroy()
      return
    }
    response.end(rest)
  })
})

const renderPath = `${options.rootBase ? `/${options.rootBase}` : ''}/_mariner/render`
if (options.socket) {
  server.on('connection', (socket) => connections.set(socket, ++accepted))
  // A socket file a fixture killed before left: replaced; anything else there is not ours
  let existing
  try {
    existing = lstatSync(options.socket)
  } catch {
    existing = undefined
  }
  if (existing && !existing.isSocket()) {
    console.error(`page-endpoint: ${options.socket} exists and is not a socket`)
    process.exit(2)
  }
  if (existing) unlinkSync(options.socket)
  process.on('exit', () => {
    try {
      unlinkSync(options.socket)
    } catch {
      // Gone already
    }
  })
  server.listen(options.socket, () => process.stdout.write(`ready http://localhost${renderPath}\n`))
} else {
  server.listen(options.port, '127.0.0.1', () => {
    const { port } = server.address()
    process.stdout.write(`ready http://127.0.0.1:${port}${renderPath}\n`)
  })
}
process.stdin.on('end', () => process.exit(0))
process.stdin.on('error', () => process.exit(0))
process.stdin.resume()
