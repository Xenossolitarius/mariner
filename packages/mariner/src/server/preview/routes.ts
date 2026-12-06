import { PREVIEW_DIR } from '../../constants'

/**
 * The preview pages' URLs, below `/{rootBase}/_preview` (`sail dev`, `sail serve --preview`):
 *
 * - `/_preview` (or `/_preview/`): every app, or `?apps=app1,app3`
 * - `/_preview/{app}`: one app
 * - `/_preview/@panel.js`: the panel module
 * - `/_preview/@events`: an EventSource that says `reload` when the host template changes
 * - `/_preview/@host/{path}`: a file of the host template's folder (its CSS, images, scripts)
 * - `/_preview/@cargo/{app}`: the app's cargo, as the panel shows it
 *
 * The preview's own files are `@` segments: `@` is never in an app's name (discovery slugifies names to
 * letters, digits, `_` and `-`), so `/_preview/{app}` and they never meet
 */
export type PreviewRoute =
  /** A page: these apps, or every app (`null`) */
  | { type: 'page'; apps: string[] | null }
  | { type: 'panel' }
  | { type: 'events' }
  /** A host template file, the path relative to its folder (decoded) */
  | { type: 'host'; file: string }
  | { type: 'cargo'; app: string }

/** `/{rootBase}/_preview` */
export const previewBase = (root: string) => `${root}/${PREVIEW_DIR}`

/** Where the host template's files are served from: `/{rootBase}/_preview/@host` */
export const hostBase = (root: string) => `${previewBase(root)}/@host`

const decode = (text: string) => {
  try {
    return decodeURIComponent(text)
  } catch {
    return null
  }
}

/** `?apps=app1,app3` (repeated too): the names, each once; none → `null` (every app) */
const appsParameter = (search: string) => {
  const names = new URLSearchParams(search)
    .getAll('apps')
    .flatMap((value) => value.split(','))
    .map((name) => name.trim())
    .filter(Boolean)
  return names.length > 0 ? [...new Set(names)] : null
}

/** The preview route a request URL (path and query) is, under `/{rootBase}` (`root`); `null` when it is none */
export const previewRoute = (url: string, root: string): PreviewRoute | null => {
  const base = previewBase(root)
  const query = url.indexOf('?')
  const pathname = query === -1 ? url : url.slice(0, query)
  const search = query === -1 ? '' : url.slice(query)
  if (pathname === base || pathname === `${base}/`) return { type: 'page', apps: appsParameter(search) }
  if (!pathname.startsWith(`${base}/`)) return null

  const rest = pathname.slice(base.length + 1)
  if (rest === '@panel.js') return { type: 'panel' }
  if (rest === '@events') return { type: 'events' }
  if (rest.startsWith('@host/')) {
    const file = decode(rest.slice('@host/'.length))
    return file ? { type: 'host', file } : null
  }
  if (rest.startsWith('@cargo/')) {
    const app = decode(rest.slice('@cargo/'.length))
    return app && !app.includes('/') ? { type: 'cargo', app } : null
  }
  // `/_preview/{app}` (a trailing slash too)
  const app = decode(rest.endsWith('/') ? rest.slice(0, -1) : rest)
  if (!app || app.includes('/') || app.startsWith('@')) return null
  return { type: 'page', apps: [app] }
}
