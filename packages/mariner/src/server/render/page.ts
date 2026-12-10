import {
  CSS_DEV_ATTRIBUTE,
  CSS_LINK_ATTRIBUTE,
  EMBEDDED_CARGO,
  EMBEDDED_PINIA,
  EMBEDDED_STATE,
} from '../../constants/render'
import { escapeHtml } from '../utils/html'
import type { RenderedApp } from './call'
import type { PageState } from './runtimes'

// Server rendering (experimental): what a page view's render gives the page, the same from `sail dev`'s preview
// renderer and the render service: each app's cargo once in the head, its CSS file linked, its Lighthouse state, and
// the renders' failures put in words. No imports of Node (the render service runs in the serve handler, at the edge
// too)

/** The navigator has no `render`: an adapter's browser entry, or a hand-written navigator */
export const NO_RENDER = (app: string) =>
  `${app}'s navigator has no render(): create it with createVueNavigator or createReactNavigator (their server entries render)`

export const RENDER_TIMED_OUT = (ms: number) => `the server render took longer than ${ms} ms`

/**
 * A call's `cargo` for an app whose code cannot read it: its cargo is built into its code (`build`), or it has none
 * (`null`). Its islands fall back (no HTML, their `src` kept): the browser mounts them with the app's own data
 */
export const CARGO_NOT_TAKEN = (app: string, mode: string | null | undefined) =>
  `${app} cannot take the call's cargo: ${mode === 'build' ? 'its cargo is built into its code (cargo mode build)' : 'it has no cargo'}; a call's cargo needs cargo mode page, runtime or inline`

/** A render navigated elsewhere (Helm on the server): the island falls back, the browser renders it */
export const REDIRECTED = (url: string) => `redirected to ${url}: the island renders in the browser`

/**
 * An origin as a renderer takes it (`https://cdn.example.com`: no path, the root base is the build's): its `origin`
 * (`''` for none), or a TypeError naming what is wrong
 */
export const renderOrigin = (origin: string | undefined) => {
  if (origin === undefined) return ''
  let url: URL
  try {
    url = new URL(origin)
  } catch {
    throw new TypeError(`origin: an origin such as https://cdn.example.com, got "${origin}"`)
  }
  if (url.pathname !== '/' || url.search || url.hash) {
    throw new TypeError(`origin: an origin has no path (the root base is the build's), got "${origin}"`)
  }
  return url.origin
}

/** A render's failure in words */
export const describeError = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** The promise, or a rejection once the signal aborts (a render that ignores its signal still ends the wait) */
export const within = <T>(signal: AbortSignal, promise: Promise<T>) =>
  new Promise<T>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason as Error)
    signal.addEventListener('abort', () => reject(signal.reason as Error), { once: true })
    promise.then(resolve, reject)
  })

/** The `nonce` attribute of a tag the page's CSP allows (none without a nonce) */
const nonceAttribute = (nonce = '') => (nonce ? ` nonce="${escapeHtml(nonce)}"` : '')

const TO_ESCAPE_IN_SCRIPT = /[<\u2028\u2029]/
const TO_ESCAPE_IN_SCRIPT_ALL = /[<\u2028\u2029]/g
const ESCAPED_IN_SCRIPT: Record<string, string> = { '<': '\\u003c', '\u2028': '\\u2028', '\u2029': '\\u2029' }

/**
 * A value as the text of a JSON script: JSON that never ends the script (`<` escaped, and U+2028 and U+2029), `null`
 * for what JSON has no text for
 */
const scriptJson = (data: unknown) => {
  let json: string
  try {
    json = JSON.stringify(data ?? null) ?? 'null'
  } catch {
    json = 'null'
  }
  // One test, and one pass only when a character needs it (most cargo has none), not three passes over every value
  return TO_ESCAPE_IN_SCRIPT.test(json)
    ? json.replace(TO_ESCAPE_IN_SCRIPT_ALL, (char) => ESCAPED_IN_SCRIPT[char]!)
    : json
}

/** An app's cargo embedded in the page (what its browser module reads first) */
export const embeddedCargo = (app: string, data: unknown, nonce = '') => {
  const { attribute, value, app: name } = EMBEDDED_CARGO
  return `<script type="application/json" ${attribute}="${value}" ${name}="${escapeHtml(app)}"${nonceAttribute(nonce)}>${scriptJson(data)}</script>`
}

/**
 * One app's Lighthouse state embedded in the page (`<script type="application/json" data-mariner="lighthouse"
 * data-app="{app}">`): `state`, its own beacons its renders wrote, which the page's Lighthouse starts from (every app's
 * script, in document order, a later one's keys winning); `seen`, what its islands read that the page's Lighthouse may
 * hold at another value (`[key]` for `undefined`, `[key, value]`), which the bindings hydrate its islands with
 * (`serverValue`). Empty when it has neither
 */
export const embeddedState = (
  app: string,
  state: Record<string, unknown>,
  seen: readonly unknown[] = [],
  nonce = '',
) => {
  const data: Record<string, unknown> = {}
  if (Object.keys(state).length) data.state = state
  if (seen.length) data.seen = seen
  if (!Object.keys(data).length) return ''
  const { attribute, value, app: name } = EMBEDDED_STATE
  return `<script type="application/json" ${attribute}="${value}" ${name}="${escapeHtml(app)}"${nonceAttribute(nonce)}>${scriptJson(data)}</script>`
}

/**
 * One app's Pinia state embedded in the page (`<script type="application/json" data-mariner="pinia" data-app="{app}">`,
 * store id → state): what its stores held after its islands rendered, which the Vue adapter's `hydrate` gives the app's
 * pinia before it mounts
 */
export const embeddedPinia = (app: string, state: Record<string, unknown>, nonce = '') => {
  const { attribute, value, app: name } = EMBEDDED_PINIA
  return `<script type="application/json" ${attribute}="${value}" ${name}="${escapeHtml(app)}"${nonceAttribute(nonce)}>${scriptJson(state)}</script>`
}

/**
 * A page view's Lighthouse for the page (`pageState`'s): each app's state script (and its Pinia script), in `order`
 * (the call's islands' apps) then the others, and each app's state for the next call's `context` (the apps with one)
 */
export const lighthouseParts = (states: PageState, order: readonly string[], nonce = '') => {
  const apps = [...new Set([...order, ...Object.keys(states)])].filter((app) => Object.hasOwn(states, app))
  return {
    head: apps.flatMap((app) => {
      const { changed, seen, pinia } = states[app]!
      const lighthouse = embeddedState(app, changed, seen, nonce)
      return [...(lighthouse ? [lighthouse] : []), ...(pinia ? [embeddedPinia(app, pinia, nonce)] : [])]
    }),
    state: Object.fromEntries(
      apps.flatMap((app) => (Object.keys(states[app]!.state).length ? [[app, states[app]!.state]] : [])),
    ),
  }
}

/**
 * A stylesheet of an app's (its CSS file, or with `dev` a CSS module on its dev server), marked as the app's; `dev`
 * marks it `sail dev`'s too, so the page removes it once the app mounted
 */
export const cssLink = (app: string, href: string, nonce = '', dev = false) =>
  `<link rel="stylesheet" href="${escapeHtml(href)}" ${CSS_LINK_ATTRIBUTE}="${escapeHtml(app)}"${dev ? ` ${CSS_DEV_ATTRIBUTE}` : ''}${nonceAttribute(nonce)}>`

/**
 * A module the page will import, fetched early: a streamed call's first part (`RenderStreamStart`) gives each island's
 * pinned `src` so, exactly as the island imports it (the module map is keyed by the URL: fetched once)
 */
export const modulePreload = (href: string, nonce = '') =>
  `<link rel="modulepreload" href="${escapeHtml(href)}"${nonceAttribute(nonce)}>`

/** Attributes as a tag takes them: `name` alone for an empty value */
const attributesOf = (attributes: Record<string, string>) =>
  Object.entries(attributes)
    .map(([name, value]) => (value === '' ? ` ${name}` : ` ${name}="${escapeHtml(value)}"`))
    .join('')

/**
 * The marker after a streamed result or an in-order island, with which the island runtime swaps it in or begins it.
 * `hidden`: no box in any layout (a grid or flex container of islands) before the runtime runs or without JavaScript;
 * the runtime removes it once its work is done
 */
export const SWAP_MARKER = '<mariner-swap hidden></mariner-swap>'

/**
 * An app's head part as the island runtime moves it into `document.head`: its template, then the marker (Mariner in
 * front of the page writes it before an app's first island of a part, as `inOrderMarkup` does)
 */
export const headTemplate = (app: string, content: string) =>
  `<template data-mariner-result="${escapeHtml(app)}">${content}</template>${SWAP_MARKER}`

/**
 * One microfrontend's result on a streamed page in any order (experimental), written after the page's islands (their
 * tags with `stream` and their fallback) as its call finishes: `<template data-mariner-result="{app}">` holding its
 * head part and a `<template data-mariner-island="{id}">` per island (the island's attributes; with `html`, its server
 * HTML), then the `<mariner-swap>` marker with which the island runtime swaps it in. The head part carries the page's
 * nonce already; no inline script. An island without an `id` is left out: the page finds a streamed island by its id
 */
export const streamedMarkup = (part: RenderedApp) =>
  headTemplate(
    part.app,
    part.head +
      part.islands
        .map(({ id, attributes, html }) =>
          id === undefined
            ? ''
            : `<template data-mariner-island="${escapeHtml(id)}"${attributesOf(attributes)}>${html ?? ''}</template>`,
        )
        .join(''),
  )

/** An island of an in-order streamed page, as the page writes it (`inOrderMarkup`) */
export type InOrderIsland = {
  /** The island's `id`: its result in the app's part */
  id: string
  /** Its props (the `props` attribute, JSON) */
  props?: Record<string, unknown>
  /** What it holds without server HTML (its render failed or timed out, or the part has no such island): HTML */
  fallback?: string
  /** Other attributes of its tag (`loading`, `class`, …); the result's (`src`, `ssr`) win */
  attributes?: Record<string, string>
  /** The app's head part before it (default): the app's first island on the page. `false` for the others */
  head?: boolean
}

/**
 * One island on a page streamed in order (experimental): the page written top to bottom, each island in its place
 * once its microfrontend's part came. Its app's head part first (`<template data-mariner-result>` with no island in it
 * and a `<mariner-swap>`: the island runtime moves it into `document.head` and hands its Lighthouse state to the page's
 * runtime; nothing when `head` is false or the part has none), then the island's tag with its result (`id`, `name`,
 * `props`, the attributes, `src` and `ssr`, its server HTML; without HTML, the fallback: it mounts), then a bare
 * `<mariner-swap hidden></mariner-swap>`: its children complete, the island begins (hydrates) before the document ends. The
 * HTML is in the page as it arrives: visible without JavaScript. No inline script
 */
export const inOrderMarkup = (part: RenderedApp, island: InOrderIsland) => {
  const rendered = part.islands.find((one) => one.id === island.id)
  const attributes = {
    id: island.id,
    name: part.app,
    ...(island.props !== undefined && { props: JSON.stringify(island.props) }),
    ...island.attributes,
    ...rendered?.attributes,
  }
  const head = island.head !== false && part.head ? headTemplate(part.app, part.head) : ''
  return `${head}<mariner-island${attributesOf(attributes)}>${rendered?.html ?? island.fallback ?? ''}</mariner-island>${SWAP_MARKER}`
}
