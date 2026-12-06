import crypto from 'node:crypto'
import { CURRENT, isReleaseId } from './ids'

/**
 * Signed overrides. With a secret (`SAIL_OVERRIDE_SECRET`), `sail serve --overrides` takes an override only
 * when its value is signed with it: `app1@pr-123.1767225600.Zm9vYmFy…`, the release id, until when it is
 * good (Unix seconds) and an HMAC-SHA256 of the app, the id and the time (128 bits, base64url).
 * `sail releases sign app1 pr-123` mints one. Only a server can check a signature: a static `importmap.js`
 * cannot keep a secret, so with one `sail serve` answers a map without the releases `?mariner=` picks from
 */

const signature = (secret: string, app: string, id: string, expires: number) =>
  crypto.createHmac('sha256', secret).update(`${app}@${id}.${expires}`).digest().subarray(0, 16).toString('base64url')

/** A signed override value for `app`: `{id}.{expires}.{signature}` (`expires`: Unix seconds) */
export const signOverride = (secret: string, app: string, id: string, expires: number) =>
  `${id}.${expires}.${signature(secret, app, id, expires)}`

/** What a signed value says: the release, or why it is refused */
export type SignedOverride = { id: string; expires: number } | { problem: 'unsigned' | 'invalid' | 'expired' }

/**
 * Reads a signed override value for `app`: the release it names, when the signature is the secret's and
 * the time has not passed (`now` in ms). An unsigned value (`pr-123`), a signature of another secret, app or
 * release, and an expired one are refused
 */
export const checkOverride = (secret: string, app: string, value: string, now = Date.now()): SignedOverride => {
  const last = value.lastIndexOf('.')
  const middle = last > 0 ? value.lastIndexOf('.', last - 1) : -1
  const id = value.slice(0, middle)
  const expiresText = value.slice(middle + 1, last)
  if (middle < 1 || !/^\d{1,12}$/.test(expiresText) || !isReleaseId(id)) return { problem: 'unsigned' }
  const expires = Number(expiresText)
  const given = Buffer.from(value.slice(last + 1))
  const expected = Buffer.from(signature(secret, app, id, expires))
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return { problem: 'invalid' }
  if (expires * 1000 < now) return { problem: 'expired' }
  return { id, expires }
}

/** The release a value names for `app` (or `current`): what the header, the cookie and the endpoint take */
export type AcceptRelease = (app: string, value: string) => string | undefined

/** Without a secret: any release id, or `current` */
export const plainRelease: AcceptRelease = (_app, value) =>
  value === CURRENT || isReleaseId(value) ? value : undefined

/** With a secret: a value signed with it that has not expired, or `current` (dropping an override needs no signature) */
export const signedRelease =
  (secret: string, now: () => number = Date.now): AcceptRelease =>
  (app, value) => {
    if (value === CURRENT) return CURRENT
    const checked = checkOverride(secret, app, value, now())
    return 'id' in checked ? checked.id : undefined
  }
