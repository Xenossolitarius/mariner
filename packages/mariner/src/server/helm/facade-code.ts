import { HELM_BOUND, HELM_EXPORTS, HELM_INTERNAL, HELM_SPECIFIER } from '../../helm/exports'
import type { HistoryDefaults, HistoryKind } from './facade'

// The per-app modules' code (no Node: they are text): a chunk of its own, loaded when an app's code first imports
// Helm (`resolveShared`'s facade, `helmModules`' history modules), so a build of an app without it never loads it

/**
 * The facade's code: `forApp` and `registerRoutes` as the core has them, every other export bound to `forApp(app)`
 * (`HELM_BOUND`'s method) on its first call (the core installs the page's runtime on a call, never on import). Each
 * binding is pure: what the app does not use is tree-shaken. `source` (a server module, `serverModulePlugin`): the
 * app's calls name the module they come from (`forApp(app, { source: import.meta.url })`), so a server's runtime keeps
 * two releases' route tables apart
 */
export const helmFacade = (app: string, url: string, { source = false }: { source?: boolean } = {}) => {
  const target = JSON.stringify(url)
  const passed = HELM_EXPORTS.filter((name) => !Object.hasOwn(HELM_BOUND, name) && !HELM_INTERNAL.includes(name))
  const options = source ? ', { source: import.meta.url }' : ''
  return [
    `// ${HELM_SPECIFIER} for ${app}: the page's Helm, attributed to the app`,
    `import { forApp } from ${target}`,
    `export { ${passed.join(', ')} } from ${target}`,
    'let attributed',
    'const bound = (method) => function () {',
    `  const own = attributed || (attributed = forApp(${JSON.stringify(app)}${options}))`,
    '  return own[method].apply(own, arguments)',
    '}',
    ...Object.entries(HELM_BOUND).map(
      ([name, method]) => `export const ${name} = /* @__PURE__ */ bound(${JSON.stringify(method)})`,
    ),
    '',
  ].join('\n')
}

/**
 * An app's module of a history: everything the history exports, with `createHelmHistory` (and React Router's and
 * TanStack Router's `createHelmRouter`) taking the app and what the build read as defaults; an option the app gives
 * wins. It imports the history by its specifier (resolved as any import of it: the bundled module, or Vite's
 * pre-bundled one in dev). `server` (a server module, `sail dev`'s SSR environment: server rendering, experimental):
 * React Router's and TanStack Router's are their server entries (`/react-router/server`, `/tanstack-router/server`);
 * `source` (a built server module): their `createHelmRouter` names the module it comes from (`import.meta.url`), so a
 * server's runtime keeps two releases' routers apart
 */
export const historyModule = (
  kind: HistoryKind,
  app: string,
  defaults: HistoryDefaults = {},
  { server = false, source = false }: { server?: boolean; source?: boolean } = {},
) => {
  const routed = kind === 'react-router' || kind === 'tanstack-router'
  const specifier = `${HELM_SPECIFIER}/${kind}${server && routed ? '/server' : ''}`
  const target = JSON.stringify(specifier)
  const options = {
    app,
    ...(defaults.routes && Object.keys(defaults.routes).length > 0 && { routes: defaults.routes }),
    ...(kind === 'react-router' && defaults.basename !== undefined && { basename: defaults.basename }),
  }
  const routerSource = server && source ? ', source: import.meta.url' : ''
  return [
    `// ${specifier} for ${app}: the history's options filled in by the build`,
    `import * as history from ${target}`,
    `export * from ${target}`,
    `const defaults = ${JSON.stringify(options)}`,
    'export const createHelmHistory = (options) => history.createHelmHistory({ ...defaults, ...options })',
    ...(kind === 'react-router'
      ? [
          'export const createHelmRouter = (routes, options) =>',
          `  history.createHelmRouter(routes, { app: defaults.app${routerSource}, ...options })`,
        ]
      : kind === 'tanstack-router'
        ? [
            'export const createHelmRouter = (options) =>',
            `  history.createHelmRouter({ app: defaults.app${routerSource}, ...options })`,
          ]
        : []),
    '',
  ].join('\n')
}
