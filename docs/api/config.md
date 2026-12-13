# Config API

Imported from `mariner-fe`.

## defineMarinerConfig

Wraps Vite's `defineConfig` with Mariner-specific defaults.

```ts
import { defineMarinerConfig } from 'mariner-fe'

export default defineMarinerConfig({
  mariner: 'my-app',
  plugins: [vue()],
})
```

### Signature

```ts
function defineMarinerConfig(options: MarinerUserConfig): ReturnType<typeof defineConfig>
```

### Mariner Defaults

These are applied automatically and cannot be overridden. `sail build` applies them to each app's config itself, so a plain config object builds the same:

- `build.manifest: true`
- `build.modulePreload.polyfill: false`
- `build.rolldownOptions.input: 'navigator'`
- `build.rolldownOptions.preserveEntrySignatures: 'exports-only'`

User options are deep-merged using `defu` (user values take precedence for non-default fields).

Options that several apps have in common can stand once, in the [fleet config's `defaults`](./fleet-config#defaults). An app's own config wins over them.

## MarinerUserConfig

Extends Vite's `UserConfig` with Mariner-specific fields.

```ts
type MarinerUserConfig = {
  /** App name — used for routing (/{mariner}/navigator.js) */
  mariner: string
  /** Override the default mount target ID */
  mountId?: string
  /** Dependencies loaded from one URL (/_shared/vue@3/index.js) instead of bundled */
  shared?: SharedConfig
  /** How sail build delivers the app's cargo; wins over sail build --cargo */
  cargo?: CargoConfig
  /** Server rendering (experimental): sail build also writes the app's server module and CSS file */
  ssr?: SsrConfig
} & Omit<UserConfig, 'ssr'>

type SharedConfig = string[] | Record<string, string | boolean>
type CargoConfig = { mode?: CargoMode }
type CargoMode = 'build' | 'runtime' | 'inline' | 'page'
type SsrConfig = boolean | { cache?: true | SsrCacheConfig }
type SsrCacheConfig = { maxAge?: number; vary?: { headers?: string[]; cookies?: string[] } }
```

| Field     | Type           | Required | Description                                                                                    |
| --------- | -------------- | -------- | ---------------------------------------------------------------------------------------------- |
| `mariner` | `string`       | Yes      | App name, used for URL routing. Will be slugified.                                             |
| `mountId` | `string`       | No       | Reserved for the mount element ID; not read by Mariner yet.                                    |
| `shared`  | `SharedConfig` | No       | Dependencies to load from `/_shared/` instead of bundling. Default: none.                      |
| `cargo`   | `CargoConfig`  | No       | `{ mode }`: how a build delivers the app's cargo. Default: `sail build --cargo`, else `build`. |
| `ssr`     | `SsrConfig`    | No       | Server rendering (experimental): also build the app's server module and CSS file.              |

### shared

```ts
shared: ['vue', 'pinia'] // ranges from the app's package.json
shared: {
  vue: '^3.5.0'
} // ranges given here
shared: {
  vue: false
} // not this one, though the fleet config's defaults share it
```

Every listed package is loaded from `/{rootBase}/_shared/{name}@{line}/…`, built once for all apps that share it. Packages not listed stay bundled. `build.rolldownOptions.external` still works for dependencies the host page provides. `SharedConfig` is exported from `mariner-fe` as a type. See [Shared Dependencies](../guide/shared-dependencies).

### cargo

```ts
cargo: {
  mode: 'inline'
} // build | runtime | inline | page
```

How `sail build` delivers the app's [cargo](../guide/cargo) (`cargo.ts`, read with `useCargo()`):

| `mode`    | The cargo runs               | The app reads its data from                            |
| --------- | ---------------------------- | ------------------------------------------------------ |
| `build`   | Once, in the build           | Its code                                               |
| `runtime` | Per request, on `sail serve` | `/{rootBase}/{app}/cargo-data.js`, a module it imports |
| `inline`  | Per request, on `sail serve` | The first line of its `navigator.js`                   |
| `page`    | Never: the page gives it     | The page's embedded cargo script, else `null`          |

Set, it wins over `sail build --cargo` (`SAIL_CARGO`), which is the mode of the apps that set none (default `build`): an app whose data must be fresh stays so in any build. `sail dev` runs the cargo on every page load whatever the mode (a `page` app's `cargo.ts`, sample data that builds ignore, only for a page that embeds none; `sail dev` takes a `page` app's mode from this option only). `page` (experimental) needs no `cargo.ts`: the backend gives the data, in a [render call](../guide/ssr-cargo) or a script it writes. Any other value fails the app's build (`cargo.mode must be one of build, runtime, inline, page, got "…"`), and `sail doctor` reports it. `CargoConfig` and `CargoMode` are exported from `mariner-fe` as types, `CARGO_MODES` as the list. See [Cargo Modes](../guide/cargo#cargo-modes).

### ssr

```ts
ssr: true // experimental
ssr: { cache: { maxAge: 300, vary: { headers: ['accept-language'], cookies: ['region'] } } } // and keep its renders
ssr: { prerender: [{ name: 'compass', props: { id: 'compass' } }] } // and what sail build --prerender writes
ssr: { prerender: async () => (await products()).map(({ id }) => ({ name: id, props: { id } })) } // the same, asked for
```

[Server rendering](../guide/server-rendering) (experimental): `sail build` builds the app's server module first, `{app}/server-[hash].mjs` (one self-contained ES module whose navigator has `render`), then its browser build, which also writes its CSS as `{app}/style-[hash].css`; the manifest names both in `ssr` (`{ server, css }`, the type `AppSsr` from `mariner-fe`). An `ssr` app that [imports another app](../guide/ssr-apps#an-app-importing-another) (`navigator:*`) needs that one to have `ssr` too. `{ cache }` does the same and lets the render service keep the app's islands' renders for their inputs ([Caching per microfrontend](../guide/ssr-caching)): `maxAge` in seconds above 0 (default 60), `vary` the request headers and cookies its renders read (HTTP token names; the `cookie` header is refused: name the cookies), `cache: true` both defaults; the manifest records the policy (`ssr.cache`, header names lower case, names sorted). Any other value fails the app's build, naming what is wrong (`ssr.cache.maxAge must be a number of seconds above 0, got 0`), and `sail doctor` reports it first; `SsrConfig`, `SsrCacheConfig`, `SsrCachePolicy`, `SsrPrerender` and `SsrPrerenderEntry` are exported from `mariner-fe` as types. Vite's own `ssr` options are not taken here (the key is Mariner's): put them in `environments.ssr`. In `sail dev` its [preview pages](../guide/ssr-apps#in-the-dev-preview-pages) render the app's islands on the server (`--no-ssr` turns that off).

`prerender` is what `sail build --prerender` renders of the app ([Prerendering](../guide/prerendering)): a list of `{ name, props?, url?, cargo?, id?, loading? }`, a function that gives the list (async or not), `true` (the default: one render named `default`, without props) or `false` (none). It changes nothing in a build without the flag. The function is called by `--prerender`, and by `sail dev` when a page asks for one of the files; every other command only reads that there is one.

All standard Vite config fields (`plugins`, `build`, `css`, `resolve`, etc.) are also accepted, except `ssr` (above).

## MarinerProject

Represents a discovered microfrontend project.

```ts
type MarinerProject = {
  root: string
  configFile: MarinerConfigFile | null
  mariner: string | null
  packageJson: any | null
  navigator?: string
  isJs: boolean
  isValid: boolean
}
```

| Field        | Type                        | Description                                           |
| ------------ | --------------------------- | ----------------------------------------------------- |
| `root`       | `string`                    | Absolute path to the project directory                |
| `configFile` | `MarinerConfigFile \| null` | Parsed mariner.config file                            |
| `mariner`    | `string \| null`            | Slugified app name                                    |
| `navigator`  | `string \| undefined`       | Navigator filename (`navigator.ts` or `navigator.js`) |
| `isJs`       | `boolean`                   | `true` if navigator is `.js` (not TypeScript)         |
| `isValid`    | `boolean`                   | `true` if a navigator file exists                     |

## getMarinerSetup

Discovers all microfrontend projects in the workspace.

```ts
import { getMarinerSetup } from 'mariner-fe'

const setup = await getMarinerSetup({ command: 'serve', mode: 'development' })
// setup.projects — array of MarinerProject
// setup.global.fleet — fleet config or null
```

### Signature

```ts
function getMarinerSetup(config: ConfigEnv): Promise<MarinerOptions>
```

### MarinerOptions

```ts
type MarinerOptions = {
  projects: MarinerProject[]
  global: {
    /** The fleets by name, or null without any */
    fleet: FleetConfig | null | false
    /** The fleet config's file (`fleet.config.ts`), when there is one */
    fleetFile?: string
  }
}
```

## defineFleetConfig

Types `fleet.config.ts`, the workspace's config. See [Fleet Config](./fleet-config).
