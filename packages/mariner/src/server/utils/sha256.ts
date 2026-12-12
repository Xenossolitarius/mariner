import { hmac } from '@noble/hashes/hmac.js'
import { sha256 as nobleSha256 } from '@noble/hashes/sha2.js'

// SHA-256 and HMAC-SHA256 with `@noble/hashes` (audited, synchronous, no imports of Node): the serve handler runs
// where `node:crypto` is not (a Worker, Deno, Bun through Nitro), and its hashes are synchronous: an entity tag, a
// canary's bucket, a signed override. Each gives the bytes `node:crypto` gives (sha256.test.ts compares them).
// Noble's is 2 to 4 times as fast as the plain TypeScript it replaced (a canary seed: 180 ns, 8 KB: 16 µs)

const encoder = new TextEncoder()

/** The UTF-8 bytes of a string (bytes stay as they are) */
export const bytesOf = (data: Uint8Array | string): Uint8Array =>
  typeof data === 'string' ? encoder.encode(data) : data

/** The SHA-256 digest (32 bytes) of the bytes, or of a string's UTF-8 */
export const sha256 = (input: Uint8Array | string): Uint8Array => nobleSha256(bytesOf(input))

/** HMAC-SHA256 (32 bytes) of a message with a key (strings as UTF-8) */
export const hmacSha256 = (key: Uint8Array | string, message: Uint8Array | string): Uint8Array =>
  hmac(nobleSha256, bytesOf(key), bytesOf(message))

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

/** Each byte's two hex digits (here, not `@noble/hashes/utils.js`: the portable graph imports two of its modules) */
const HEX_BYTES = Array.from({ length: 256 }, (_, byte) => byte.toString(16).padStart(2, '0'))

/**
 * The SHA-256 of bytes, or of a string's UTF-8, as 64 lower-case hex digits: a key a cache store shares between
 * processes (hex: a directory store on a file system that ignores case keeps keys apart)
 */
export const sha256Hex = (input: Uint8Array | string) => {
  let hex = ''
  for (const byte of sha256(input)) hex += HEX_BYTES[byte]
  return hex
}

/** Two strings are equal, compared in a time that does not depend on where they differ */
export const constantTimeEqual = (a: string, b: string) => {
  if (a.length !== b.length) return false
  let difference = 0
  for (let i = 0; i < a.length; i++) difference |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return difference === 0
}
