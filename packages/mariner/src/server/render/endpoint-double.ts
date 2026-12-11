import http from 'node:http'
import type { AddressInfo } from 'node:net'
import type { RenderedIsland, RenderIslandsInput, RenderIslandsResult } from './call'
import { cssLink, embeddedCargo } from './page'

// The tests' render endpoint (`POST /{rootBase}/_mariner/render`), answering as the contract says Mariner does with a
// pretend render: each island `<p>{app} {props as JSON}</p>`, `src` `{origin}/{rootBase}/{app}/navigator-a.js` and
// `ssr`; the head part per app the context does not list (its stylesheet, its cargo when given and not embedded); the
// context `apps:{app,app}` (each call's apps added to the carried ones); `no-store`; a seed cookie when the forwarded
// `cookie` header has no `mariner_seed`. An island named `broken` fails (no HTML, an `error`). Its props drive the
// failure paths: `{ delay: ms }` answers that late, `{ status: n }` answers that status with `{ error }`, `{ answer:
// 'text' }` a 200 that is no JSON, `{ answer: 'shape' }` a 200 JSON that is no render result. Not shipped: tests only

export type EndpointCall = { headers: http.IncomingHttpHeaders; body: RenderIslandsInput }

export type EndpointDouble = {
  /** The render endpoint's URL (on a socket: `http://mariner.test/…`, the host only the `Host` header) */
  url: string
  /** What each call sent */
  calls: EndpointCall[]
  /** How many connections it accepted */
  connections: () => number
  close: () => Promise<void>
}

const contextApps = (context: string | string[] | undefined) =>
  typeof context === 'string' && context.startsWith('apps:') ? context.slice(5).split(',').filter(Boolean) : []

export const startEndpointDouble = async ({
  secret,
  rootBase = 'mfe',
  origin = 'https://cdn.test',
  socket,
}: {
  secret?: string
  rootBase?: string
  origin?: string
  /** A Unix domain socket's path to listen on in place of a port on 127.0.0.1 */
  socket?: string
} = {}): Promise<EndpointDouble> => {
  const calls: EndpointCall[] = []
  const path = `/${rootBase}/_mariner/render`
  const server = http.createServer((req, res) => {
    const send = (status: number, body: string, type = 'application/json') => {
      res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' })
      res.end(body)
    }
    if (req.url !== path) return send(404, JSON.stringify({ error: 'not found' }))
    if (req.method !== 'POST') return send(405, JSON.stringify({ error: 'POST only' }))
    if (secret !== undefined && req.headers.authorization !== `Bearer ${secret}`) {
      return send(401, JSON.stringify({ error: 'a secret is needed' }))
    }
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      let body: RenderIslandsInput
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as RenderIslandsInput
      } catch {
        return send(400, JSON.stringify({ error: 'not JSON' }))
      }
      calls.push({ headers: req.headers, body })
      const asked = (key: string) =>
        body.islands.map((island) => island.props?.[key]).find((value) => value !== undefined)
      const answer = () => {
        const status = asked('status')
        if (typeof status === 'number') return send(status, JSON.stringify({ error: `status ${status} asked` }))
        const kind = asked('answer')
        if (kind === 'text') return send(200, 'not JSON', 'text/plain')
        if (kind === 'shape') return send(200, JSON.stringify({ islands: [] }))
        const carried = contextApps(body.context)
        const apps = [...new Set(body.islands.map((island) => island.app))]
        const fresh = apps.filter((app) => !carried.includes(app))
        const headers = body.request?.headers ?? {}
        const cookie = String(headers.cookie ?? '')
        const result: RenderIslandsResult = {
          islands: body.islands.map(({ app, id, props }): RenderedIsland =>
            app === 'broken'
              ? { app, ...(id !== undefined && { id }), attributes: {}, ms: 1, error: 'broken on purpose' }
              : {
                  app,
                  ...(id !== undefined && { id }),
                  html: `<p>${app} ${JSON.stringify(props ?? {})}</p>`,
                  attributes: { src: `${origin}/${rootBase}/${app}/navigator-a.js`, ssr: '' },
                  ms: 1,
                },
          ),
          head: fresh
            .map(
              (app) =>
                cssLink(app, `${origin}/${rootBase}/${app}/style.css`, body.nonce) +
                (body.cargo && Object.hasOwn(body.cargo, app) && !body.embedded?.includes(app)
                  ? embeddedCargo(app, body.cargo[app], body.nonce)
                  : ''),
            )
            .join(''),
          context: `apps:${[...carried, ...fresh].join(',')}`,
          cacheControl: 'no-store',
          cookies: /(^|;\s*)mariner_seed=/.test(cookie) ? [] : [`mariner_seed=${body.seed}; Path=/; SameSite=Lax`],
        }
        send(200, JSON.stringify(result))
      }
      const delay = asked('delay')
      if (typeof delay === 'number') setTimeout(answer, delay)
      else answer()
    })
  })
  let connections = 0
  server.on('connection', () => connections++)
  if (socket !== undefined) await new Promise<void>((resolve) => server.listen(socket, resolve))
  else await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const url =
    socket !== undefined
      ? `http://mariner.test${path}`
      : `http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`
  return {
    url,
    calls,
    connections: () => connections,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
}
