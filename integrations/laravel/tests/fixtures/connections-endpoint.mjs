// A stand-in render endpoint that counts the TCP connections it accepted: each island rendered as `<p>{app}</p>`, as
// JSON or, for `Accept: application/x-ndjson`, streamed (a start line, a line per app, the end line). `GET /connections`
// answers the count so far (that request's own connection included). It keeps an idle connection open 5 s, as
// `sail serve` does (Node's default keepAliveTimeout). With a second argument, a path, it also listens on that Unix domain
// socket (a socket file there before is replaced, the file removed on exit): `GET /connections` (on the port) then
// also says `socket`, the connections accepted there, `hosts`, the calls' `Host` headers there, and `absolute`, the
// calls whose request line named a whole URL (a proxy's form: none should)
import { lstatSync, unlinkSync } from 'node:fs'
import http from 'node:http'

const port = Number(process.argv[2] ?? 4959)
const socketPath = process.argv[3] ?? ''
let connections = 0
let socketConnections = 0
let absolute = 0
const hosts = []

const read = (request) =>
  new Promise((done) => {
    let text = ''
    request.on('data', (chunk) => (text += chunk))
    request.on('end', () => done(text ? JSON.parse(text) : {}))
  })

const server = http.createServer(async (request, response) => {
  if (request.method === 'GET' && request.url === '/connections') {
    response.setHeader('content-type', 'application/json')
    const socket = socketPath ? { socket: socketConnections, hosts, absolute } : {}
    return response.end(JSON.stringify({ connections, ...socket }))
  }
  if (!request.url.startsWith('/')) absolute++
  if (request.socket.localPort === undefined) hosts.push(request.headers.host ?? null)
  const input = await read(request)
  const islands = (input.islands ?? []).map((island) => ({
    app: island.app,
    ...(island.id ? { id: island.id } : {}),
    html: `<p>${island.app}</p>`,
    attributes: { src: `/mfe/${island.app}/navigator.js`, ssr: '' },
  }))
  const end = { context: 'ctx', cacheControl: 'no-cache', cookies: [] }
  if ((request.headers.accept ?? '').includes('application/x-ndjson')) {
    response.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' })
    response.write(JSON.stringify({ type: 'start', head: '' }) + '\n')
    for (const app of new Set(islands.map((island) => island.app))) {
      const own = islands.filter((island) => island.app === app)
      response.write(JSON.stringify({ type: 'app', app, islands: own, head: '', markup: '' }) + '\n')
    }
    return response.end(JSON.stringify({ type: 'end', ...end }) + '\n')
  }
  response.setHeader('content-type', 'application/json')
  response.end(JSON.stringify({ islands, head: '', ...end }))
})
server.on('connection', () => connections++)
server.listen(port, '127.0.0.1', () => console.log(`connections endpoint on ${port}`))

if (socketPath) {
  const onSocket = http.createServer((request, response) => server.emit('request', request, response))
  onSocket.on('connection', () => socketConnections++)
  try {
    if (lstatSync(socketPath).isSocket()) unlinkSync(socketPath)
  } catch {
    // nothing there yet
  }
  onSocket.listen(socketPath)
  const remove = () => {
    try {
      unlinkSync(socketPath)
    } catch {
      // already gone
    }
    process.exit(0)
  }
  process.on('SIGTERM', remove)
  process.on('SIGINT', remove)
}
