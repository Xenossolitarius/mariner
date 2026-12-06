// The dev overlay. This folder is built into one browser module with no imports (`dist/overlay/index.mjs`),
// which `sail dev` serves at `/{rootBase}/mariner-overlay.js` and its `importmap.js` loads the first time the
// overlay opens: from outside it, import types only. It shows what `importmap.js` recorded since the page
// started (`window.__MARINER__.dev`), the islands on the page and the `mariner:*` performance measures
import type { MarinerPage } from '../navigator/types'
import { type DevOverlayPage, OVERLAY_TAG, type PanelCargo } from '../preview/shared'
import { cargoData, cargoText, describeError, element } from '../preview/ui'

export { OVERLAY_TAG } from '../preview/shared'

type PageGlobal = { __MARINER__?: MarinerPage & { dev?: DevOverlayPage } }

/** One `mariner:{app}:{phase}` measure, as the overlay lists it */
export type OverlayMeasure = { app: string; phase: string; ms: number; at: number; instance?: number; release?: string }

/** The page's `mariner:*` measures (the adapters', the island runtime's), oldest first */
export const marinerMeasures = (timeline: Pick<Performance, 'getEntriesByType'> = performance): OverlayMeasure[] =>
  timeline.getEntriesByType('measure').flatMap((entry) => {
    const match = /^mariner:(.+):([^:]+)$/.exec(entry.name)
    if (!match) return []
    const detail = ((entry as PerformanceMeasure).detail ?? {}) as { instance?: unknown; release?: unknown }
    return [
      {
        app: match[1],
        phase: match[2],
        ms: Math.round(entry.duration * 10) / 10,
        at: Math.round(entry.startTime),
        ...(typeof detail.instance === 'number' ? { instance: detail.instance } : {}),
        ...(typeof detail.release === 'string' ? { release: detail.release } : {}),
      },
    ]
  })

/** The instances of an app mounted now: each one measured mounting and not unmounting since */
export const mountedInstances = (measures: OverlayMeasure[], app: string) => {
  const mounted = new Set<number>()
  for (const measure of measures) {
    if (measure.app !== app || measure.instance === undefined) continue
    if (measure.phase === 'mount') mounted.add(measure.instance)
    if (measure.phase === 'unmount') mounted.delete(measure.instance)
  }
  return mounted.size
}

/** An island's app: its `name`, else the app of its `src` (`…/app1/navigator.js`) */
const islandApp = (island: Element, apps: string[]) =>
  island.getAttribute('name') ??
  apps.find((app) => (island.getAttribute('src') ?? '').includes(`/${encodeURIComponent(app)}/navigator.js`)) ??
  island.getAttribute('src') ??
  ''

const time = (at: number) => new Date(at).toLocaleTimeString()

const STYLES = `
:host { all: initial; display: block; position: fixed; left: 12px; bottom: 12px; z-index: 2147483647;
  font: 12px/1.45 system-ui, -apple-system, 'Segoe UI', sans-serif; color: #111827; }
:host([hidden]) { display: none; }
* { box-sizing: border-box; }
.overlay { width: 380px; max-height: 70vh; overflow: auto; background: #fff; border: 1px solid #d1d5db;
  border-radius: 8px; box-shadow: 0 8px 24px rgba(0, 0, 0, .18); }
header { position: sticky; top: 0; display: flex; align-items: center; gap: 6px; padding: 6px 8px;
  background: #0f4c81; color: #f9fafb; border-radius: 7px 7px 0 0; }
header strong { flex: 1; font-weight: 600; }
.badge { padding: 0 6px; border-radius: 9px; background: #dc2626; color: #fff; }
.hint { color: #bfdbfe; }
.body { padding: 8px; display: grid; gap: 10px; }
.app { border: 1px solid #e5e7eb; border-radius: 6px; padding: 6px; display: grid; gap: 4px; }
.row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.name { font-weight: 600; flex: 1; }
.muted, .state { color: #6b7280; }
.state.failed, .error { color: #dc2626; }
code, pre { font: 11px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; }
pre { margin: 0; max-height: 160px; overflow: auto; background: #f9fafb; padding: 4px; border-radius: 4px; white-space: pre-wrap; }
ul, ol { margin: 0; padding-left: 18px; display: grid; gap: 2px; }
button { font: inherit; padding: 1px 8px; border: 1px solid #d1d5db; border-radius: 4px; background: #f9fafb; color: #111827; cursor: pointer; }
header button { background: transparent; color: inherit; border-color: #93c5fd; }
summary { cursor: pointer; }
`

/**
 * Renders the overlay into `<mariner-dev-overlay>` (a shadow root, its `<style>` with the page's CSP nonce)
 * at the end of the page, hidden until `importmap.js` shows it: the navigators the page loaded (version,
 * release), their islands and mounted instances, their cargo, the errors recorded and the `mariner:*`
 * measures. It updates as they change. Without `window.__MARINER__.dev` (no dev `importmap.js`) it does nothing
 */
export const startOverlay = (doc: Document = document) => {
  const view = (doc.defaultView ?? window) as Window & PageGlobal
  const dev = view.__MARINER__?.dev
  if (!dev) return null

  doc.querySelector(OVERLAY_TAG)?.remove()
  const host = doc.createElement(OVERLAY_TAG)
  host.hidden = true
  const root = host.attachShadow({ mode: 'open' })
  const styles = element(doc, 'style', {}, STYLES)
  if (dev.nonce) styles.setAttribute('nonce', dev.nonce)
  const badge = element(doc, 'span', { class: 'badge', hidden: '' })
  const close = element(
    doc,
    'button',
    { type: 'button', 'aria-label': 'Close the overlay', 'data-action': 'close' },
    '×',
  )
  const body = element(doc, 'div', { class: 'body' })
  root.append(
    styles,
    element(
      doc,
      'section',
      { class: 'overlay', part: 'overlay', role: 'dialog', 'aria-label': 'Mariner dev overlay' },
      element(
        doc,
        'header',
        {},
        element(doc, 'strong', {}, 'Mariner dev'),
        badge,
        element(doc, 'span', { class: 'hint' }, 'Alt+Shift+M'),
        close,
      ),
      body,
    ),
  )
  ;(doc.body ?? doc.documentElement).append(host)
  close.addEventListener('click', () => (dev.show ? dev.show(false) : render(false)))

  // What a re-render keeps: the open <details>, each app's cargo as last read
  const opened = new Set<string>()
  const cargo = new Map<string, PanelCargo | { failed: string }>()
  const details = (key: string, summary: string, ...children: (Node | string)[]) => {
    const block = element(doc, 'details', { 'data-key': key }, element(doc, 'summary', {}, summary), ...children)
    block.open = opened.has(key)
    block.addEventListener('toggle', () => {
      if (block.open) opened.add(key)
      else opened.delete(key)
      if (block.open && key.startsWith('cargo:') && !cargo.has(key.slice(6))) void readCargo(key.slice(6))
    })
    return block
  }

  const readCargo = async (app: string) => {
    try {
      const response = await view.fetch(`${dev.dir}${dev.preview}/@cargo/${encodeURIComponent(app)}`, {
        cache: 'no-store',
      })
      cargo.set(app, (await response.json()) as PanelCargo)
    } catch (error) {
      cargo.set(app, { failed: describeError(error) })
    }
    update()
  }

  const appBlock = (app: string, measures: OverlayMeasure[], islands: Element[]) => {
    const own = measures.filter((measure) => measure.app === app)
    const release = view.__MARINER__?.releases?.[app] ?? own.findLast((measure) => measure.release)?.release
    const mounted = mountedInstances(measures, app)
    const last = own.findLast((measure) => measure.phase !== 'import') ?? own.at(-1)
    const loadedAt = dev.loaded[app]
    const read = cargo.get(app)
    const cargoState = !read
      ? 'Open to read it'
      : 'failed' in read
        ? `Could not read it: ${read.failed}`
        : cargoText(read)
    const refresh = element(doc, 'button', { type: 'button', 'data-action': 'cargo' }, 'Refresh')
    refresh.addEventListener('click', () => void readCargo(app))
    return element(
      doc,
      'div',
      { class: 'app', 'data-app': app },
      element(
        doc,
        'div',
        { class: 'row' },
        element(doc, 'span', { class: 'name' }, app),
        ...(dev.versions[app] ? [element(doc, 'span', { class: 'muted', 'data-version': '' }, dev.versions[app])] : []),
        ...(release ? [element(doc, 'span', { 'data-release': '' }, `release ${release}`)] : []),
      ),
      element(
        doc,
        'div',
        { class: 'muted' },
        [
          loadedAt === undefined ? '' : `navigator.js at ${loadedAt} ms`,
          `${mounted} ${mounted === 1 ? 'instance' : 'instances'} mounted`,
          last ? `last ${last.phase} ${last.ms} ms` : '',
        ]
          .filter(Boolean)
          .join(' · '),
      ),
      ...(islands.length > 0
        ? [
            element(
              doc,
              'ul',
              { class: 'islands' },
              ...islands.map((island) => {
                const state = dev.islands.get(island) ?? 'loading'
                return element(
                  doc,
                  'li',
                  { 'data-island': island.id },
                  element(doc, 'code', {}, island.id ? `#${island.id}` : '<mariner-island>'),
                  ' ',
                  element(doc, 'span', { class: state.endsWith('failed') ? 'state failed' : 'state' }, state),
                )
              }),
            ),
          ]
        : []),
      details(
        `cargo:${app}`,
        'Cargo',
        element(doc, 'div', { class: 'row' }, element(doc, 'span', { class: 'state' }, cargoState), refresh),
        ...(read && !('failed' in read) && cargoData(read) ? [element(doc, 'pre', {}, cargoData(read))] : []),
      ),
    )
  }

  const update = () => {
    if (host.hidden) return
    const measures = marinerMeasures(view.performance)
    const islands = [...doc.querySelectorAll('mariner-island')]
    const known = [...dev.apps]
    for (const app of [...measures.map((measure) => measure.app), ...islands.map((i) => islandApp(i, dev.apps))]) {
      if (app && !known.includes(app)) known.push(app)
    }
    const onPage = known.filter(
      (app) =>
        app in dev.loaded ||
        measures.some((measure) => measure.app === app) ||
        islands.some((island) => islandApp(island, dev.apps) === app),
    )
    const elsewhere = dev.apps.filter((app) => !onPage.includes(app))

    const errors = dev.errors
    badge.textContent = `${errors.length} ${errors.length === 1 ? 'error' : 'errors'}`
    badge.hidden = errors.length === 0
    const clear = element(doc, 'button', { type: 'button', 'data-action': 'clear' }, 'Clear')
    clear.addEventListener('click', () => {
      errors.length = 0
      update()
    })

    body.replaceChildren(
      ...(onPage.length === 0 ? [element(doc, 'p', { class: 'muted' }, 'No navigator on this page yet')] : []),
      ...onPage.map((app) =>
        appBlock(
          app,
          measures,
          islands.filter((island) => islandApp(island, dev.apps) === app),
        ),
      ),
      ...(elsewhere.length > 0
        ? [
            element(
              doc,
              'p',
              { class: 'muted', 'data-elsewhere': '' },
              `Running, not on this page: ${elsewhere.join(', ')}`,
            ),
          ]
        : []),
      ...(errors.length > 0
        ? [
            element(
              doc,
              'div',
              { class: 'errors-block' },
              element(doc, 'div', { class: 'row' }, element(doc, 'span', { class: 'name' }, 'Errors'), clear),
              element(
                doc,
                'ol',
                { class: 'errors' },
                ...errors
                  .slice()
                  .reverse()
                  .map((entry) =>
                    element(
                      doc,
                      'li',
                      { class: 'error' },
                      element(doc, 'strong', {}, `${entry.app || 'page'} · ${entry.phase}`),
                      ` ${entry.message}`,
                      element(
                        doc,
                        'span',
                        { class: 'muted' },
                        ` ${time(entry.at)}${entry.release ? ` · release ${entry.release}` : ''}`,
                      ),
                    ),
                  ),
              ),
            ),
          ]
        : []),
      details(
        'measures',
        `Measures (${measures.length})`,
        element(
          doc,
          'ol',
          { class: 'measures' },
          ...measures
            .slice(-30)
            .reverse()
            .map((measure) =>
              element(
                doc,
                'li',
                {},
                element(doc, 'code', {}, `mariner:${measure.app}:${measure.phase}`),
                ` ${measure.ms} ms`,
                element(
                  doc,
                  'span',
                  { class: 'muted' },
                  `${measure.instance === undefined ? '' : ` #${measure.instance}`}${measure.release ? ` · ${measure.release}` : ''}`,
                ),
              ),
            ),
        ),
      ),
    )
  }

  // Many changes at once (a page mounting its islands) are one render
  let scheduled = false
  const schedule = () => {
    if (scheduled || host.hidden) return
    scheduled = true
    view.setTimeout(() => {
      scheduled = false
      update()
    }, 50)
  }
  dev.notify = schedule
  if (typeof PerformanceObserver === 'function') {
    try {
      new PerformanceObserver(schedule).observe({ type: 'measure' })
    } catch {
      // No measure entries in this browser: the overlay shows them as it renders
    }
  }

  const render = (open: boolean) => {
    host.hidden = !open
    update()
  }
  dev.render = render
  render(!!dev.open)
  return { host, root, render, update }
}
