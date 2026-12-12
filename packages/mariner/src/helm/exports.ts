// What the server (the build, `sail dev`) and the overlay know of Helm without loading it. Imports nothing: the
// CLI's chunks and the overlay bundle it as it is

/** The package Helm is in */
export const HELM_PACKAGE = 'mariner-fe'

/** The subpath of the core: loaded by every app from `/_shared/` (`mariner-fe@{line}/helm.js`), without listing it */
export const HELM_SUBPATH = 'helm'

/** The core's specifier */
export const HELM_SPECIFIER = `${HELM_PACKAGE}/${HELM_SUBPATH}`

/** The bindings' specifiers (each imports the core by its bare name) */
export const HELM_BINDINGS = [
  `${HELM_SPECIFIER}/vue`,
  `${HELM_SPECIFIER}/react`,
  `${HELM_SPECIFIER}/preact`,
  `${HELM_SPECIFIER}/svelte`,
  `${HELM_SPECIFIER}/solid`,
  `${HELM_SPECIFIER}/lit`,
] as const

/**
 * The histories' specifiers: vue-router's, React Router's and TanStack Router's on Helm (each imports its router and
 * the core by its bare name; round 3's build fills their options from the app's source)
 */
export const HELM_HISTORIES = [
  `${HELM_SPECIFIER}/vue-router`,
  `${HELM_SPECIFIER}/react-router`,
  `${HELM_SPECIFIER}/tanstack-router`,
] as const

/** The key a router's Helm history is found by (`history.ts` `HISTORY`): `registerRoutes(router)`, the pre-hooks */
export const HELM_HISTORY = 'mariner.helm.history'

/** The route the histories give a URL that is not the app's (`normalize.ts`): never registered, renders nothing */
export const HELM_ELSEWHERE = { name: 'mariner:elsewhere', path: '/@mariner-elsewhere' } as const

/** The core's run-time exports, sorted (`exports.test.ts` checks them against the module) */
export const HELM_EXPORTS = [
  'addGuard',
  'createRuntime',
  'currentRoute',
  'defineQuery',
  'defineRoutes',
  'forApp',
  'helm',
  'href',
  'inspect',
  'navigate',
  'registerRoutes',
  'setHelmBase',
  'subscribe',
] as const

/**
 * What an app's per-app module of the core (the build's, `\0mariner-helm:{app}`) does with each export: the ones
 * here are bound to the app, `forApp(app)[method]` (looked up on the first call); the others pass through as the core
 * has them (`forApp`, `registerRoutes`, which name their app). `exports.test.ts` checks every export is one or the other
 */
export const HELM_BOUND: Readonly<Record<string, string>> = {
  addGuard: 'addGuard',
  currentRoute: 'route',
  defineQuery: 'defineQuery',
  defineRoutes: 'defineRoutes',
  helm: 'helm',
  href: 'href',
  inspect: 'inspect',
  navigate: 'navigate',
  setHelmBase: 'setBase',
  subscribe: 'subscribe',
}

/** The exports an app's per-app module leaves out: Mariner's server renderer's (`createRuntime`: a Helm of its own) */
export const HELM_INTERNAL: readonly string[] = ['createRuntime']

/** Where the page's runtime is: `globalThis[Symbol.for(HELM_GLOBAL)]` */
export const HELM_GLOBAL = 'mariner.helm'

/** The runtime object's protocol the overlay reads (`runtime.ts` `PROTOCOL`) */
export const HELM_PROTOCOL = 1

/** The Lighthouse beacon the route is in (`runtime.ts` `ROUTE_BEACON`), owned by `mariner` */
export const HELM_BEACON = 'mariner:helm'

/**
 * Server rendering (experimental): the key of what an app's server render was given of Helm (`HelmServerData`), in
 * its state script's `seen` and its `context` entry (`serverValue(app, HELM_DATA)` in the browser; `runtime.ts`
 * `SERVER_DATA`)
 */
export const HELM_DATA = 'mariner:helm:data'
