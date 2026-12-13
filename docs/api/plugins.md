# Plugins API

`mariner-fe/plugins` has the Vite plugins that Mariner adds to your apps in `sail dev` and `sail build`. You do not add them yourself: import them only for a tool of your own that runs an app through Vite without `sail`.

| Export                                                            | What it does                                                            |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------- |
| [`resolveVirtualNavigators`](#resolvevirtualnavigators)           | Resolves `navigator:catalog` imports, for one app                       |
| [`resolveVirtualNavigatorsFleet`](#resolvevirtualnavigatorsfleet) | The same for a shared fleet (one Vite server or build for several apps) |
| [`resolveCargo`](#resolvecargo)                                   | Resolves `useCargo()` calls                                             |
| [`buildAssetUrls`](#buildasseturls)                               | The base and the asset URLs of a build                                  |

Their options' types are exported too.

## resolveVirtualNavigators

Resolves `navigator:<name>`, the import of [another app](../guide/virtual-modules).

```ts
function resolveVirtualNavigators(options: ResolveVirtualNavigatorsOptions): Plugin

type ResolveVirtualNavigatorsOptions = {
  navigators: string[] // every app `navigator:<name>` may name
  rootBase?: string // base path the navigators are served from
}
```

- **Dev**: to the external full URL `{server.origin}/{rootBase}/<name>/navigator.js`. Vite's import analysis keeps a full URL as it is, whatever the importing server's own base. It throws when `server.origin` is not set (Mariner's dev server sets it).
- **Build**: to the external `/{rootBase}/<name>/navigator.js`.

Its `resolveId` hook has a Rolldown hook filter, so other imports never reach it.

## resolveVirtualNavigatorsFleet

The variant for a shared fleet.

```ts
function resolveVirtualNavigatorsFleet(options: ResolveVirtualNavigatorsFleetOptions): Plugin

type ResolveVirtualNavigatorsFleetOptions = ResolveVirtualNavigatorsOptions & {
  fleet: MarinerProject[] // the fleet's apps
}
```

- **An app of the fleet**: to its actual file, so they are bundled together.
- **Any other app**: external at `/{rootBase}/<name>/navigator.js`, as with `resolveVirtualNavigators`.

## resolveCargo

Resolves [`useCargo()`](./navigator#usecargo) calls, through the `virtual:mariner-cargo` virtual module.

```ts
function resolveCargo(options: ResolveCargoOptions): Plugin

type ResolveCargoOptions = {
  projects: MarinerProject[]
  cargo?: CargoModes
  rootBase?: string
  onRun?: (run: CargoRun) => void
  // server rendering (experimental)
  rendered?: string[]
  server?: boolean
  runs?: Map<string, CargoResult>
  onWarning?: (warning: { app: string; message: string }) => void
}

type CargoMode = 'build' | 'runtime' | 'inline' | 'page'
type CargoModes = CargoMode | Record<string, CargoMode> // one mode, or one per app name
type CargoRun = { app: string; ms: number; error?: string }
type CargoResult = { data: unknown; ms: number; at: number; error?: string }
```

| Option      | What it does                                                                                                                                                                   |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `projects`  | The apps to look for `cargo.ts` files in                                                                                                                                       |
| `cargo`     | How each app's cargo is delivered: `build` (the default, also for an app a record does not name), `runtime`, `inline` or `page`. See [Cargo Modes](../guide/cargo#cargo-modes) |
| `rootBase`  | Base path the navigators are served from, for the `cargo-data.js` URL                                                                                                          |
| `onRun`     | Called after each cargo run with its app and time. A failure comes as `error` instead of a plugin warning                                                                      |
| `rendered`  | The `ssr: true` apps, whose `useCargo()` in the browser reads the cargo the page embeds first                                                                                  |
| `server`    | This is an app's server build: `useCargo()` is a call that gives the page view's value (`build` cargo: the data)                                                               |
| `runs`      | The cargo runs the builds of one app share, so its server and browser builds have the same data                                                                                |
| `onWarning` | Called for a top-level `useCargo()` of per-request cargo in a server build, instead of a plugin warning                                                                        |

### Plugin Hooks

- **`resolveId`** resolves `virtual:mariner-cargo?root=...` to an internal ID.
- **`load`** gives the cargo module, by the app's mode:
  - In dev, and with `build` cargo, it runs `cargo.ts` or `cargo.js` through Vite's module runner (`runnerImport`) and returns `export default {...data}`. The module runner resolves imports the way Vite does: extensionless and TypeScript imports work, and `import.meta.env` is set. Every file the cargo ran is watched.
  - `runtime` re-exports the default of the app's `cargo-data.js`. The cargo does not run.
  - `inline` gives `export default __MARINER_CARGO__`, the constant the build declares on the first line of `navigator.js`. The navigator file itself gets an import of the cargo module appended, so that module is in the entry chunk with the constant. The cargo does not run.
- **`configureServer`** (dev) adds a middleware that runs the cargo again on every page load. When the browser asks again for cargo data it already got, the middleware invalidates the module first. Data that Vite prepared ahead of the browser (`preTransformRequests`) is used as it is, so a page load runs the cargo once.
- **`hotUpdate`** (dev) invalidates the cargo module and reloads the page when the cargo file or any file it imports changes. The cargo then runs again with the new code.
- **`transform`** replaces `useCargo()` and `useCargo<T>()` calls with an import from the virtual module, and with `null` in an app without a cargo file (but a `page` app's, which the page gives its cargo). A hook filter skips modules without `useCargo`.

::: info
This plugin runs without `enforce` (after framework plugins like `@vitejs/plugin-vue`) so that `<script setup>` is already compiled when the transform runs.
:::

## buildAssetUrls

The base and asset URLs of a build (build only).

```ts
function buildAssetUrls(options: BuildAssetUrlsOptions): Plugin

type BuildAssetUrlsOptions = {
  base: string // where the build's output directory is served from
}
```

`base` is `/{rootBase}/{app}/` for an app and `/{rootBase}/` for a shared fleet. With `--public-url`, it starts with that origin (`https://cdn.example.com/{rootBase}/{app}/`).

Vite emits and names the assets (`[name]-[hash].[ext]`), inlines small ones as data URLs, and copies `public/` files as they are. This plugin sets `base` and Vite's `experimental.renderBuiltUrl`:

- **From JavaScript**, asset URLs are relative to the importing module: `new URL('logo-[hash].png', import.meta.url)`. A navigator runs on pages of other origins and paths, and the URL still points at its own server.
- **From CSS**, asset URLs are `base` + file. The CSS is injected into the page, where a relative URL would resolve against the page.
