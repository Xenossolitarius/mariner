# Plugins API

Imported from `mariner-fe/plugins`. These are Vite plugins used internally by Mariner's dev server and build system. You typically don't need to use them directly unless building custom tooling.

## resolveVirtualNavigators

Resolves `navigator:appname` virtual module imports.

```ts
function resolveVirtualNavigators(options: ResolveVirtualNavigatorsOptions): Plugin

type ResolveVirtualNavigatorsOptions = {
  navigators: string[] // every app `navigator:<name>` may name
  rootBase?: string // base path the navigators are served from
}
```

- **Dev**: Resolves `navigator:<name>` to the external full URL `{server.origin}/{rootBase}/<name>/navigator.js`. Vite's import analysis keeps a full URL as it is, whatever the importing server's own base. Throws when `server.origin` is not set (Mariner's dev server sets it).
- **Build**: Resolves `navigator:<name>` to the external `/{rootBase}/<name>/navigator.js`.

Its `resolveId` hook has a Rolldown hook filter, so other imports never reach it.

## resolveVirtualNavigatorsFleet

Variant for a shared fleet (one Vite server or build for several apps).

```ts
function resolveVirtualNavigatorsFleet(options: ResolveVirtualNavigatorsFleetOptions): Plugin

type ResolveVirtualNavigatorsFleetOptions = ResolveVirtualNavigatorsOptions & {
  fleet: MarinerProject[] // the fleet's apps
}
```

- Same-fleet navigators: resolved to actual file paths (bundled together)
- Other navigators: external at `/{rootBase}/<name>/navigator.js`, as with `resolveVirtualNavigators`

## resolveCargo

Resolves `useCargo()` calls via the `virtual:mariner-cargo` virtual module.

```ts
function resolveCargo(options: ResolveCargoOptions): Plugin
```

### ResolveCargoOptions

```ts
type ResolveCargoOptions = {
  projects: MarinerProject[]
  cargo?: CargoModes
  rootBase?: string
  onRun?: (run: CargoRun) => void
}

type CargoMode = 'build' | 'runtime' | 'inline' | 'page'
type CargoModes = CargoMode | Record<string, CargoMode> // one mode, or one per app name
type CargoRun = { app: string; ms: number; error?: string }
```

| Field      | Type                      | Description                                                                                                                                                            |
| ---------- | ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `projects` | `MarinerProject[]`        | Projects to scan for `cargo.ts` files                                                                                                                                  |
| `cargo`    | `CargoModes`              | How each app's cargo is delivered: `build` (the default, also for an app a record does not name), `runtime` or `inline`. See [Cargo Modes](../guide/cargo#cargo-modes) |
| `rootBase` | `string`                  | Base path the navigators are served from, for the `cargo-data.js` URL                                                                                                  |
| `onRun`    | `(run: CargoRun) => void` | Called after each cargo run with its app and time; a failure comes as `error` instead of a plugin warning                                                              |

### Plugin hooks

- **`resolveId`**: Resolves `virtual:mariner-cargo?root=...` to an internal ID.
- **`load`**: Runs `cargo.ts`/`cargo.js` through Vite's module runner (`runnerImport`) and returns `export default {...data}` (dev, and `build` cargo). `runtime`: it re-exports the default of the app's `cargo-data.js` instead; `inline`: `export default __MARINER_CARGO__`, the constant the build declares on the first line of `navigator.js` (the navigator file itself gets an import of the cargo module appended, so that module is in the entry chunk with the constant). Neither runs the cargo.
  - The module runner resolves imports the way Vite does: extensionless and TypeScript imports work, and `import.meta.env` is set.
  - Every file the cargo ran is watched.
- **`configureServer`** (dev): Adds a middleware that runs the cargo again on every page load.
  - When the browser asks again for cargo data it already got, the middleware invalidates the module first.
  - Data that Vite prepared ahead of the browser (`preTransformRequests`) is used as it is, so a page load runs the cargo once.
- **`hotUpdate`** (dev): When the cargo file or any file it imports changes, invalidates the cargo module and reloads the page. The cargo then runs again with the new code.
- **`transform`**: Replaces `useCargo()` / `useCargo<T>()` calls with an import from the virtual module, and with `null` in an app without a cargo file (but a `page` app's, which the page gives its cargo). A hook filter skips modules without `useCargo`.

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
