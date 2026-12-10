// SHA-256 and HMAC-SHA256 in plain TypeScript, with no imports. The serve handler runs where `node:crypto`
// is not (a Worker, Deno, Bun through Nitro), and its hashes are synchronous: an entity tag, a canary's
// bucket, a signed override. Each gives the bytes `node:crypto` gives (sha256.test.ts compares them)

const K = Uint32Array.from([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98,
  0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8,
  0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819,
  0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
  0xc67178f2,
])

const encoder = new TextEncoder()

/** The UTF-8 bytes of a string (bytes stay as they are) */
export const bytesOf = (data: Uint8Array | string): Uint8Array =>
  typeof data === 'string' ? encoder.encode(data) : data

const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n))

/** The SHA-256 digest (32 bytes) of the bytes, or of a string's UTF-8 */
export const sha256 = (input: Uint8Array | string): Uint8Array => {
  const data = bytesOf(input)
  const h = Uint32Array.from([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ])
  const w = new Uint32Array(64)
  const compress = (view: DataView, offset: number) => {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4)
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15]
      const b = w[i - 2]
      const s0 = rotr(a, 7) ^ rotr(a, 18) ^ (a >>> 3)
      const s1 = rotr(b, 17) ^ rotr(b, 19) ^ (b >>> 10)
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0
    }
    let [a, b, c, d, e, f, g, hh] = h
    for (let i = 0; i < 64; i++) {
      const t1 = (hh + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0
      hh = g
      g = f
      f = e
      e = (d + t1) | 0
      d = c
      c = b
      b = a
      a = (t1 + t2) | 0
    }
    h[0] += a
    h[1] += b
    h[2] += c
    h[3] += d
    h[4] += e
    h[5] += f
    h[6] += g
    h[7] += hh
  }

  // The whole blocks straight from the input; the rest, the 0x80 and the length in one or two more
  const whole = data.length - (data.length % 64)
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  for (let offset = 0; offset < whole; offset += 64) compress(view, offset)
  const rest = data.length - whole
  const tail = new Uint8Array(rest < 56 ? 64 : 128)
  tail.set(data.subarray(whole))
  tail[rest] = 0x80
  const tailView = new DataView(tail.buffer)
  const bits = data.length * 8
  tailView.setUint32(tail.length - 8, Math.floor(bits / 0x1_0000_0000))
  tailView.setUint32(tail.length - 4, bits >>> 0)
  for (let offset = 0; offset < tail.length; offset += 64) compress(tailView, offset)

  const digest = new Uint8Array(32)
  const out = new DataView(digest.buffer)
  for (let i = 0; i < 8; i++) out.setUint32(i * 4, h[i])
  return digest
}

/** HMAC-SHA256 (32 bytes) of a message with a key (strings as UTF-8) */
export const hmacSha256 = (key: Uint8Array | string, message: Uint8Array | string): Uint8Array => {
  let secret = bytesOf(key)
  if (secret.length > 64) secret = sha256(secret)
  const inner = new Uint8Array(64)
  const outer = new Uint8Array(64)
  for (let i = 0; i < 64; i++) {
    const byte = secret[i] ?? 0
    inner[i] = byte ^ 0x36
    outer[i] = byte ^ 0x5c
  }
  const text = bytesOf(message)
  const first = new Uint8Array(64 + text.length)
  first.set(inner)
  first.set(text, 64)
  const second = new Uint8Array(64 + 32)
  second.set(outer)
  second.set(sha256(first), 64)
  return sha256(second)
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

/** What the runtime has natively: `Uint8Array#toBase64` (V8 14, Node 25+), else Node's (and Bun's) `Buffer` */
type NativeBytes = Uint8Array & {
  toBase64?: (options: { alphabet: 'base64url'; omitPadding: boolean }) => string
}
type NodeBuffer = {
  from: (buffer: ArrayBufferLike, offset: number, length: number) => { toString: (encoding: 'base64url') => string }
}
const toBase64 = (Uint8Array.prototype as NativeBytes).toBase64
const NodeBuffer = (globalThis as { Buffer?: NodeBuffer }).Buffer

/**
 * Base64url without padding, as `Buffer#toString('base64url')` writes it: natively where the runtime can (a context
 * token is tens of kilobytes, and the string built a character at a time was a sixth of a render call's allocations)
 */
export const base64url = (bytes: Uint8Array) => {
  if (toBase64) return toBase64.call(bytes, { alphabet: 'base64url', omitPadding: true })
  if (NodeBuffer) return NodeBuffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64url')
  return base64urlInJs(bytes)
}

const fromBase64 = (Uint8Array as { fromBase64?: (text: string, options: { alphabet: 'base64url' }) => Uint8Array })
  .fromBase64

/** The bytes of base64url text (padding optional): natively where the runtime can. Throws on a character outside it */
export const bytesOfBase64url = (text: string): Uint8Array => {
  if (fromBase64) return fromBase64.call(Uint8Array, text, { alphabet: 'base64url' })
  return bytesOfBase64urlInJs(text)
}

/** `bytesOfBase64url` through `atob`, where the runtime has no `Uint8Array.fromBase64` (exported for its test) */
export const bytesOfBase64urlInJs = (text: string) => {
  const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'))
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

/** `base64url` in JavaScript, where the runtime has neither (exported for its test) */
export const base64urlInJs = (bytes: Uint8Array) => {
  let text = ''
  let i = 0
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2]
    text += ALPHABET[n >>> 18] + ALPHABET[(n >>> 12) & 63] + ALPHABET[(n >>> 6) & 63] + ALPHABET[n & 63]
  }
  const left = bytes.length - i
  if (left === 1) {
    const n = bytes[i] << 16
    text += ALPHABET[n >>> 18] + ALPHABET[(n >>> 12) & 63]
  } else if (left === 2) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8)
    text += ALPHABET[n >>> 18] + ALPHABET[(n >>> 12) & 63] + ALPHABET[(n >>> 6) & 63]
  }
  return text
}

/**
 * The content tag of bytes: the first 8 characters of their SHA-256 in base64url. A build names hashed files
 * with it (`contentHash`), and the serve handler's entity tags are it
 */
export const contentTag = (content: Uint8Array | string) => base64url(sha256(content)).slice(0, 8)

/** Two strings are equal, compared in a time that does not depend on where they differ */
export const constantTimeEqual = (a: string, b: string) => {
  if (a.length !== b.length) return false
  let difference = 0
  for (let i = 0; i < a.length; i++) difference |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return difference === 0
}
