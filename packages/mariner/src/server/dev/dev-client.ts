import { FILES } from '../../constants'
import { NONCE_LINES } from '../utils/csp'
import { MAP_TYPE_LINES } from '../utils/import-map-type'

/**
 * `sail dev`'s `/{rootBase}/importmap.js`: the URL of an `--import-map` build's `importmap.js`, so a host
 * page loads the same tag in dev and against such a build. A classic script that runs at once, before any
 * module: it adds an import map naming every running app (`navigator:app1` → the app's dev
 * `navigator.js`), and when React apps run, what React Fast Refresh needs before they load. Every URL is
 * built from the script's own `src`, so a host page on another origin works as it is.
 */
export type DevClientOptions = {
  /** The running apps: `navigator:{name}` → `{dir}/{name}/navigator.js` */
  apps: string[]
  /**
   * React Fast Refresh runtimes, relative to the script's directory: one per Vite server with
   * `@vitejs/plugin-react` (`app3/@react-refresh`, `_fleet/react-fleet/@react-refresh`). None: no preamble
   */
  refresh: string[]
  /**
   * The script's own URL (`http://localhost:3000/importmap.js`), used only where `document.currentScript`
   * is not there (the script loaded as a module, or run by hand)
   */
  url: string
  /**
   * The dev overlay: what it shows is recorded from the start, its module (`{dir}/mariner-overlay.js`) loads
   * when it opens. `versions`: each app's package.json version; `preview`: the preview pages' base, relative
   * to the script's directory (`_preview`). None: no overlay
   */
  overlay?: { versions: Record<string, string>; preview: string }
}

/** The Vite plugins that serve `/@react-refresh` and expect its preamble: `@vitejs/plugin-react` and `-swc` */
const REACT_REFRESH_PLUGINS = new Set(['vite:react-refresh', 'vite:react-swc'])

/** The Vite server runs React Fast Refresh: a plugin of `@vitejs/plugin-react` (or its SWC twin) is in its resolved config */
export const usesReactRefresh = (plugins: readonly { name?: string }[] | undefined) =>
  !!plugins?.some((plugin) => plugin?.name !== undefined && REACT_REFRESH_PLUGINS.has(plugin.name))

/**
 * React Fast Refresh in a page that is not Vite's own `index.html`. Each Vite server with plugin-react
 * serves its own runtime (`/{app}/@react-refresh`), and an app's components register with that one, so
 * every runtime is injected into React's global hook (each wraps the hook the one before wrapped). Done
 * synchronously, before any module runs:
 * - `$RefreshReg$`/`$RefreshSig$`: plugin-react's modules throw ("can't detect preamble") without them
 * - the DevTools hook, unless the extension installed one: it records each renderer (react-dom) that
 *   injects itself, so a runtime injected after react-dom loaded still finds it
 * - each renderer's `setRefreshHandler` keeps every runtime's handler: a runtime sets its own on every
 *   renderer when it refreshes, and with one handler only, a component of another app mounted after that
 *   (a new instance, a toggled branch) would render the code it had before its last edit
 * The runtimes load in a module script inserted after the import map; they only need to run before the
 * apps' first commit (a root committed earlier is tracked from its next commit).
 */
const REFRESH_SETUP = [
  '  window.$RefreshReg$ = window.$RefreshReg$ || function () {}',
  '  window.$RefreshSig$ = window.$RefreshSig$ || function () { return function (type) { return type } }',
  '  window.__vite_plugin_react_preamble_installed__ = true',
  '  var hook = window.__REACT_DEVTOOLS_GLOBAL_HOOK__',
  '  if (!hook) {',
  '    var nextId = 0',
  '    hook = window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {',
  '      renderers: new Map(),',
  '      supportsFiber: true,',
  '      inject: function (renderer) { nextId++; this.renderers.set(nextId, renderer); return nextId },',
  '      onScheduleFiberRoot: function () {},',
  '      onCommitFiberRoot: function () {},',
  '      onCommitFiberUnmount: function () {},',
  '    }',
  '  }',
  '  if (!hook.__mariner) {',
  '    hook.__mariner = true',
  '    var inject = hook.inject',
  '    hook.inject = function (renderer) {',
  "      if (renderer && typeof renderer.setRefreshHandler === 'function') {",
  '        var setHandler = renderer.setRefreshHandler',
  '        var handlers = []',
  '        renderer.setRefreshHandler = function (handler) {',
  '          if (handler && handlers.indexOf(handler) === -1) handlers.push(handler)',
  '          setHandler(handlers.length === 0 ? handler : function (type) {',
  '            for (var i = 0; i < handlers.length; i++) {',
  '              var family = handlers[i](type)',
  '              if (family) return family',
  '            }',
  '          })',
  '        }',
  '      }',
  '      return inject.apply(this, arguments)',
  '    }',
  '  }',
  "  var runtimes = document.createElement('script')",
  "  runtimes.type = 'module'",
  "  if (nonce) runtimes.setAttribute('nonce', nonce)",
  '  runtimes.textContent = refresh.map(function (runtime, i) {',
  "    return 'import { injectIntoGlobalHook as inject' + i + ' } from ' + JSON.stringify(new URL(runtime, dir).href) + '\\n'",
  "  }).join('') + refresh.map(function (_, i) { return 'inject' + i + '(window)\\n' }).join('')",
  '  map.after(runtimes)',
]

/** Opens and closes the dev overlay (`event.code`: the key's place, whatever the layout or Alt makes it type) */
export const OVERLAY_SHORTCUT = { altKey: true, shiftKey: true, code: 'KeyM', label: 'Alt+Shift+M' }

/** The URL parameter that opens the overlay as the page loads (`?mariner-overlay`; `=0` closes it) */
export const OVERLAY_PARAM = 'mariner-overlay'

/**
 * The dev overlay's part of `importmap.js` (ES5, inside its function, after the map: `dir`, `apps`, `imports`
 * and `nonce` are there). It runs before any app, so it records what the overlay shows from the start, in
 * `window.__MARINER__.dev` (`DevOverlayPage`): each `mariner:error` and `mariner-island:error` (once per error:
 * an island reports the error its app reported), the last 50; each island's state; when the page loaded each
 * app's `navigator.js` (a resource timing observer). The overlay's module loads the first time it opens:
 * Alt+Shift+M (not while typing in a field), `?mariner-overlay` in the page's URL, or open before a reload
 * (`sessionStorage`)
 */
const overlaySetup = (overlay: NonNullable<DevClientOptions['overlay']>) => [
  '  var page = window.__MARINER__ = window.__MARINER__ || {}',
  '  var dev = page.dev = page.dev || { errors: [], islands: new WeakMap(), loaded: {} }',
  '  dev.dir = dir',
  '  dev.apps = apps',
  `  dev.versions = ${JSON.stringify(overlay.versions)}`,
  `  dev.preview = ${JSON.stringify(overlay.preview)}`,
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
  '    var navigators = {}',
  "    for (var name in imports) navigators[imports[name]] = name.slice('navigator:'.length)",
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
  "      var script = document.createElement('script')",
  "      script.type = 'module'",
  `      script.src = new URL(${JSON.stringify(FILES.overlay)}, dir).href`,
  "      if (nonce) script.setAttribute('nonce', nonce)",
  '      document.head.appendChild(script)',
  '    }',
  "    document.addEventListener('keydown', function (event) {",
  '      if (!live()) return',
  `      if (!event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey || event.code !== ${JSON.stringify(OVERLAY_SHORTCUT.code)}) return`,
  '      var target = event.target',
  '      if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return',
  '      event.preventDefault()',
  '      dev.show(!dev.open)',
  '    }, true)',
  '    var param = /[?&]mariner-overlay(?:=([^&#]*))?(?:&|$)/.exec(location.search)',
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

/** The source of `/{rootBase}/importmap.js` in `sail dev` */
export const createDevClientScript = ({ apps, refresh, url, overlay }: DevClientOptions) =>
  [
    `// Generated by Mariner (sail dev): the dev import map${refresh.length > 0 ? ', the React Fast Refresh preamble' : ''}${overlay ? `, the dev overlay (${OVERLAY_SHORTCUT.label} or ?${OVERLAY_PARAM})` : ''}.`,
    '// Load it with a classic (not module) script, first in <head>, before any module script:',
    `// <script src="${url}"></script>`,
    '(function () {',
    '  var current = document.currentScript',
    `  var dir = new URL('./', current && current.src ? current.src : ${JSON.stringify(url)}).href`,
    `  var apps = ${JSON.stringify(apps)}`,
    '  var imports = {}',
    '  apps.forEach(function (app) {',
    "    imports['navigator:' + app] = new URL(encodeURIComponent(app) + '/navigator.js', dir).href",
    '  })',
    // A strict CSP runs inline code (the map, the refresh runtimes' module) only with the page's nonce
    ...NONCE_LINES,
    // es-module-shims in shim mode reads an importmap-shim
    ...MAP_TYPE_LINES,
    "  var map = document.createElement('script')",
    '  map.type = mapType',
    "  if (nonce) map.setAttribute('nonce', nonce)",
    '  map.textContent = JSON.stringify({ imports: imports })',
    '  if (current && current.parentNode) current.after(map)',
    '  else document.head.appendChild(map)',
    ...(refresh.length > 0 ? [`  var refresh = ${JSON.stringify(refresh)}`, ...REFRESH_SETUP] : []),
    ...(overlay ? overlaySetup(overlay) : []),
    '})()',
    '',
  ].join('\n')

/** Where `importmap.js` is: `/{rootBase}/importmap.js` (a file name: no app takes it, app names have no dots) */
export const devClientPath = (root: string) => `${root}/${FILES.importMap}.js`

/**
 * The React Fast Refresh runtimes of the running apps, relative to `/{rootBase}/`: an isolated app's Vite
 * server serves its own (`app3/@react-refresh`), a shared fleet's one for all its apps
 * (`_fleet/react/@react-refresh`)
 */
export const refreshRuntimes = (
  routes: { base: string; fleetBase?: string; reactRefresh?: boolean }[],
  root: string,
) => [
  ...new Set(
    routes
      .filter((route) => route.reactRefresh)
      .map((route) => `${(route.fleetBase ?? route.base).slice(root.length + 1)}/@react-refresh`),
  ),
]
