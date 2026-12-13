# API Reference

Mariner is one npm package, `mariner-fe`. It has the `sail` command and several entries to import from. This page says which entry is for what.

A small app needs one of them, the one for its framework:

```ts
// navigator.ts: how a page starts the app
import { createVueNavigator } from 'mariner-fe/navigator/vue'
import App from './src/App.vue'

export const navigator = createVueNavigator(App)
```

## Which Page You Need

| You want to look up                                                   | Page                           |
| --------------------------------------------------------------------- | ------------------------------ |
| A command or a flag                                                   | [CLI](/api/cli/)               |
| An option of an app's `mariner.config.ts`                             | [Config](./config)             |
| An option of the workspace's `fleet.config.ts`                        | [Fleet Config](./fleet-config) |
| How an app starts, takes props and stops, `useCargo`, `MarinerIsland` | [Navigator](./navigator)       |
| State and events between apps                                         | [Lighthouse](./lighthouse)     |
| Routes and links between apps                                         | [Helm](./helm)                 |
| Serving or rendering apps from a server of your own                   | [Server](/api/server/)         |
| Serving them from Nitro                                               | [Nitro](./nitro)               |
| The Vite plugins Mariner adds                                         | [Plugins](./plugins)           |
| The name of a file or directory in a build                            | [Constants](./constants)       |

## In an App

| Import from                                                                   | What it has                                                                                                  | Page                                               |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| `mariner-fe/navigator/vue`, `/react`, `/preact`, `/svelte`, `/solid`, `/lit`  | `createVueNavigator` and its siblings, which make an app's navigator, and `MarinerIsland`                    | [The Adapters](./navigator#the-adapters)           |
| `mariner-fe/navigator`                                                        | `useCargo`, `defineNavigator`, `resolveTarget`, `escapeHtml`, `islandHtml`, the contract's types             | [Navigator](./navigator)                           |
| `mariner-fe/lighthouse`                                                       | `defineBeacon`, `lighthouse`, `emit`, `on`, `computed`, `effect`                                             | [Lighthouse](./lighthouse)                         |
| `mariner-fe/lighthouse/vue`, `/react`, `/preact`, `/svelte`, `/solid`, `/lit` | `useLighthouse`, `useLighthousePending`, `useLighthouseEvent`                                                | [In Components](./lighthouse#in-components)        |
| `mariner-fe/helm`                                                             | `defineRoutes`, `helm`, `navigate`, `href`, `defineQuery`, `addGuard`                                        | [Helm](./helm)                                     |
| `mariner-fe/helm/vue`, `/react`, `/preact`, `/svelte`, `/solid`, `/lit`       | `useHelm`, `useHelmNavigate`, `useLeaveGuard`, `HelmLink` (Lit: `helmLink`)                                  | [In Components](./helm#in-components)              |
| `mariner-fe/helm/vue-router`                                                  | `createHelmHistory`: vue-router on Helm                                                                      | [vue-router](./helm#vue-router)                    |
| `mariner-fe/helm/react-router`                                                | `createHelmRouter`, `createHelmHistory`: React Router on Helm                                                | [React Router](./helm#react-router)                |
| `mariner-fe/helm/tanstack-router`                                             | `createHelmRouter`, `createHelmHistory`: TanStack Router on Helm                                             | [TanStack Router](./helm#tanstack-router)          |
| `mariner-fe/island`                                                           | Defines `<mariner-island>`, `mountIsland`. For a page that bundles it instead of loading `mariner-island.js` | [mariner-fe/island](./navigator#mariner-fe-island) |

Lighthouse and Helm are one per page: every app shares the same one, whatever its framework.

**You never import the `/server` entries yourself** (`mariner-fe/navigator/{framework}/server`, `mariner-fe/helm/react-router/server`, `mariner-fe/helm/tanstack-router/server`). A [server build](./navigator#the-server-entries) takes them in place of the browser ones (experimental).

## In Your Config

| Import from                    | What it has                                                                                                                                          | Page                                               |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `mariner-fe`                   | `defineMarinerConfig`, `defineFleetConfig`, `getMarinerSetup`, the [types of every report](#types). It also exports what `mariner-fe/navigator` does | [Config](./config), [Fleet Config](./fleet-config) |
| `mariner-fe/fleet.schema.json` | The JSON schema of a `fleet.config.json`                                                                                                             | [The File](./fleet-config#the-file)                |
| `mariner-fe/plugins`           | The Vite plugins `sail` adds to your apps, for tools of your own                                                                                     | [Plugins](./plugins)                               |

## On Your Server

All of these are experimental, except serving files with `createMarinerHandler`.

| Import from                                     | What it has                                                                                                    | Page                            |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| `mariner-fe/server`                             | `createMarinerHandler`: `sail serve` as a function, `(Request) => Promise<Response>`                           | [Server](/api/server/)          |
| `mariner-fe/server`                             | `createMarinerRenderer`: renders apps inside your Node process                                                 | [Rendering](./server/rendering) |
| `mariner-fe/express`                            | `mariner()`: a middleware that renders the apps on a page, buffered or streamed. `islandTag`, `cargoScript`    | [Express](../guide/express)     |
| `mariner-fe/next`, `/next/pages`, `/next/proxy` | `createMariner`, which gives `MarinerIsland`, `MarinerRuntime` and `pageIslands`. `marinerProxy`               | [Next.js](../guide/next)        |
| `mariner-fe/nuxt`                               | A Nuxt module with a `<MarinerIsland>` component. `mariner-fe/nuxt/server` is what the module uses at run time | [Nuxt](../guide/nuxt)           |
| `mariner-fe/nitro`                              | `mariner()`: a Nitro module serving a build                                                                    | [Nitro](./nitro)                |

A server in another language needs no import. It calls Mariner's [endpoints](./server/endpoints) over HTTP, or stands behind [the proxy](./server/proxy). See [Backends](../guide/backends).

## What Each Entry Needs

`mariner-fe` runs on Node `^22.19.0 || ^24.11.0 || >=26.0.0`, and on [Bun and Deno](../guide/runtimes). It needs Vite 8 for `sail dev` and `sail build`. The rest are optional peer dependencies: install what you use.

| For                        | Install                                                                                                          |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Vue                        | `vue` `^3.3.0`, and `vue-router` `^4.0.0 \|\| ^5.0.0` with Helm                                                  |
| React                      | `react` and `react-dom` `>=18.0.0`, and `react-router` `~8.5.3` or `@tanstack/react-router` `~1.171.0` with Helm |
| Preact                     | `preact` `^11.0.0`, and `preact-render-to-string` `^6.6.0` for server rendering                                  |
| Svelte                     | `svelte` `^5.20.0`                                                                                               |
| Solid                      | `solid-js` and `@solidjs/web` `^2.0.0`                                                                           |
| Lit                        | `lit` `^3.0.0` and `@lit-labs/ssr-client` `^1.1.0`, and `@lit-labs/ssr` `^4.0.0` for server rendering            |
| Express, Next, Nuxt, Nitro | `express` `^4.21.0 \|\| ^5.0.0`, `next` `^16.0.0`, `nuxt` `^4.0.0 \|\| ^5.0.0-0`, `nitro` `^3.0.261211-rc`       |
| A shared cache store       | `unstorage` `^1.17.0 \|\| ^2.0.0-beta.0`                                                                         |
| Type generation            | `typescript` `>=5.0.0`                                                                                           |

## Types

`mariner-fe` exports the types of what `sail` prints with `--json` and writes into a build, for scripts that read them:

| What you read                                     | Types                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sail build --json`                               | `BuildReport`, with `AppBuildReport`, `AppReleaseReport`, `BuildWarning`, `BuildWarningCode`, `SourcedWarning`, `EntryReport`, `ImportMapReport`, `LinkReport`, `LinkMode`, `ReleasesReport`, `ServerModuleReport`, `SharedBuildReport`, `SharedPackageReport`, `TypesReport`, `PrerenderReport`, `PrerenderedAppReport`, `PrerenderedFileReport` |
| `sail releases --json`, the files in `_releases/` | `ReleaseIndex`, `AppReleases`, `ReleaseSummary`, `ReleaseRecord`, `CanaryConfig`                                                                                                                                                                                                                                                                  |
| `sail link --prune --json`                        | `PruneReport`, `KeptReason`                                                                                                                                                                                                                                                                                                                       |
| `sail doctor --json`                              | `DoctorReport`, `DoctorGroup`, `DoctorCheck`, `DoctorStatus`                                                                                                                                                                                                                                                                                      |
| `sail check --json`                               | `CheckReport`, `CheckOrigin`, `ImportProblem`                                                                                                                                                                                                                                                                                                     |
| Its `types` (`--types`)                           | `TypeCheckReport`, `TypeProblem`, `TypeSkip`, `LighthouseInterface`                                                                                                                                                                                                                                                                               |
| Its `lighthouse`                                  | `LighthouseReport`, `LighthouseProblem`, `LighthouseOwnerProblem`, `LighthouseDefinerProblem`, `LighthouseActionProblem`, `LighthouseWarning`, `LighthouseDefiner`, `LighthouseVersion`                                                                                                                                                           |
| Its `helm`                                        | `HelmReport`, `HelmProblem`, `HelmConflict`, `HelmQueryConflict`, `HelmLinkProblem`, `HelmWarning`, `HelmDeclaredRoute`, `HelmVersion`                                                                                                                                                                                                            |
| An app's `mariner-manifest.json`                  | `NavigatorImports` (`imports`), `AppTypes` (`types`), `AppSsr` (`ssr`)                                                                                                                                                                                                                                                                            |
| Its `lighthouse`                                  | `LighthouseUsage`, `LighthouseDefinition`, `LighthouseCall`                                                                                                                                                                                                                                                                                       |
| Its `helm`                                        | `HelmUsage`, `HelmTable`, `HelmTableKind`, `HelmLinks`, `HelmLinkTarget`, `HelmParamTypes`, `HelmValueType`, `HelmIssue`, `HelmUnread`                                                                                                                                                                                                            |
