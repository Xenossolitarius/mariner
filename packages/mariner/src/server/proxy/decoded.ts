// The site's answer when Deno's fetch asked for it: Deno leaves a body as the site encoded it when the request names
// its own `Accept-Encoding` (the proxy's `identity`), where Node's, Bun's and Workers' fetch decode it whatever was
// asked. A site that compresses its pages anyway is decoded here, so the proxy reads the same bytes everywhere. No
// imports: the Nitro module's Deno builds run it

/** The codings as `DecompressionStream` names them (one a runtime has no decoder for throws when it is made) */
const FORMATS: Readonly<Record<string, string>> = {
  gzip: 'gzip',
  'x-gzip': 'gzip',
  deflate: 'deflate',
  br: 'brotli',
  zstd: 'zstd',
}

/** The decoders of a `Content-Encoding`, the last coding's first; undefined when one is missing */
const decodersOf = (encoding: string) => {
  const decoders: DecompressionStream[] = []
  for (const coding of encoding.split(',').toReversed()) {
    const format = FORMATS[coding.trim().toLowerCase()]
    if (!format) return undefined
    try {
      decoders.push(new DecompressionStream(format as CompressionFormat))
    } catch {
      return undefined
    }
  }
  return decoders
}

/**
 * The answer with its body decoded, `Content-Encoding` and `Content-Length` gone; the answer itself when nothing is
 * encoded, or in a coding with no decoder here (its header stays: the browser decodes it, no island renders)
 */
export const decoded = (response: Response): Response => {
  const encoding = response.headers.get('content-encoding')
  const decoders = encoding ? decodersOf(encoding) : undefined
  if (!decoders) return response
  const headers = new Headers(response.headers)
  headers.delete('content-encoding')
  headers.delete('content-length')
  let body: ReadableStream<BufferSource> | null = response.body
  for (const decoder of decoders) body = body?.pipeThrough(decoder) ?? null
  return new Response(body, { status: response.status, statusText: response.statusText, headers })
}
