import http from 'node:http'

// One request at a time, its whole answer: the scenarios' checks and probes (the load itself is k6's, lib/k6.ts)

export type LoadRequest = {
  method?: 'GET' | 'POST'
  path: string
  headers?: Record<string, string>
  body?: string
}

type Answer = { status: number; headers: http.IncomingHttpHeaders; ttfb: number; total: number; body: string }

const send = (agent: http.Agent, port: number, request: LoadRequest, keep: boolean) =>
  new Promise<Answer>((resolve, reject) => {
    const started = performance.now()
    let ttfb = -1
    const chunks: Buffer[] = []
    const outgoing = http.request(
      {
        host: 'localhost',
        port,
        path: request.path,
        method: request.method ?? 'GET',
        headers: {
          ...request.headers,
          ...(request.body !== undefined && { 'content-length': Buffer.byteLength(request.body) }),
        },
        agent,
      },
      (response) => {
        response.on('data', (chunk: Buffer) => {
          if (ttfb < 0) ttfb = performance.now() - started
          if (keep) chunks.push(chunk)
        })
        response.once('end', () => {
          const total = performance.now() - started
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            ttfb: ttfb < 0 ? total : ttfb,
            total,
            body: keep ? Buffer.concat(chunks).toString('utf8') : '',
          })
        })
        response.once('error', reject)
      },
    )
    outgoing.once('error', reject)
    outgoing.end(request.body)
  })

/** One request, its whole answer: for checks */
export const fetchOnce = async (port: number, request: LoadRequest) => {
  const agent = new http.Agent({ keepAlive: false })
  try {
    return await send(agent, port, request, true)
  } finally {
    agent.destroy()
  }
}
