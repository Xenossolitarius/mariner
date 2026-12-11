import { escapeHtml } from '../navigator/escape'
import { embeddedCargo } from '../server/render/page'

// The island tag and the cargo script a view prints (`mariner-fe/express`, server rendering, experimental): byte for
// byte what the packages under `integrations/` write (the page endpoint's contract), so a page made with them renders
// the same through the middleware, the page endpoint or the proxy. No imports of Node

/** An island's options: what the tag says besides its app and props */
export type IslandTagOptions = {
  /**
   * HTML the view made, written as it is: what the island shows before its app runs, and in its place when the
   * render fails (escape any text in it)
   */
  fallback?: string
  /** The island's `id`: what `useId` and the render's `id` take; a streamed page needs one per island (else assigned) */
  id?: string
  /** `eager`, `visible` or `idle` */
  loading?: 'eager' | 'visible' | 'idle'
  /** How long the island waits for its app, in ms */
  timeout?: number
  /** The navigator's URL, in place of the one the island runtime derives (the render pins its own) */
  src?: string
  /** `false`: a client-only island (no `ssr`): never rendered on the server, mounted in the browser. Default `true` */
  ssr?: boolean
  /** More attributes: `true` (or `''`) writes the name alone, `false`, `null` and `undefined` nothing */
  attributes?: Record<string, string | number | boolean | null | undefined>
}

/** An attribute name the helper writes as it is */
const NAME = /^[A-Za-z_:][\w:.-]*$/
/** The attributes the helper writes from its own arguments: never twice */
const OWN = new Set(['ssr', 'name', 'props', 'id', 'src', 'loading', 'timeout'])

/** A plain object: an island's props */
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** JSON as the render service writes it: non-ASCII as it is, U+2028 and U+2029 as JSON's escapes */
const json = (value: unknown) =>
  JSON.stringify(value).replace(/[\u2028\u2029]/g, (char) => (char === '\u2028' ? '\\u2028' : '\\u2029'))

/**
 * `<mariner-island ssr name="…" props="…">fallback</mariner-island>`: an island for the middleware to render (`ssr`
 * first, the form the failure path turns into a client-only island), its props JSON in the attribute, HTML-escaped,
 * then `id`, `src`, `loading`, `timeout` and the other attributes. Print it unescaped (`<%- … %>` in EJS)
 */
export const islandTag = (name: string, props?: Record<string, unknown> | null, options: IslandTagOptions = {}) => {
  if (typeof name !== 'string' || name === '') throw new TypeError("[mariner] an island's name: the app's, a string")
  if (props !== undefined && props !== null && !isRecord(props)) {
    throw new TypeError("[mariner] an island's props: names and values (an object)")
  }
  let tag = `<mariner-island${options.ssr === false ? '' : ' ssr'} name="${escapeHtml(name)}"`
  if (props) tag += ` props="${escapeHtml(json(props))}"`
  for (const attribute of ['id', 'src', 'loading', 'timeout'] as const) {
    const value = options[attribute]
    if (value !== undefined && value !== '') tag += ` ${attribute}="${escapeHtml(value)}"`
  }
  for (const [attribute, value] of Object.entries(options.attributes ?? {})) {
    if (!NAME.test(attribute)) throw new TypeError(`[mariner] "${attribute}" is no attribute name`)
    if (OWN.has(attribute.toLowerCase()) || value === null || value === undefined || value === false) continue
    tag += value === true || value === '' ? ` ${attribute}` : ` ${attribute}="${escapeHtml(value)}"`
  }
  return `${tag}>${options.fallback ?? ''}</mariner-island>`
}

/**
 * `<script type="application/json" data-mariner="cargo" data-app="…">…</script>`: an app's cargo for this page view,
 * which its render takes in place of a run (`runtime`, `inline` and `page` cargo) and the browser reads. As the render
 * service writes it: `<` (and U+2028, U+2029) as JSON's escapes, the name and the nonce attribute-escaped
 */
export const cargoScript = (app: string, data: unknown, nonce?: string) => {
  if (typeof app !== 'string' || app === '') throw new TypeError("[mariner] a cargo script's app: its name, a string")
  return embeddedCargo(app, data, nonce)
}
