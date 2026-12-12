import { FILES } from '../../constants'
import { CSS_DEV_ATTRIBUTE, CSS_LINK_ATTRIBUTE } from '../../constants/render'
import { LIGHTHOUSE_PACKAGE, LIGHTHOUSE_STATE_SCRIPT, LIGHTHOUSE_SUBPATH } from '../../lighthouse/exports'
import { sharedPointerPath } from '../shared/packages'
import { OVERLAY_PARAM, OVERLAY_SHORTCUT, overlaySetup } from '../import-map/overlay'
import { helmImportLines, lighthouseImportLines, noteBeacons, type PageRoutes } from '../import-map/scripts'
import type { PageBeacons } from '../lighthouse/page-beacons'
import { HELM_DATA, HELM_GLOBAL, HELM_SUBPATH } from '../../helm/exports'
import { NONCE_LINES, trustedScriptLines } from '../utils/csp'
import { MAP_TYPE_LINES } from '../utils/import-map-type'

export { OVERLAY_PARAM, OVERLAY_SHORTCUT } from '../import-map/overlay'

/**
 * `sail dev`'s `/{rootBase}/importmap.js`: the URL of an `--import-map` build's `importmap.js`, so a host
 * page loads the same tag in dev and against such a build. A classic script that runs at once, before any
 * module: it adds an import map naming every running app (`navigator:app1` → the app's dev
 * `navigator.js`), and when React apps run, what React Fast Refresh needs before they load. Every URL is
 * built from the script's own `src`, so a host page on another origin works as it is. It also removes the CSS
 * links of `sail dev`'s server render once their app mounted.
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
   * A running app's Vite server compiles Vue components (`@vitejs/plugin-vue`): Vue's hot updates reach every Vue copy
   * on the page (the apps' and the page's own, Nuxt's), not only the last one loaded
   */
  vue?: boolean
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
  /**
   * The island runtime the dev server serves (`{dir}/mariner-island.js`, readable), noted for the page as
   * `window.__MARINER__.island` with the mariner-fe version. None: not noted
   */
  island?: { version: string }
  /**
   * Lighthouse's core as the dev server serves it, relative to the script's directory
   * (`_shared/mariner-fe@2/lighthouse.js`, built on its first request): mapped as `mariner-fe/lighthouse`, the
   * URL every app's facade imports, so a host page's own imports get the apps' one module. None: not mapped
   */
  lighthouse?: string
  /** Helm's core as the dev server serves it (`_shared/mariner-fe@2/helm.js`): mapped as `mariner-fe/helm` */
  helm?: string
  /**
   * The apps' named routes as their source declares them (`dev-routes.ts`), noted for the page as
   * `window.__MARINER__.helm.routes`, which Helm reads when it starts. None or empty: not noted
   */
  routes?: PageRoutes
  /**
   * The beacons the apps' source defines (`lighthouse/dev-beacons.ts`, per request), noted for the page as
   * `window.__MARINER__.lighthouse.initial`, `.actions` and `.tasks`. None: not noted
   */
  beacons?: PageBeacons
}

/** The Vite plugins that serve `/@react-refresh` and expect its preamble: `@vitejs/plugin-react` and `-swc` */
const REACT_REFRESH_PLUGINS = new Set(['vite:react-refresh', 'vite:react-swc'])

/** The Vite server runs React Fast Refresh: a plugin of `@vitejs/plugin-react` (or its SWC twin) is in its resolved config */
export const usesReactRefresh = (plugins: readonly { name?: string }[] | undefined) =>
  !!plugins?.some((plugin) => plugin?.name !== undefined && REACT_REFRESH_PLUGINS.has(plugin.name))

/** The Vite plugins whose components carry Vue's hot-update ids: `@vitejs/plugin-vue` and `-jsx` */
const VUE_PLUGINS = new Set(['vite:vue', 'vite:vue-jsx'])

/** The Vite server compiles Vue components: `@vitejs/plugin-vue` (or its JSX twin) is in its resolved config */
export const usesVue = (plugins: readonly { name?: string }[] | undefined) =>
  !!plugins?.some((plugin) => plugin?.name !== undefined && VUE_PLUGINS.has(plugin.name))

/**
 * Vue's hot updates with several Vue copies on one page: an app's own, the shared one, the page's (Nuxt's). Each copy
 * sets `window.__VUE_HMR_RUNTIME__` as it loads (the last one wins) and keeps its own records (components and their
 * instances), so an update reached only the copy loaded last: a Vue app on a Nuxt page never changed. The global
 * becomes an accessor: each copy's runtime is kept (a runtime set before this script too), and the one it gives calls
 * them all: a copy without the component's record does nothing, the others update the same definition alike
 */
const VUE_HMR_LINES = [
  "  var vueHmr = Object.getOwnPropertyDescriptor(window, '__VUE_HMR_RUNTIME__')",
  '  if (!(vueHmr && vueHmr.get && vueHmr.get.__mariner) && !(vueHmr && vueHmr.configurable === false)) {',
  '    var vueRuntimes = []',
  '    var everyVue = {',
  '      createRecord: function (id, definition) {',
  '        var made = false',
  '        for (var i = 0; i < vueRuntimes.length; i++) if (vueRuntimes[i].createRecord(id, definition)) made = true',
  '        return made',
  '      },',
  '      rerender: function (id, render) {',
  '        for (var i = 0; i < vueRuntimes.length; i++) vueRuntimes[i].rerender(id, render)',
  '      },',
  '      reload: function (id, definition) {',
  '        for (var i = 0; i < vueRuntimes.length; i++) vueRuntimes[i].reload(id, definition)',
  '      },',
  '    }',
  '    var addVue = function (runtime) {',
  '      if (runtime && runtime !== everyVue && vueRuntimes.indexOf(runtime) === -1) vueRuntimes.push(runtime)',
  '    }',
  '    var getVue = function () { return vueRuntimes.length > 0 ? everyVue : undefined }',
  '    getVue.__mariner = true',
  "    if (vueHmr && 'value' in vueHmr) addVue(vueHmr.value)",
  "    Object.defineProperty(window, '__VUE_HMR_RUNTIME__', { configurable: true, get: getVue, set: addVue })",
  '  }',
]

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
  '  runtimes.textContent = trustedScript(refresh.map(function (runtime, i) {',
  "    return 'import { injectIntoGlobalHook as inject' + i + ' } from ' + JSON.stringify(new URL(runtime, dir).href) + '\\n'",
  "  }).join('') + refresh.map(function (_, i) { return 'inject' + i + '(window)\\n' }).join(''))",
  '  map.after(runtimes)',
]

/**
 * Server rendering (experimental): the CSS links of `sail dev`'s render (`data-mariner-dev`: the render endpoint's head
 * part on a backend's page, a preview page's) go once their app's island mounted: its styles are then Vite's own,
 * which CSS HMR updates. A build's CSS file link (no mark) stays: the app's code left its styles to it
 */
const DEV_CSS_LINES = [
  "  document.addEventListener('mariner-island:mount', function (event) {",
  '    var name = event.detail && event.detail.name',
  `    var links = document.querySelectorAll('link[${CSS_LINK_ATTRIBUTE}][${CSS_DEV_ATTRIBUTE}]')`,
  '    for (var i = 0; i < links.length; i++) {',
  `      if (links[i].getAttribute('${CSS_LINK_ATTRIBUTE}') === name) links[i].remove()`,
  '    }',
  '  })',
]

/**
 * Server rendering (experimental): an app rendered on the server under another Helm base than the page's (its state
 * script's `mariner:helm:data`) rendered another route than the page shows: warned once, when an island mounts. A
 * page with no base takes the server's (no warning)
 */
const DEV_HELM_BASE_LINES = [
  '  var helmBaseWarned = false',
  "  document.addEventListener('mariner-island:mount', function () {",
  `    var helm = globalThis[Symbol.for(${JSON.stringify(HELM_GLOBAL)})]`,
  "    if (helmBaseWarned || !helm || typeof helm.forApp !== 'function') return",
  '    var base = helm.forApp(null).base',
  `    var scripts = document.querySelectorAll(${JSON.stringify(LIGHTHOUSE_STATE_SCRIPT)})`,
  '    for (var i = 0; i < scripts.length && !helmBaseWarned; i++) {',
  '      var seen = []',
  '      try { seen = JSON.parse(scripts[i].textContent).seen || [] } catch (error) {}',
  '      seen.forEach(function (entry) {',
  `        if (helmBaseWarned || entry[0] !== ${JSON.stringify(HELM_DATA)} || !entry[1] || entry[1].base === base) return`,
  '        helmBaseWarned = true',
  "        console.warn('[mariner] helm: ' + scripts[i].getAttribute('data-app') + ' rendered on the server under the base \"' + entry[1].base + '\", and the page\\'s Helm base is \"' + base + '\": give the render call the page\\'s base (its loaders\\' data is for another route)')",
  '      })',
  '    }',
  '  })',
]

/**
 * `importmap.js?island` (`mariner-fe/next` and `mariner-fe/nuxt` in development, which load it `async`): the island
 * runtime too, a module after the map and the refresh preamble, so a React app never starts before its preamble. Inline
 * (an `import` of `mariner-island.js` through the policy): no script URL for Trusted Types
 */
const ISLAND_LINES = [
  '  if (current && /[?&]island(?:[=&]|$)/.test(current.src)) {',
  "    var islandRuntime = document.createElement('script')",
  "    islandRuntime.type = 'module'",
  "    if (nonce) islandRuntime.setAttribute('nonce', nonce)",
  `    islandRuntime.textContent = trustedScript('import ' + JSON.stringify(new URL(${JSON.stringify(FILES.island)}, dir).href))`,
  '    document.head.appendChild(islandRuntime)',
  '  }',
]

/** The source of `/{rootBase}/importmap.js` in `sail dev` */
export const createDevClientScript = ({
  apps,
  refresh,
  vue,
  url,
  overlay,
  island,
  lighthouse,
  helm,
  routes,
  beacons,
}: DevClientOptions) =>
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
    ...lighthouseImportLines(lighthouse),
    ...helmImportLines(helm),
    // A strict CSP runs inline code (the map, the refresh runtimes' module) only with the page's nonce
    ...NONCE_LINES,
    // Vite's dev client reads the nonce of the <style> it adds for an app's CSS from <meta property="csp-nonce">
    // only: a page without one (its nonce from window.__MARINER__.nonce or this script's tag) gets one
    '  if (nonce && !nonceMeta) {',
    "    var viteNonce = document.createElement('meta')",
    "    viteNonce.setAttribute('property', 'csp-nonce')",
    "    viteNonce.setAttribute('nonce', nonce)",
    '    document.head.appendChild(viteNonce)',
    '  }',
    // Trusted Types: that code goes in through the `mariner` policy
    ...trustedScriptLines(),
    // es-module-shims in shim mode reads an importmap-shim
    ...MAP_TYPE_LINES,
    "  var map = document.createElement('script')",
    '  map.type = mapType',
    "  if (nonce) map.setAttribute('nonce', nonce)",
    '  map.textContent = trustedScript(JSON.stringify({ imports: imports }))',
    '  if (current && current.parentNode) current.after(map)',
    '  else document.head.appendChild(map)',
    // Lighthouse logs the page's writes and events from its start, for the overlay (unless the page said no)
    '  var marinerPage = window.__MARINER__ = window.__MARINER__ || {}',
    '  var lighthouse = marinerPage.lighthouse = marinerPage.lighthouse || {}',
    '  if (lighthouse.record === undefined) lighthouse.record = true',
    // The apps' routes, for links to an app that is not on the page
    ...(routes && Object.keys(routes).length > 0
      ? [
          `  var routes = ${JSON.stringify(routes)}`,
          '  var helm = marinerPage.helm = marinerPage.helm || {}',
          '  helm.routes = helm.routes || {}',
          '  Object.keys(routes).forEach(function (app) { helm.routes[app] = routes[app] })',
        ]
      : []),
    // The apps' beacons: their initial values, actions and tasks before the apps that define them load
    ...noteBeacons(beacons, 'marinerPage'),
    ...(refresh.length > 0 ? [`  var refresh = ${JSON.stringify(refresh)}`, ...REFRESH_SETUP] : []),
    ...(vue ? VUE_HMR_LINES : []),
    ...(island
      ? [
          `  marinerPage.island = { url: new URL(${JSON.stringify(FILES.island)}, dir).href, version: ${JSON.stringify(island.version)} }`,
        ]
      : []),
    ...DEV_CSS_LINES,
    ...DEV_HELM_BASE_LINES,
    ...(overlay ? overlaySetup({ mode: 'dev', ...overlay }) : []),
    ...ISLAND_LINES,
    '})()',
    '',
  ].join('\n')

/**
 * Lighthouse's core in dev, relative to `/{rootBase}/`: `_shared/mariner-fe@{line}/lighthouse.js`, the line of the
 * mariner-fe the apps install (the newest, when they differ; else the running one's), as their facades import it
 */
export const devLighthousePath = (lines: string[], fallback: string) => devCorePath(lines, fallback, LIGHTHOUSE_SUBPATH)

/** Helm's core in dev (`_shared/mariner-fe@{line}/helm.js`), as {@link devLighthousePath} */
export const devHelmPath = (lines: string[], fallback: string) => devCorePath(lines, fallback, HELM_SUBPATH)

const devCorePath = (lines: string[], fallback: string, subpath: string) => {
  const line = [...lines].sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))[0] ?? fallback
  return `${FILES.sharedDir}/${sharedPointerPath(LIGHTHOUSE_PACKAGE, line, subpath)}`
}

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
