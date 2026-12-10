import { allowedReturn, formatReleaseList, RELEASE_COOKIE } from '../releases/choice'
import { CURRENT } from '../releases/ids'
import type { AcceptRelease } from '../releases/signing'
import { escapeHtml } from '../utils/html'
import { MIME_TYPES } from '../utils/mime'
import { bytesResponse } from './bytes-response'
import type { ServeState } from './state'

export type OverrideRequest = {
  request: Request
  url: URL
  /** The response's headers so far (CORS) */
  headers: Headers
  current: ServeState
  /** The `mariner_release` cookie's values as it keeps them (signed ones as they were given) */
  cookie: Map<string, string>
  accept: AcceptRelease
  signed: boolean
  /** The attributes of the cookie it sets (path, same-site, HttpOnly, Secure) */
  attributes: string
}

/**
 * `/{rootBase}/_mariner/override?app1=pr-123&return=<page>`: sets the browser's overrides (`app=current`
 * drops one, `clear` all) in the `mariner_release` cookie, for its session. Sends it back to `return` when
 * that is on the origin it came from or on this server's; otherwise answers a page saying what it set. An
 * app or release the dir does not have, or with a secret a value not signed with it, changes nothing (404)
 */
export const answerOverride = ({
  request,
  url,
  headers,
  current,
  cookie,
  accept,
  signed,
  attributes,
}: OverrideRequest) => {
  const releases = url.searchParams.has('clear') ? new Map<string, string>() : new Map(cookie)
  const problems: string[] = []
  for (const [app, value] of url.searchParams) {
    if (app === 'return' || app === 'clear') continue
    const served = current.apps.get(app)
    const id = accept(app, value)
    if (!served) problems.push(`There is no app "${app}" here.`)
    else if (id === CURRENT) releases.delete(app)
    else if (id === undefined && signed) {
      problems.push(`${app}: the override is not signed with this server's secret, or it expired (sail releases sign).`)
    } else if (id === undefined || !served.records.has(id)) problems.push(`${app} has no release "${value}" here.`)
    else releases.set(app, signed ? value : id)
  }
  headers.set('Cache-Control', 'no-store')
  headers.set('Content-Type', MIME_TYPES['.html'])
  const page = (status: number, html: string) =>
    bytesResponse(request.method === 'HEAD' ? null : html, { status, headers })
  if (problems.length > 0) {
    return page(404, overridePage('Nothing changed', problems, current, cookie, undefined, accept, signed))
  }
  const value = encodeURIComponent(formatReleaseList(releases))
  headers.set('Set-Cookie', `${RELEASE_COOKIE}=${value}; ${releases.size === 0 ? 'Max-Age=0; ' : ''}${attributes}`)
  const host = request.headers.get('host') ?? 'localhost'
  const own = `${request.headers.get('x-forwarded-proto') === 'https' ? 'https' : url.protocol.slice(0, -1)}://${host}`
  const target = allowedReturn(url.searchParams.get('return'), request.headers.get('referer') ?? undefined, own)
  if (target) {
    headers.set('Location', target)
    return new Response(null, { status: 302, headers })
  }
  const asked = url.searchParams.get('return')
  return page(200, overridePage('Overrides set', [], current, releases, asked ?? undefined, accept, signed))
}

/** The override endpoint's page: what this browser is given, and the releases there are */
const overridePage = (
  title: string,
  problems: string[],
  current: ServeState,
  releases: Map<string, string>,
  back: string | undefined,
  accept: AcceptRelease,
  signed: boolean,
) => {
  const items = [...releases].map(
    ([app, value]) => `<li><code>${escapeHtml(app)}@${escapeHtml(accept(app, value) ?? value)}</code></li>`,
  )
  // Signed: a release is picked with a signed value only, so the page lists none of them
  const apps = [...current.apps]
    .filter(() => !signed)
    .filter(([, served]) => served.records.size > 0)
    .map(
      ([app, served]) =>
        `<li><code>${escapeHtml(app)}</code>: ${[...served.records.keys()]
          .map((id) => `<code>${escapeHtml(id)}</code>${id === served.live ? ' (live)' : ''}`)
          .join(', ')}</li>`,
    )
  // Not a link: a page of this server never sends anyone to another origin it was handed
  const link = back
    ? `<p>Not sent back to <code>${escapeHtml(back)}</code>: it is not on the origin you came from. Go back yourself.</p>`
    : ''
  return [
    '<!doctype html><meta charset="utf-8"><title>Mariner overrides</title>',
    `<h1>${escapeHtml(title)}</h1>`,
    ...problems.map((problem) => `<p>${escapeHtml(problem)}</p>`),
    items.length > 0
      ? `<p>This browser runs:</p><ul>${items.join('')}</ul>`
      : '<p>This browser runs the live releases.</p>',
    apps.length > 0 ? `<p>Releases here:</p><ul>${apps.join('')}</ul>` : '',
    link,
    '',
  ].join('\n')
}
