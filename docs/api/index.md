# API Reference

Mariner exposes these package entry points:

| Entry            | Import                                                              | Contents                                                                           |
| ---------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Main             | `import { ... } from 'mariner-fe'`                                  | Config helpers, setup functions, types                                             |
| Navigator        | `import { ... } from 'mariner-fe/navigator'`                        | The navigator contract's types, `defineNavigator`, `resolveTarget`, `useCargo`     |
| Vue adapter      | `import { createVueNavigator } from 'mariner-fe/navigator/vue'`     | `createVueNavigator` (imports `vue`)                                               |
| React adapter    | `import { createReactNavigator } from 'mariner-fe/navigator/react'` | `createReactNavigator` (imports `react`, `react-dom`)                              |
| Island           | `import 'mariner-fe/island'`                                        | Defines `<mariner-island>`; `setIslandBase`, `MarinerIslandElement`                |
| Lighthouse       | `import { lighthouse, emit, on } from 'mariner-fe/lighthouse'`      | The page-wide store and event hub (shared by every app on the page)                |
| Lighthouse Vue   | `import { useLighthouse } from 'mariner-fe/lighthouse/vue'`         | `useLighthouse` (a ref), `useLighthouseEvent` (imports `vue`)                      |
| Lighthouse React | `import { useLighthouse } from 'mariner-fe/lighthouse/react'`       | `useLighthouse` (`[value, set]`, `select`), `useLighthouseEvent` (imports `react`) |
| Helm             | `import { helm, href, navigate } from 'mariner-fe/helm'`            | Helm, the page router (one per page, shared by every app)                          |
| Helm Vue         | `import { HelmLink } from 'mariner-fe/helm/vue'`                    | `useHelm`, `useHelmNavigate`, `useLeaveGuard`, `HelmLink` (`vue`)                  |
| Helm React       | `import { HelmLink } from 'mariner-fe/helm/react'`                  | The same for React (imports `react`)                                               |
| vue-router       | `import { createHelmHistory } from 'mariner-fe/helm/vue-router'`    | vue-router's history on Helm (`vue-router` is an optional peer)                    |
| React Router     | `import { createHelmRouter } from 'mariner-fe/helm/react-router'`   | A React Router data router on Helm (`react-router` is an optional peer)            |
| Plugins          | `import { ... } from 'mariner-fe/plugins'`                          | Vite plugins for build/dev                                                         |
| Server           | `import { createMarinerHandler } from 'mariner-fe/server'`          | `sail serve` as a fetch handler: `(Request) => Promise<Response>`                  |
| Nitro            | `import { mariner } from 'mariner-fe/nitro'`                        | A Nitro 3 module serving a build (experimental; `nitro` is an optional peer)       |

## Pages

- [Config](/api/config) — `defineMarinerConfig`, `MarinerUserConfig`, project types
- [Navigator](/api/navigator) — the navigator contract (`Navigator`, `MountedNavigator`, `NavigatorProps`), `createVueNavigator`, `createReactNavigator`, `defineNavigator`, `resolveTarget`, `useCargo`, and `mariner-fe/island`
- [Lighthouse](/api/lighthouse) — `mariner-fe/lighthouse` (`defineBeacon` and `lighthouse`: beacons with their actions, owners, persistence and sync; `computed`, `effect`, events, `inspect`, `forApp`), the Vue and React bindings, `MarinerState`/`MarinerEvents`, its `mariner:error`, the import maps' notes
- [Helm](/api/helm) — `mariner-fe/helm` (`defineRoutes`, `helm`, `navigate`, `href`, guards, `inspect`, `forApp`), the Vue and React bindings, the vue-router and React Router histories, `MarinerRoutes`, `mariner-helm:navigate`, its `mariner:error`
- [Plugins](/api/plugins) — Vite plugins for virtual module resolution, cargo, and asset transforms
- [Server](/api/server) — `createMarinerHandler`, the file interface (`MarinerFiles`, `bundledFiles`), `toNodeListener`
- [Nitro](/api/nitro) — the `mariner()` Nitro module and its options (experimental)
- [Constants](/api/constants) — Framework constants (`FILES`, `NAVIGATOR_MODULE_PREFIX`, etc.)
- [CLI](/api/cli) — `sail dev`, `sail build`, `sail serve`, `sail generate`
