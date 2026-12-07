import { PREVIEW_DIR } from '../../constants'

/**
 * The preview pages' URLs, below `/{rootBase}/_preview` (`sail dev`, `sail serve --preview`):
 *
 * - `/_preview/{app}`: one app; `/_preview/{app1},{app3}`: these apps; `/_preview/@all`: every app (that mounts).
 *   Each is the page's Helm base (`window.__MARINER__.helm.base`): a path below it is a route of the apps
 *   (`/_preview/app1/shop/42` is app1's page at `/shop/42`), so a reload keeps the route
 * - `/_preview` (or `/_preview/`): every app, or `?apps=app1,app3`; the panel moves the URL to the forms above
 * - `/_preview/@panel.js`: the panel module
 * - `/_preview/@events`: an EventSource that says `reload` when the host template changes
 * - `/_preview/@host/{path}`: a file of the host template's folder (its CSS, images, scripts)
 * - `/_preview/@cargo/{app}`: the app's cargo, as the panel shows it
 *
 * The preview's own URLs are `@` segments, and a page of several apps names them with `,`: neither is ever in an
 * app's name (discovery slugifies names to letters, digits, `_` and `-`), so an app's page never meets them
 */
export type PreviewRoute =
  /**
   * A page: these apps, or every app (`null`). `base`: the Helm base, the page's own path as the request has it
   * (not decoded: Helm compares it with `location.pathname`)
   */
  | { type: 'page'; apps: string[] | null; base: string }
  | { type: 'panel' }
  | { type: 'events' }
  /** A host template file, the path relative to its folder (decoded) */
  | { type: 'host'; file: string }
  | { type: 'cargo'; app: string }

/** The segment of the page of every app: `/_preview/@all` */
export const ALL_APPS = '@all'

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

/** The path of the preview page of these apps (null: every app), its Helm base: `/{rootBase}/_preview/app1,app3` */
export const previewPagePath = (root: string, apps: string[] | null) =>
  `${previewBase(root)}/${apps ? apps.map(encodeURIComponent).join(',') : ALL_APPS}`

/** The preview route a request URL (path and query) is, under `/{rootBase}` (`root`); `null` when it is none */
export const previewRoute = (url: string, root: string): PreviewRoute | null => {
  const base = previewBase(root)
  const query = url.indexOf('?')
  const pathname = query === -1 ? url : url.slice(0, query)
  const search = query === -1 ? '' : url.slice(query)
  if (pathname === base || pathname === `${base}/`) {
    const apps = appsParameter(search)
    return { type: 'page', apps, base: previewPagePath(root, apps) }
  }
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
  // `/_preview/{app}`, `/_preview/{app},{app}`, `/_preview/@all`: the first segment; what follows is a route
  const segment = rest.split('/', 1)[0]
  const page = `${base}/${segment}`
  if (segment === ALL_APPS) return { type: 'page', apps: null, base: page }
  const names = decode(segment)
    ?.split(',')
    .map((name) => name.trim())
  if (!names || names.some((name) => !name || name.startsWith('@') || name.includes('/'))) return null
  return { type: 'page', apps: [...new Set(names)], base: page }
}
