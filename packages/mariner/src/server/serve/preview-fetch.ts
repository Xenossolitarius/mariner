import fs from 'node:fs'
import type http from 'node:http'
import { createPreviewHandler, type PreviewHandler, type PreviewHandlerOptions } from '../preview/handler'
import { readPreviewPanel } from '../preview/panel-file'
import { hostTemplateFile } from '../preview/template'

// The preview pages (`--preview`) for the fetch handler: the node-style preview handler `sail dev` uses too,
// given a Request and answering a Response. Node only (it reads and watches the host template), loaded by
// the handler when the first request comes with `preview` on. The handler gives it a renderer over the render
// service when it can import the server modules: the islands of `ssr` apps render on the server

export type PreviewFetchOptions = Omit<PreviewHandlerOptions, 'template' | 'readPanel'> & {
  /** The host template; default `mariner.host.html` in the working directory */
  template?: string
  /** The panel's module; default mariner-fe's own `dist/preview/index.mjs` */
  panel?: string
}

export type PreviewFetch = {
  /** The preview's answer to a GET or HEAD of one of its URLs (with `base`'s headers: CORS); null for any other */
  fetch: (request: Request, base: Headers) => Promise<Response> | null
  close: () => void
}

const encoder = new TextEncoder()

/**
 * Runs a node-style handler (`(req, res) => handled`) for a Request: what it uses of `req` (method, URL,
 * headers, `close`) and of `res` (`writeHead`, `write`, `end`, `headersSent`) over a streamed Response. The
 * request's abort, or the body's cancel, is `req`'s `close` (an event stream's client went away)
 */
export const answerNodeStyle = (
  handle: PreviewHandler['handle'],
  request: Request,
  base: Headers,
): Promise<Response> | null => {
  const url = new URL(request.url)
  const closers: (() => void)[] = []
  const close = () => {
    for (const listener of closers.splice(0)) listener()
  }
  const req = {
    method: request.method,
    url: url.pathname + url.search,
    headers: Object.fromEntries(request.headers),
    once: (event: string, listener: () => void) => {
      if (event === 'close') closers.push(listener)
      return req
    },
  }
  request.signal?.addEventListener('abort', close, { once: true })

  let controller: ReadableStreamDefaultController<Uint8Array> | undefined
  let done = false
  const body = new ReadableStream<Uint8Array>({
    start: (streamController) => {
      controller = streamController
    },
    cancel: () => {
      done = true
      close()
    },
  })
  const push = (chunk: string | Uint8Array | undefined | null) => {
    if (done || chunk === undefined || chunk === null) return
    controller?.enqueue(typeof chunk === 'string' ? encoder.encode(chunk) : chunk)
  }
  let respond: (response: Response) => void = () => {}
  const answered = new Promise<Response>((resolve) => {
    respond = resolve
  })
  let sent = false
  const res = {
    get headersSent() {
      return sent
    },
    writeHead: (status: number, more?: Record<string, string | string[]>) => {
      if (sent) return res
      sent = true
      const headers = new Headers(base)
      for (const [name, value] of Object.entries(more ?? {})) {
        if (!Array.isArray(value)) headers.set(name, value)
        else {
          headers.delete(name)
          for (const one of value) headers.append(name, one)
        }
      }
      const empty = request.method === 'HEAD' || status === 204 || status === 304
      respond(new Response(empty ? null : body, { status, headers }))
      return res
    },
    write: (chunk: string | Uint8Array) => {
      if (!sent) res.writeHead(200)
      push(chunk)
      return true
    },
    end: (chunk?: string | Uint8Array) => {
      if (!sent) res.writeHead(200)
      push(chunk)
      if (!done) {
        done = true
        controller?.close()
      }
      return res
    },
  }
  if (!handle(req as unknown as http.IncomingMessage, res as unknown as http.ServerResponse)) return null
  return answered
}

/** The preview pages as a fetch handler */
export const createPreviewFetch = ({ template, panel, ...options }: PreviewFetchOptions): PreviewFetch => {
  const handler = createPreviewHandler({
    ...options,
    template: template ?? hostTemplateFile(),
    readPanel: panel ? () => fs.promises.readFile(panel) : readPreviewPanel,
  })
  return { fetch: (request, base) => answerNodeStyle(handler.handle, request, base), close: handler.close }
}
