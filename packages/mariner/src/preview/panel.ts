// The preview pages' panel. This folder is built into one browser module with no imports
// (`dist/preview/index.mjs`), which `sail dev` and `sail serve --preview` serve at `/{rootBase}/_preview/@panel.js`:
// from outside it, import types only
import type { AnyProps, MarinerPage } from '../navigator/types'
import type { IslandErrorDetail, MarinerIslandElement } from '../island/element'
import { HELM_GLOBAL, HELM_PROTOCOL } from '../helm/exports'
import type { HelmRuntime } from '../helm/types'
import {
  CSS_DEV_LINK,
  CSS_LINK,
  PANEL_TAG,
  PREVIEW_ATTRIBUTE,
  SSR_PARAM,
  type PanelCargo,
  type PanelConfig,
  type PanelRender,
} from './shared'
import { cargoData, cargoText, describeError as describe, element, MEASURED_PHASES, pageNonce, roundMs } from './ui'

export { PANEL_TAG, PREVIEW_ATTRIBUTE, type PanelCargo, type PanelConfig } from './shared'

export type PanelError = { source: string; message: string }

const errors: PanelError[] = []
const errorListeners = new Set<() => void>()

const record = (entry: PanelError) => {
  errors.push(entry)
  for (const listener of errorListeners) listener()
}

let recording = false

/**
 * Starts recording what fails on the page: islands' `mariner-island:error`, uncaught errors and rejections.
 * The panel module runs before the island runtime (it comes first in `<head>`), so an island that fails as
 * it upgrades (props that are not JSON) is recorded too
 */
export const recordErrors = (target: Window = window) => {
  if (recording) return
  recording = true
  target.document.addEventListener('mariner-island:error', (event) => {
    const { name, src, phase, error, info } = (event as CustomEvent<IslandErrorDetail>).detail
    // A mismatch: the framework fixed the server's HTML, the app runs on
    const what = info === 'mismatch' ? 'hydration mismatch' : phase
    record({ source: `${name || src || 'island'} · ${what}`, message: describe(error) })
  })
  target.addEventListener('error', (event) => {
    record({ source: 'window', message: event.message || describe(event.error) })
  })
  target.addEventListener('unhandledrejection', (event) => {
    record({ source: 'unhandled rejection', message: describe(event.reason) })
  })
}

/**
 * Puts the page's routes under the page's own path (`config.helmBase`: `/_preview/app1`, `/_preview/app1,app3`,
 * `/_preview/@all`), before any app loads: `window.__MARINER__.helm.base`, and a Helm already on the page (a
 * host template's script) follows at once. A path below it is a route of the apps, so a reload keeps it. The old
 * forms (`/_preview`, `?apps=`) are outside it: the URL moves to the base (other query parameters and the hash kept)
 */
export const previewHelmBase = (config: PanelConfig, view: Window = window) => {
  const base = config.helmBase
  if (!base) return
  const { pathname, search, hash } = view.location
  if (pathname !== base && !pathname.startsWith(`${base}/`)) {
    const query = new URLSearchParams(search)
    query.delete('apps')
    const rest = query.toString()
    view.history.replaceState(view.history.state, '', `${base}${rest ? `?${rest}` : ''}${hash}`)
  }
  // The object importmap.js made (it keeps it): changed, never replaced
  const page = ((view as Window & { __MARINER__?: MarinerPage }).__MARINER__ ??= {})
  page.helm = { ...page.helm, base }
  const runtime = (view as unknown as Record<symbol, Partial<HelmRuntime> | undefined>)[Symbol.for(HELM_GLOBAL)]
  if (runtime?.protocol === HELM_PROTOCOL) runtime.forApp?.(null).setBase(base)
}

/** Stops the panel started last: its listeners and its event stream */
let stopPanel: (() => void) | null = null

/** Stops the panel and forgets the errors recorded (tests) */
export const resetPanel = () => {
  stopPanel?.()
  stopPanel = null
  errors.length = 0
  errorListeners.clear()
}

const STYLES = `
:host { all: initial; display: block; position: fixed; right: 12px; bottom: 12px; z-index: 2147483647;
  font: 12px/1.45 system-ui, -apple-system, 'Segoe UI', sans-serif; color: #111827; }
* { box-sizing: border-box; }
.panel { width: 360px; max-height: 70vh; overflow: auto; background: #fff; border: 1px solid #d1d5db;
  border-radius: 8px; box-shadow: 0 8px 24px rgba(0, 0, 0, .18); }
header { position: sticky; top: 0; display: flex; align-items: center; gap: 6px; padding: 6px 8px;
  background: #111827; color: #f9fafb; border-radius: 7px 7px 0 0; }
header strong { flex: 1; font-weight: 600; }
.badge { padding: 0 6px; border-radius: 9px; background: #dc2626; color: #fff; }
.mode { color: #9ca3af; }
.body { padding: 8px; display: grid; gap: 10px; }
.panel.collapsed .body { display: none; }
.app { border: 1px solid #e5e7eb; border-radius: 6px; padding: 6px; display: grid; gap: 6px; }
.row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.name { font-weight: 600; flex: 1; }
.instance { border-top: 1px dashed #e5e7eb; padding-top: 6px; display: grid; gap: 4px; }
code, textarea, pre { font: 11px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; }
code { flex: 1; color: #4b5563; }
.state { color: #6b7280; }
.state.failed { color: #dc2626; }
textarea { width: 100%; min-height: 48px; resize: vertical; padding: 4px; border: 1px solid #d1d5db; border-radius: 4px; }
pre { margin: 0; max-height: 160px; overflow: auto; background: #f9fafb; padding: 4px; border-radius: 4px; white-space: pre-wrap; }
.error { color: #dc2626; }
.timings { display: flex; gap: 8px; flex-wrap: wrap; color: #4b5563; }
.timings:empty::before { content: 'No measures yet'; color: #9ca3af; }
button { font: inherit; padding: 1px 8px; border: 1px solid #d1d5db; border-radius: 4px; background: #f9fafb; color: #111827; cursor: pointer; }
header button { background: transparent; color: inherit; border-color: #4b5563; }
ol { margin: 0; padding-left: 18px; display: grid; gap: 2px; }
summary { cursor: pointer; }
nav a { color: #2563eb; margin-right: 8px; }
`

/** The props an editor holds: a JSON object, else why not */
export const parsePropsInput = (text: string): { props: AnyProps } | { error: string } => {
  let value: unknown
  try {
    value = JSON.parse(text.trim() === '' ? '{}' : text)
  } catch (error) {
    return { error: `Not JSON: ${describe(error)}` }
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return { error: 'Props are a JSON object' }
  return { props: value as AnyProps }
}

const islandsOf = (doc: Document, app?: string) =>
  [...doc.querySelectorAll<MarinerIslandElement>(`mariner-island[${PREVIEW_ATTRIBUTE}]`)].filter(
    (island) => app === undefined || island.getAttribute(PREVIEW_ATTRIBUTE) === app,
  )

const propsText = (props: unknown) => JSON.stringify(props ?? {}, null, 2)

/**
 * The last measure of each phase per island, by its id: what the adapters and the island runtime measured
 * (`mariner:{app}:{phase}`, the detail naming the island's `id`)
 */
export type IslandTimings = Map<string, Map<string, number>>

/** Adds `mariner:*` measures to the timings; returns the ids of the islands whose timings changed */
export const takeMeasures = (timings: IslandTimings, entries: PerformanceEntryList) => {
  const changed = new Set<string>()
  for (const entry of entries) {
    const phase = /^mariner:.+:([^:]+)$/.exec(entry.name)?.[1]
    const id = ((entry as PerformanceMeasure).detail as { id?: unknown } | null)?.id
    if (!phase || typeof id !== 'string' || !(MEASURED_PHASES as readonly string[]).includes(phase)) continue
    const phases = timings.get(id) ?? new Map<string, number>()
    phases.set(phase, roundMs(entry.duration))
    timings.set(id, phases)
    changed.add(id)
  }
  return changed
}

/** One island's last measures, next to its props: `import 12.3 ms`, `mount 4.1 ms`, … (the phases measured) */
const timingsOf = (doc: Document, phases: Map<string, number> | undefined) =>
  MEASURED_PHASES.filter((phase) => phases?.has(phase)).map((phase) =>
    element(doc, 'span', { 'data-phase': phase }, `${phase} ${phases!.get(phase)} ms`),
  )

/** An island's state before it mounts: its server render's, else loading */
export const renderedState = (render: PanelRender | undefined) =>
  !render
    ? 'loading'
    : render.error === undefined
      ? `server-rendered in ${render.ms} ms${kept(render)}`
      : 'server render failed'

/** ` (kept)` for a kept render the render service replayed */
const kept = (render: PanelRender | undefined) => (render?.cached ? ' (kept)' : '')

/** An island's state once it mounted: hydrated (its server HTML) or mounted, and its server render */
export const mountedState = (hydrated: boolean, render: PanelRender | undefined, mismatch: boolean) =>
  hydrated
    ? `hydrated${mismatch ? ' with a mismatch' : ''}${render ? ` · server ${render.ms} ms${kept(render)}` : ''}`
    : `mounted${render?.error !== undefined ? ' in the browser (server render failed)' : ''}`

/** The panel's controls of one island: its props, its last measures, unmount and remount */
const instanceControls = (
  doc: Document,
  island: MarinerIslandElement,
  signal: AbortSignal,
  render: PanelRender | undefined,
) => {
  const state = element(doc, 'span', { class: 'state' }, renderedState(render))
  let mismatch = false
  const toggle = element(doc, 'button', { type: 'button', 'data-action': 'unmount' }, 'Unmount')
  const editor = element(doc, 'textarea', { spellcheck: 'false', 'aria-label': `Props of ${island.id}` })
  editor.value = propsText(island.props)
  const apply = element(doc, 'button', { type: 'button', 'data-action': 'apply' }, 'Apply props')
  const problem = element(doc, 'span', { class: 'error', role: 'alert' })
  const timings = element(doc, 'div', { class: 'timings', 'aria-label': `Measures of ${island.id}` })
  const block = element(
    doc,
    'div',
    { class: 'instance', 'data-island': island.id },
    element(doc, 'div', { class: 'row' }, element(doc, 'code', {}, `#${island.id}`), state, toggle),
    editor,
    element(doc, 'div', { class: 'row' }, apply, problem),
    timings,
  )

  // Unmounted: the island is out of the page, a marker holds its place
  let marker: Comment | null = null
  apply.addEventListener('click', () => {
    const parsed = parsePropsInput(editor.value)
    if ('error' in parsed) {
      problem.textContent = parsed.error
      return
    }
    problem.textContent = ''
    // The property: the island calls the app's update(props), which keeps its state
    island.props = parsed.props
  })
  toggle.addEventListener('click', () => {
    if (marker) {
      marker.replaceWith(island)
      marker = null
      toggle.textContent = 'Unmount'
      toggle.dataset.action = 'unmount'
      state.textContent = 'loading'
      return
    }
    marker = doc.createComment(` ${island.id} (unmounted by the preview panel) `)
    island.replaceWith(marker)
    toggle.textContent = 'Remount'
    toggle.dataset.action = 'remount'
    state.textContent = 'unmounted'
  })
  island.addEventListener(
    'mariner-island:mount',
    (event) => {
      state.textContent = mountedState(!!event.detail?.hydrated, render, mismatch)
      state.classList.toggle('failed', mismatch)
    },
    { signal },
  )
  island.addEventListener(
    'mariner-island:error',
    (event) => {
      mismatch = event.detail.info === 'mismatch'
      state.textContent = mismatch ? 'hydrated with a mismatch' : `${event.detail.phase} failed`
      state.classList.add('failed')
    },
    { signal },
  )
  return { block, timings, place: () => marker ?? island }
}

/**
 * Renders the panel into `<mariner-preview-panel>` (a shadow root: the page's CSS and the panel's never
 * meet): per app its islands (props editor, the last `import`, `mount`, `update` and `unmount` measures,
 * unmount/remount), another instance, its cargo, and every error recorded. Reloads the page when the server
 * says so (the host template changed). Started again, it replaces the panel it started before
 */
export const startPreviewPanel = (doc: Document = document) => {
  stopPanel?.()
  const controller = new AbortController()
  const { signal } = controller
  const view = doc.defaultView ?? window
  const host =
    doc.querySelector(PANEL_TAG) ??
    (() => {
      const created = doc.createElement(PANEL_TAG)
      doc.body.append(created)
      return created
    })()
  const config = JSON.parse(host.getAttribute('config') ?? '{}') as PanelConfig
  previewHelmBase(config, view)
  const root = host.shadowRoot ?? host.attachShadow({ mode: 'open' })
  root.replaceChildren()

  const badge = element(doc, 'span', { class: 'badge', hidden: '' })
  const collapse = element(doc, 'button', { type: 'button', 'aria-label': 'Collapse the panel' }, '–')
  const panel = element(
    doc,
    'section',
    { class: 'panel', part: 'panel' },
    element(
      doc,
      'header',
      {},
      element(doc, 'strong', {}, 'Mariner preview'),
      element(doc, 'span', { class: 'mode' }, config.mode ?? ''),
      badge,
      collapse,
    ),
  )
  const body = element(doc, 'div', { class: 'body' })
  panel.append(body)
  // With the page's CSP nonce: a strict `style-src` applies it then
  const nonce = pageNonce(doc, import.meta.url)
  const styles = element(doc, 'style', {}, STYLES)
  if (nonce) styles.setAttribute('nonce', nonce)
  root.append(styles, panel)

  // Each island's last measures, shown in its instance's controls (the islands the panel adds too)
  const timings: IslandTimings = new Map()
  const timingViews = new Map<string, HTMLElement>()
  const showTimings = (ids: Iterable<string>) => {
    for (const id of ids) timingViews.get(id)?.replaceChildren(...timingsOf(doc, timings.get(id)))
  }
  takeMeasures(timings, view.performance?.getEntriesByType?.('measure') ?? [])
  let measures: PerformanceObserver | null = null
  try {
    measures = new view.PerformanceObserver((list) => showTimings(takeMeasures(timings, list.getEntries())))
    measures.observe({ type: 'measure' })
  } catch {
    // No measure entries in this browser: the panel shows the ones there were when it started
  }

  const collapsedKey = 'mariner-preview-collapsed'
  const setCollapsed = (collapsed: boolean) => {
    panel.classList.toggle('collapsed', collapsed)
    collapse.textContent = collapsed ? '+' : '–'
    collapse.setAttribute('aria-label', collapsed ? 'Expand the panel' : 'Collapse the panel')
    try {
      view.sessionStorage.setItem(collapsedKey, collapsed ? '1' : '')
    } catch {
      // No storage (a sandboxed page): the panel opens expanded next time
    }
  }
  collapse.addEventListener('click', () => setCollapsed(!panel.classList.contains('collapsed')))
  try {
    if (view.sessionStorage.getItem(collapsedKey) === '1') setCollapsed(true)
  } catch {
    // As above
  }

  const counters = new Map<string, number>()
  const nextId = (app: string) => {
    let n = counters.get(app) ?? islandsOf(doc, app).length
    let id: string
    do id = `mariner-preview-${app}-${++n}`
    while (doc.getElementById(id))
    counters.set(app, n)
    return id
  }

  // Server rendering (sail dev): on or off for the page, a toggle reloading it the other way
  const ssr = config.ssr
  if (ssr) {
    const toggle = element(doc, 'button', { type: 'button', 'data-action': 'ssr' }, ssr.on ? 'Turn off' : 'Turn on')
    toggle.addEventListener('click', () => {
      const url = new URL(view.location.href)
      url.searchParams.set(SSR_PARAM, ssr.on ? '0' : '1')
      view.location.assign(url.href)
    })
    const state = `Server rendering ${ssr.on ? 'on' : 'off'} (${ssr.apps.join(', ')})`
    body.append(element(doc, 'div', { class: 'row ssr' }, element(doc, 'span', { class: 'name' }, state), toggle))
  }

  for (const app of config.apps ?? []) {
    const instances = element(doc, 'div', { class: 'instances' })
    // Each instance's island, and what holds its place in the page (itself, or its marker while unmounted)
    const placed: { island: MarinerIslandElement; place: () => Node }[] = []
    // The server render's failures, each once for the app's islands
    const failures = new Set<string>()
    const add = (island: MarinerIslandElement) => {
      const render = ssr?.renders[island.id]
      if (render?.error !== undefined && !failures.has(render.error)) {
        failures.add(render.error)
        record({ source: `${app} · server render`, message: render.error })
      }
      // Not one kept render's worth: its renders differ for the same inputs
      if (render?.varies !== undefined && !failures.has(render.varies)) {
        failures.add(render.varies)
        record({ source: `${app} · server cache`, message: render.varies })
      }
      const controls = instanceControls(doc, island, signal, render)
      placed.push({ island, place: controls.place })
      instances.append(controls.block)
      timingViews.set(island.id, controls.timings)
      showTimings([island.id])
    }
    for (const island of islandsOf(doc, app)) add(island)

    // Another instance, with the props of the last one, after it
    const addButton = element(doc, 'button', { type: 'button', 'data-action': 'add' }, 'Add instance')
    addButton.addEventListener('click', () => {
      const previous = placed.at(-1)
      const island = doc.createElement('mariner-island') as MarinerIslandElement
      island.id = nextId(app)
      island.setAttribute('name', app)
      island.setAttribute(PREVIEW_ATTRIBUTE, app)
      island.props = { ...(previous?.island.props ?? {}) }
      island.append(element(doc, 'p', {}, `Loading ${app}…`))
      add(island)
      const place = previous?.place()
      if (place?.parentNode) place.parentNode.insertBefore(island, place.nextSibling)
      else if (host.parentNode) host.before(island)
      else doc.body.append(island)
    })

    const cargo = element(doc, 'pre', { class: 'cargo' }, '…')
    const cargoState = element(doc, 'span', { class: 'state' })
    const showCargo = async () => {
      try {
        const response = await view.fetch(`${config.base}/@cargo/${encodeURIComponent(app)}`, { cache: 'no-store' })
        const answer = (await response.json()) as PanelCargo
        cargoState.textContent = cargoText(answer)
        cargo.textContent = cargoData(answer)
        cargo.hidden = cargo.textContent === ''
      } catch (error) {
        cargoState.textContent = `Could not read it: ${describe(error)}`
      }
    }
    const refresh = element(doc, 'button', { type: 'button', 'data-action': 'cargo' }, 'Refresh')
    refresh.addEventListener('click', () => void showCargo())
    // Read once an instance mounted: by then the page load ran the cargo (dev runs it per page load)
    let cargoRead = false
    doc.addEventListener(
      'mariner-island:mount',
      (event) => {
        if (cargoRead || (event.target as Element).getAttribute(PREVIEW_ATTRIBUTE) !== app) return
        cargoRead = true
        void showCargo()
        // `sail dev`'s CSS links: the app's own styles are on the page now (Vite's, which CSS HMR updates). A build's
        // CSS file stays: the app's code left its styles to it
        for (const link of doc.querySelectorAll(`link[${CSS_LINK}=${JSON.stringify(app)}][${CSS_DEV_LINK}]`)) {
          link.remove()
        }
      },
      { signal },
    )

    body.append(
      element(
        doc,
        'div',
        { class: 'app', 'data-app': app },
        element(doc, 'div', { class: 'row' }, element(doc, 'span', { class: 'name' }, app), addButton),
        instances,
        element(
          doc,
          'details',
          { class: 'cargo-details' },
          element(doc, 'summary', {}, 'Cargo'),
          element(doc, 'div', { class: 'row' }, cargoState, refresh),
          cargo,
        ),
      ),
    )
  }

  const list = element(doc, 'ol', { class: 'errors' })
  const clear = element(doc, 'button', { type: 'button', 'data-action': 'clear' }, 'Clear')
  const errorsBlock = element(
    doc,
    'div',
    { class: 'errors-block' },
    element(doc, 'div', { class: 'row' }, element(doc, 'span', { class: 'name' }, 'Errors'), clear),
    list,
  )
  const showErrors = () => {
    list.replaceChildren(
      ...errors.map((entry) =>
        element(doc, 'li', { class: 'error' }, element(doc, 'strong', {}, entry.source), ` ${entry.message}`),
      ),
    )
    badge.textContent = `${errors.length} ${errors.length === 1 ? 'error' : 'errors'}`
    badge.hidden = errors.length === 0
    errorsBlock.hidden = errors.length === 0
  }
  clear.addEventListener('click', () => {
    errors.length = 0
    showErrors()
  })
  errorListeners.add(showErrors)
  showErrors()
  body.append(errorsBlock)

  const links = (config.available ?? []).map((app) =>
    element(doc, 'a', { href: `${config.base}/${encodeURIComponent(app)}` }, app),
  )
  body.append(element(doc, 'nav', {}, 'Preview: ', element(doc, 'a', { href: config.base }, 'all'), ...links))

  // The host template (or an asset of it) changed: the server sends `reload`
  let events: EventSource | null = null
  if (typeof view.EventSource === 'function') {
    const version = config.template === undefined ? '' : `?v=${encodeURIComponent(config.template)}`
    events = new view.EventSource(`${config.base}/@events${version}`)
    events.addEventListener('message', (event) => {
      if (event.data === 'reload') view.location.reload()
    })
  }
  stopPanel = () => {
    controller.abort()
    errorListeners.delete(showErrors)
    events?.close()
    measures?.disconnect()
  }
  return root
}
