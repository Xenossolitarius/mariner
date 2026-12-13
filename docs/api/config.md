# Config API

Each app has a `mariner.config.ts` next to its `package.json`. It is a Vite config with a few options of Mariner's own. `defineMarinerConfig` gives it its types:

```ts
// catalog/mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'
import vue from '@vitejs/plugin-vue'

export default defineMarinerConfig({
  mariner: 'catalog',
  plugins: [vue()],
})
```

[Configuration](../guide/configuration) is the guide. What all apps have in common goes in the [fleet config](./fleet-config).

## The Exports

All from `mariner-fe`:

| Export                                                                          | What it does                                      |
| ------------------------------------------------------------------------------- | ------------------------------------------------- |
| [`defineMarinerConfig(options)`](#definemarinerconfig)                          | Types an app's config                             |
| [`MarinerUserConfig`](#marineruserconfig)                                       | Its options                                       |
| [`defineFleetConfig(config)`](#definefleetconfig)                               | Types `fleet.config.ts`, the workspace's config   |
| [`getMarinerSetup(env)`](#getmarinersetup), [`MarinerProject`](#marinerproject) | Finds the workspace's apps, for tools of your own |
| `CARGO_MODES`                                                                   | The list of [cargo modes](#cargo)                 |

## defineMarinerConfig

```ts
function defineMarinerConfig(options: MarinerUserConfig): ReturnType<typeof defineConfig>
```

It wraps Vite's `defineConfig` and adds what [Mariner sets](#what-mariner-sets). `sail build` adds the same to each app's config itself, so a plain config object builds the same.

## MarinerUserConfig

Vite's `UserConfig` with Mariner's options.

```ts
type MarinerUserConfig = {
  mariner: string
  mountId?: string
  shared?: SharedConfig
  cargo?: CargoConfig
  ssr?: SsrConfig
} & Omit<UserConfig, 'ssr'>
```

| Option              | Type           | Default                            | What it does                                                                                                |
| ------------------- | -------------- | ---------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `mariner`           | `string`       | required                           | The app's name: its URL (`/{mariner}/navigator.js`) and its import (`navigator:{mariner}`). It is slugified |
| [`shared`](#shared) | `SharedConfig` | none                               | Dependencies loaded from one URL (`/_shared/vue@3/index.js`) instead of bundled                             |
| [`cargo`](#cargo)   | `CargoConfig`  | `sail build --cargo`, else `build` | How a build delivers the app's cargo. Wins over the flag                                                    |
| [`ssr`](#ssr)       | `SsrConfig`    | none                               | Server rendering (experimental): also build the app's server module and CSS file                            |
| `mountId`           | `string`       | none                               | Reserved for the mount element's ID. Mariner does not read it yet                                           |

Every standard Vite option (`plugins`, `build`, `css`, `resolve`, …) is accepted too, except `ssr`, whose key is Mariner's.

Options that several apps have in common can stand once, in the [fleet config's `defaults`](./fleet-config#defaults). An app's own config wins over them.

### shared

```ts
type SharedConfig = string[] | Record<string, string | boolean>
```

| Value                       | Means                                                      |
| --------------------------- | ---------------------------------------------------------- |
| `shared: ['vue', 'pinia']`  | Share these. The ranges come from the app's `package.json` |
| `shared: { vue: '^3.5.0' }` | Share it, with the range given here                        |
| `shared: { vue: false }`    | Not this one, though the fleet config's defaults share it  |

Every listed package is loaded from `/{rootBase}/_shared/{name}@{line}/…`, built once for all apps that share it. Packages not listed stay bundled. `build.rolldownOptions.external` still works for dependencies the host page provides. See [Shared Dependencies](../guide/shared-dependencies).

### cargo

```ts
cargo: {
  mode: 'inline'
} // build | runtime | inline | page
```

```ts
type CargoConfig = { mode?: CargoMode }
type CargoMode = 'build' | 'runtime' | 'inline' | 'page'
```

How `sail build` delivers the app's [cargo](../guide/cargo), the data its `cargo.ts` loads on the server and `useCargo()` reads:

| `mode`    | The cargo runs               | The app reads its data from                            |
| --------- | ---------------------------- | ------------------------------------------------------ |
| `build`   | Once, in the build           | Its code                                               |
| `runtime` | Per request, on `sail serve` | `/{rootBase}/{app}/cargo-data.js`, a module it imports |
| `inline`  | Per request, on `sail serve` | The first line of its `navigator.js`                   |
| `page`    | Never: the page gives it     | The page's embedded cargo script, else `null`          |

- **It wins over `sail build --cargo`** (`SAIL_CARGO`), which is the mode of the apps that set none (default `build`). So an app whose data must be fresh stays so in any build.
- **`page`** (experimental) needs no `cargo.ts`: the backend gives the data, in a [render call](../guide/ssr-cargo) or a script it writes.
- **`sail dev`** runs the cargo on every page load, whatever the mode. A `page` app's `cargo.ts` is sample data that builds ignore, run only for a page that embeds none. `sail dev` takes a `page` app's mode from this option only.
- **Any other value** fails the app's build (`cargo.mode must be one of build, runtime, inline, page, got "…"`), and `sail doctor` reports it.

See [Cargo Modes](../guide/cargo#cargo-modes).

### ssr

[Server rendering](../guide/server-rendering) (experimental).

```ts
ssr: true // experimental
ssr: { cache: { maxAge: 300, vary: { headers: ['accept-language'], cookies: ['region'] } } } // and keep its renders
ssr: { prerender: [{ name: 'compass', props: { id: 'compass' } }] } // and what sail build --prerender writes
ssr: { prerender: async () => (await products()).map(({ id }) => ({ name: id, props: { id } })) } // the same, asked for
```

```ts
type SsrConfig = boolean | { cache?: true | SsrCacheConfig; prerender?: SsrPrerender }
type SsrCacheConfig = { maxAge?: number; vary?: { headers?: string[]; cookies?: string[] } }
type SsrPrerender = boolean | SsrPrerenderEntry[] | (() => SsrPrerenderEntry[] | Promise<SsrPrerenderEntry[]>)
type SsrPrerenderEntry = {
  name: string
  props?: Record<string, unknown>
  url?: string
  cargo?: unknown
  id?: string
  loading?: 'eager' | 'visible' | 'idle'
}
```

**`true`**, or an object, makes `sail build` build the app's server module first: `{app}/server-[hash].mjs`, one self-contained ES module whose navigator has `render`. Its browser build then also writes its CSS as `{app}/style-[hash].css`. The manifest names both in `ssr` (`{ server, css }`, the type `AppSsr`). An `ssr` app that [imports another app](../guide/ssr-apps#an-app-importing-another) (`navigator:*`) needs that one to have `ssr` too. In `sail dev`, its [preview pages](../guide/ssr-apps#in-the-dev-preview-pages) render the app's islands on the server (`--no-ssr` turns that off).

**`cache`** lets the render service keep the app's islands' renders for their inputs ([Caching per microfrontend](../guide/ssr-caching)):

| Key      | Default | What it does                                                                                                              |
| -------- | ------- | ------------------------------------------------------------------------------------------------------------------------- |
| `maxAge` | `60`    | How long a render is kept, in seconds above 0                                                                             |
| `vary`   | none    | The request headers and cookies its renders read, by name (HTTP tokens). The `cookie` header is refused: name the cookies |

`cache: true` is both defaults. The manifest records the policy (`ssr.cache`, `SsrCachePolicy`: header names lower case, names sorted).

**`prerender`** is what `sail build --prerender` renders of the app ([Prerendering](../guide/prerendering)):

| Value      | What is rendered                                                      |
| ---------- | --------------------------------------------------------------------- |
| `true`     | The default: one render named `default`, without props                |
| `false`    | None                                                                  |
| A list     | One render per entry: `{ name, props?, url?, cargo?, id?, loading? }` |
| A function | The list it gives, async or not                                       |

It changes nothing in a build without the flag. The function is called by `--prerender`, and by `sail dev` when a page asks for one of the files. Every other command only reads that there is one.

**Any other value** fails the app's build, naming what is wrong (`ssr.cache.maxAge must be a number of seconds above 0, got 0`), and `sail doctor` reports it first. Vite's own `ssr` options are not taken here: put them in `environments.ssr`.

## defineFleetConfig

Types `fleet.config.ts`, the workspace's config. See [Fleet Config](./fleet-config).

## getMarinerSetup

Finds every app in the workspace: the directories with a `mariner.config`. For a tool of your own.

```ts
function getMarinerSetup(config: ConfigEnv): Promise<MarinerOptions>
```

```ts
import { getMarinerSetup } from 'mariner-fe'

const setup = await getMarinerSetup({ command: 'serve', mode: 'development' })
// setup.projects: an array of MarinerProject
// setup.global.fleet: the fleets, or null
```

### MarinerOptions

```ts
type MarinerOptions = {
  projects: MarinerProject[]
  global: {
    /** The fleets by name, or null without any */
    fleet: FleetConfig | null
    /** Why a fleet.config.json of fleets alone is ignored, when it is */
    fleetProblem?: string
    /** The fleet config's file (`fleet.config.ts`), when there is one */
    fleetFile?: string
  }
}
```

### MarinerProject

One app.

```ts
type MarinerProject = {
  root: string
  configFile: MarinerConfigFile | null
  mariner: string | null
  packageJson: PackageJson | null
  navigator?: string
  isJs: boolean
  isValid: boolean
}
```

| Field         | Type                        | What it is                                                                                  |
| ------------- | --------------------------- | ------------------------------------------------------------------------------------------- |
| `root`        | `string`                    | Absolute path to the app's directory                                                        |
| `configFile`  | `MarinerConfigFile \| null` | Its parsed `mariner.config`: `{ path, config, dependencies, own? }`                         |
| `mariner`     | `string \| null`            | Its slugified name: the config's `mariner`, else the `package.json` name, else `mariner-fe` |
| `packageJson` | `PackageJson \| null`       | Its `package.json`                                                                          |
| `navigator`   | `string \| undefined`       | Its navigator's file name (`navigator.ts` or `navigator.js`)                                |
| `isJs`        | `boolean`                   | `true` if the navigator is `.js` (not TypeScript)                                           |
| `isValid`     | `boolean`                   | `true` if a navigator file exists                                                           |

## Types

Exported from `mariner-fe`, types only: `MarinerUserConfig`, `SharedConfig`, `CargoConfig`, `CargoMode`, `SsrConfig`, `SsrCacheConfig`, `SsrCachePolicy`, `SsrPrerender`, `SsrPrerenderEntry`, `AppSsr`, `MarinerOptions`, `MarinerProject`, `MarinerConfigFile`, `FleetConfig`, and the [fleet config's](./fleet-config#definefleetconfig).

## Advanced

### What Mariner Sets

These are applied to every app's build, and an app cannot override them:

- `build.manifest: true`
- `build.modulePreload.polyfill: false`
- `build.rolldownOptions.input: 'navigator'`
- `build.rolldownOptions.preserveEntrySignatures: 'exports-only'`

Your options are deep-merged with them (`defu`). Everything else is yours.
