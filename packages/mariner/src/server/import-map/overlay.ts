import { FILES } from '../../constants'
import { OVERLAY_RELEASES, type OverlayReleases } from '../../preview/shared'
import type { CanaryConfig } from '../releases/types'

// The dev overlay's part of an `importmap.js`: `sail dev`'s always, a build's with `sail build --overlay`. No
// runtime imports of Node: the serve handler (which runs outside Node too) writes the build's per request

/** Opens and closes the dev overlay (`event.code`: the key's place, whatever the layout or Alt makes it type) */
export const OVERLAY_SHORTCUT = { altKey: true, shiftKey: true, code: 'KeyM', label: 'Alt+Shift+M' }

/** The URL parameter that opens the overlay as the page loads (`?mariner-overlay`; `=0` closes it) */
export const OVERLAY_PARAM = 'mariner-overlay'

/**
 * The line a build's import map script carries when it has the overlay (`sail build --overlay`): `sail link`,
 * `sail map`, `sail rollback`, `sail promote`, `sail link --prune` and `sail serve` keep what the map had
 */
export const OVERLAY_MARKER = '// mariner-overlay: on'

/** The import map script has the overlay: one of its first lines is {@link OVERLAY_MARKER} */
export const hasOverlay = (source: string) => source.split('\n', 5).some((line) => line.trim() === OVERLAY_MARKER)

/** What the overlay of `sail dev` shows besides what the page records: each app's version, and its cargo */
export type DevOverlayOptions = {
  mode: 'dev'
  /** Each app's package.json version */
  versions: Record<string, string>
  /** The preview pages' base, relative to the script's directory (`_preview`): the cargo is read there */
  preview: string
}

/** What the overlay of a build shows besides what the page records: each app's releases, in place of the cargo */
export type BuildOverlayOptions = { mode: 'build'; history: Record<string, OverlayReleases> }

export type OverlayOptions = DevOverlayOptions | BuildOverlayOptions

/** One app's release history as the dir knows it, as the overlay of a build lists it */
export type AppHistory = {
  live: string | null
  canary: CanaryConfig | null
  /** Its releases, any order: each one's id and build time */
  releases: { id: string; at: string }[]
}

/** The overlay's `history`: per app the live release, a canary and the newest releases (at most 10) */
export const overlayHistory = (apps: Map<string, AppHistory>): Record<string, OverlayReleases> =>
  Object.fromEntries(
    [...apps].map(([app, { live, canary, releases }]) => [
      app,
      {
        live,
        canary: canary ? { release: canary.release, share: canary.share } : null,
        recent: [...releases]
          .sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id))
          .slice(0, OVERLAY_RELEASES)
          .map(({ id, at }) => ({ id, at })),
      },
    ]),
  )

/**
 * The overlay's part of an import map script (ES5, inside its function, after the map went in: `dir` (the
 * dir's URL, ending in `/`), `imports` and `nonce` are there). It runs before any app, so it records what the
 * overlay shows from the start, in `window.__MARINER__.dev` (`DevOverlayPage`): each `mariner:error` and
 * `mariner-island:error` (once per error: an island reports the error its app reported), the last 50; each
 * island's state; when the page loaded each app's `navigator.js` (a resource timing observer). The overlay's
 * module (`{dir}mariner-overlay.js`) loads with `import()` (no script element: nothing for a Trusted Types
 * policy, the nonce comes from this script) the first time it opens: Alt+Shift+M (not while typing in a
 * field), `?mariner-overlay` in the page's URL, or open before a reload (`sessionStorage`)
 */
export const overlaySetup = (overlay: OverlayOptions) => [
  '  var page = window.__MARINER__ = window.__MARINER__ || {}',
  '  var dev = page.dev = page.dev || { errors: [], islands: new WeakMap(), loaded: {} }',
  '  var navigators = {}',
  '  var overlayApps = []',
  '  for (var name in imports) {',
  "    if (name.indexOf('navigator:') !== 0) continue",
  "    navigators[new URL(imports[name], document.baseURI).href.split('?')[0]] = name.slice(10)",
  '    overlayApps.push(name.slice(10))',
  '  }',
  `  dev.mode = ${JSON.stringify(overlay.mode)}`,
  '  dev.dir = dir',
  '  dev.apps = overlayApps',
  `  dev.versions = ${JSON.stringify(overlay.mode === 'dev' ? overlay.versions : {})}`,
  ...(overlay.mode === 'dev'
    ? [`  dev.preview = ${JSON.stringify(overlay.preview)}`]
    : [`  dev.history = ${JSON.stringify(overlay.history)}`]),
  '  dev.nonce = nonce',
  '  if (!dev.recording) {',
  '    dev.recording = true',
  // Listeners of a state the page dropped (`window.__MARINER__` replaced) do nothing
  '    var live = function () { return window.__MARINER__ && window.__MARINER__.dev === dev }',
  '    var changed = function () { if (dev.notify) dev.notify() }',
  '    var reported = new WeakSet()',
  '    var record = function (event) {',
  '      if (!live()) return',
  '      var detail = event.detail || {}',
  '      var error = detail.error',
  "      if (error !== null && typeof error === 'object') {",
  '        if (reported.has(error)) return',
  '        reported.add(error)',
  '      }',
  "      var entry = { at: Date.now(), type: event.type, app: detail.app || detail.name || detail.src || '', phase: detail.phase || '', message: error && error.message ? String(error.message) : String(error) }",
  '      if (detail.release) entry.release = detail.release',
  '      dev.errors.push(entry)',
  '      if (dev.errors.length > 50) dev.errors.shift()',
  '      changed()',
  '    }',
  "    document.addEventListener('mariner-island:error', function (event) {",
  '      if (!live()) return',
  "      dev.islands.set(event.target, ((event.detail && event.detail.phase) || 'island') + ' failed')",
  '      record(event)',
  '    })',
  "    document.addEventListener('mariner:error', record)",
  "    document.addEventListener('mariner-island:mount', function (event) {",
  '      if (!live()) return',
  "      dev.islands.set(event.target, 'mounted')",
  '      changed()',
  '    })',
  '    try {',
  '      new PerformanceObserver(function (list) {',
  '        list.getEntries().forEach(function (entry) {',
  "          var app = navigators[entry.name.split('?')[0]]",
  '          if (app && !(app in dev.loaded)) {',
  '            dev.loaded[app] = Math.round(entry.startTime)',
  '            changed()',
  '          }',
  '        })',
  "      }).observe({ type: 'resource', buffered: true })",
  '    } catch (e) {}',
  `    var KEY = ${JSON.stringify(OVERLAY_PARAM)}`,
  '    var remember = function (open) {',
  "      try { sessionStorage.setItem(KEY, open ? '1' : '') } catch (e) {}",
  '    }',
  '    dev.show = function (open) {',
  '      dev.open = open',
  '      remember(open)',
  '      if (dev.render) return dev.render(open)',
  '      if (!open || dev.loading) return',
  '      dev.loading = true',
  `      var url = new URL(${JSON.stringify(FILES.overlay)}, dev.dir).href`,
  '      import(url).catch(function (error) {',
  '        dev.loading = false',
  "        console.error('Mariner: the overlay did not load from ' + url, error)",
  '      })',
  '    }',
  "    document.addEventListener('keydown', function (event) {",
  '      if (!live()) return',
  `      if (!event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey || event.code !== ${JSON.stringify(OVERLAY_SHORTCUT.code)}) return`,
  '      var target = event.target',
  '      if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return',
  '      event.preventDefault()',
  '      dev.show(!dev.open)',
  '    }, true)',
  `    var param = /[?&]${OVERLAY_PARAM}(?:=([^&#]*))?(?:&|$)/.exec(location.search)`,
  '    var open = false',
  "    if (param) open = param[1] !== '0' && param[1] !== 'off'",
  "    else try { open = sessionStorage.getItem(KEY) === '1' } catch (e) {}",
  '    if (param && !open) remember(false)',
  '    if (open) {',
  "      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { dev.show(true) })",
  '      else dev.show(true)',
  '    }',
  '  }',
]
