import type http from 'node:http'
import { isFormType, PROXY_MAX_BODY } from '../server/proxy/options'

// A form an app's router may take (`islandActions`), as the Express middleware finds it when the route sends its page:
// a body parser may have read it by then (`express.urlencoded()`, `express.text()`, `express.raw()`, a `verify` that
// keeps `req.rawBody`), or nothing did yet. Express itself is never imported

/** What body parsers leave on the request */
type Parsed = { body?: unknown; rawBody?: unknown }

const said = new Set<string>()
const warnOnce = (message: string) => {
  if (said.has(message)) return
  said.add(message)
  console.warn(`[mariner] express: ${message}`)
}

/** A parsed urlencoded body written again: each field a string, or a list of them; undefined for nested ones */
const encoded = (body: object) => {
  const fields = new URLSearchParams()
  for (const [name, value] of Object.entries(body)) {
    for (const one of Array.isArray(value) ? (value as unknown[]) : [value]) {
      if (typeof one !== 'string') return undefined
      fields.append(name, one)
    }
  }
  return fields.toString()
}

/** The request's body, when nothing read it; undefined past the limit */
const unread = async (req: http.IncomingMessage) => {
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of req as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength
    if (size > PROXY_MAX_BODY) {
      warnOnce(`a form past ${PROXY_MAX_BODY} bytes runs no action`)
      return undefined
    }
    chunks.push(chunk)
  }
  return new Uint8Array(Buffer.concat(chunks))
}

/**
 * The form the request sent, as it came (or written again from `req.body`'s fields); undefined when it is none, or when
 * a parser left nothing to write it from (a multipart form `multer` read): said once, the page renders as for a `GET`
 */
export const formOf = async (req: http.IncomingMessage): Promise<string | Uint8Array | undefined> => {
  const type = req.headers['content-type']
  if (req.method !== 'POST' || !isFormType(type)) return undefined
  const { body, rawBody } = req as Parsed
  for (const one of [rawBody, body]) if (typeof one === 'string' || one instanceof Uint8Array) return one
  if (!req.readableDidRead) return unread(req)
  const fields = typeof body === 'object' && body !== null && /urlencoded/i.test(type ?? '') ? encoded(body) : undefined
  if (fields === undefined) {
    // Without its parameters: each multipart form has a boundary of its own
    const kind = type!.split(';')[0]!.trim().toLowerCase()
    warnOnce(
      `a form was read before its page was sent, and what is left cannot be given to an action (${kind}): keep its bytes as req.rawBody (the parser's verify option)`,
    )
  }
  return fields
}
