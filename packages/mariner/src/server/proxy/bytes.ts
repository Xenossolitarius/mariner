// Mariner in front of the page (server rendering, experimental): the page's bytes as the proxy holds and writes them.
// A page is never decoded as a whole: its bytes go out as the site sent them (whatever their encoding), the scanner's
// offsets are byte offsets, and only what is read (a name, an attribute's value, a JSON script) or written (an
// island's HTML, a head part) is decoded or encoded. No imports of Node: Workers run it too

const decoder = new TextDecoder('utf-8', { ignoreBOM: true })
const encoder = new TextEncoder()

/** UTF-8 bytes as text (a byte that is no UTF-8 is U+FFFD) */
export const utf8Text = (bytes: Uint8Array) => {
  // Names and attribute values: short and ASCII, read faster than the decoder's call (which answers the rest)
  if (bytes.length <= 24) {
    let text = ''
    for (let i = 0; i < bytes.length; i++) {
      const byte = bytes[i]!
      if (byte > 0x7f) return decoder.decode(bytes)
      text += String.fromCharCode(byte)
    }
    return text
  }
  return decoder.decode(bytes)
}

/**
 * Bytes written one part after another into one buffer: page bytes as they are, text as UTF-8 (encoded in place, no
 * copy of its own). The buffer grows as needed: give the bytes the parts take, a byte per character of text (all of
 * an ASCII text), to write them with no copy at all
 */
export class ByteWriter {
  #bytes: Uint8Array
  #length = 0

  constructor(capacity: number) {
    this.#bytes = new Uint8Array(capacity)
  }

  #room(more: number) {
    if (this.#length + more <= this.#bytes.length) return
    const grown = new Uint8Array(Math.max(this.#bytes.length * 2, this.#length + more))
    grown.set(this.#bytes.subarray(0, this.#length))
    this.#bytes = grown
  }

  bytes(part: Uint8Array) {
    this.#room(part.length)
    this.#bytes.set(part, this.#length)
    this.#length += part.length
  }

  text(part: string) {
    if (part.length === 0) return
    let rest = part
    // First as if every character were a byte; what did not fit then takes at most three bytes a character
    this.#room(rest.length)
    for (;;) {
      const { read, written } = encoder.encodeInto(rest, this.#bytes.subarray(this.#length))
      this.#length += written
      if (read >= rest.length) return
      rest = rest.slice(read)
      this.#room(rest.length * 3)
    }
  }

  /** What was written */
  done(): Uint8Array {
    return this.#length === this.#bytes.length ? this.#bytes : this.#bytes.subarray(0, this.#length)
  }
}

/** Parts as one buffer: a part alone as it is */
export const joinedBytes = (parts: readonly (Uint8Array | string)[]) => {
  if (parts.length === 1 && typeof parts[0] !== 'string') return parts[0]!
  let size = 0
  for (const part of parts) size += part.length
  const writer = new ByteWriter(size)
  for (const part of parts) {
    if (typeof part === 'string') writer.text(part)
    else writer.bytes(part)
  }
  return writer.done()
}

/**
 * A streamed page's bytes as they came (each chunk kept as it is), from the first one not forgotten: `range` the views
 * of a stretch of the page, `slice` it as one buffer (a view when one chunk holds it), `drop` forgets what is before
 * an offset. Offsets are the page's
 */
export const createPageBytes = () => {
  const chunks: Uint8Array[] = []
  /** The page's offset of each chunk's first byte */
  const starts: number[] = []
  let received = 0

  /** The index of the chunk holding the page's byte at `at` */
  const chunkAt = (at: number) => {
    let index = 0
    while (index < chunks.length - 1 && starts[index + 1]! <= at) index++
    return index
  }

  const range = (start: number, end: number): Uint8Array[] => {
    const parts: Uint8Array[] = []
    if (end <= start) return parts
    for (let index = chunkAt(start); index < chunks.length && starts[index]! < end; index++) {
      const from = Math.max(start - starts[index]!, 0)
      const to = Math.min(end - starts[index]!, chunks[index]!.length)
      parts.push(from === 0 && to === chunks[index]!.length ? chunks[index]! : chunks[index]!.subarray(from, to))
    }
    return parts
  }

  return {
    push: (chunk: Uint8Array) => {
      if (chunk.length === 0) return
      chunks.push(chunk)
      starts.push(received)
      received += chunk.length
    },
    /** The offset after the last byte that came */
    get received() {
      return received
    },
    range,
    slice: (start: number, end: number) => joinedBytes(range(start, end)),
    /** Forgets every chunk that ends before `until` */
    drop: (until: number) => {
      let count = 0
      while (count < chunks.length && starts[count]! + chunks[count]!.length <= until) count++
      if (count > 0) {
        chunks.splice(0, count)
        starts.splice(0, count)
      }
    },
  }
}
