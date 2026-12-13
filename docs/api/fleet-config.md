# Fleet Config

`fleet.config.ts` configures the whole workspace in one place: the [fleets](../guide/fleets) (groups of apps you run and build together), what every app has in common, and the options of `sail dev`, `sail build` and `sail serve`. Every key is optional, and so is the file.

```ts
// fleet.config.ts, in the directory sail runs from
import { defineFleetConfig } from 'mariner-fe'

export default defineFleetConfig({
  rootBase: 'mfe',

  fleets: {
    shop: { apps: ['cart', 'catalog'], mode: 'shared' },
    docs: ['help'],
  },

  defaults: {
    shared: ['vue'],
  },

  dev: { fleet: 'shop', port: 3100 },
  build: { all: true, cargo: 'runtime' },
  serve: { workers: 'auto' },
})
```

With this file, `sail dev` runs the `shop` fleet on port 3100, `sail build` builds every app, and everyone who clones the repository gets the same.

## The Keys

These stand at the top of the file, for every command that has the option.

| Key                     | Type                                          | Default  | What it is                                                                                             |
| ----------------------- | --------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------ |
| [`fleets`](#fleets)     | `Record<string, string[] \| FleetDefinition>` | none     | The fleets by name                                                                                     |
| [`defaults`](#defaults) | `FleetAppDefaults`                            | none     | What every app gets unless its own config says otherwise                                               |
| [`dev`](#dev)           | `FleetDevSettings`                            | none     | `sail dev`'s options                                                                                   |
| [`build`](#build)       | `FleetBuildSettings`                          | none     | `sail build`'s options                                                                                 |
| [`serve`](#serve)       | `FleetServeSettings`                          | none     | `sail serve`'s options                                                                                 |
| `rootBase`              | `string`                                      | `''`     | The path the apps are served under: `mfe` gives `/mfe/app1/navigator.js` (`--rootBase`)                |
| `dist`                  | `string`                                      | `'dist'` | The directory `sail build` writes and the other commands read (`--dist`)                               |
| `publicUrl`             | `string`                                      | none     | The origin the built files are served from, such as a CDN (`--public-url`)                             |
| `prerenderBase`         | `string`                                      | none     | The path of the pages that include the [prerendered files](../guide/prerendering) (`--prerender-base`) |
| `threads`               | `number`                                      | by cores | Parallel threads of `sail build` and `sail generate` (`--threads`)                                     |
| `$schema`               | `string`                                      | none     | In a [JSON file](#the-file), the schema for your editor                                                |

`sail link`, `map`, `check`, `releases`, `rollback`, `promote` and `generate` take the keys they have an option for too: `rootBase` and `dist`, so they find the build without flags. `sail doctor` also checks `dev`'s port.

## fleets

Each key is a fleet's name. Its value is a list of apps, or an object:

```ts
fleets: {
  docs: ['help', 'search'], // each app on its own
  shop: {
    apps: ['cart', 'catalog'],
    mode: 'shared',
    defaults: { define: { __SHOP__: '"berlin"' } },
  },
}
```

| Key        | Type                     | Default      | What it is                                                                                                  |
| ---------- | ------------------------ | ------------ | ----------------------------------------------------------------------------------------------------------- |
| `apps`     | `string[]`               | required     | The apps' names, as their `mariner.config` gives them                                                       |
| `mode`     | `'isolated' \| 'shared'` | `'isolated'` | `isolated`: each app has its own Vite. `shared`: one Vite for the fleet. See [Modes](../guide/fleets#modes) |
| `defaults` | `FleetAppDefaults`       | none         | What this fleet's apps get, over the workspace's `defaults`                                                 |

## defaults

What apps get without repeating it in each `mariner.config`: Mariner's own options and Vite's.

```ts
import vue from '@vitejs/plugin-vue'

export default defineFleetConfig({
  defaults: {
    shared: ['vue', 'pinia'],
    cargo: { mode: 'runtime' },
    plugins: () => [vue()],
    define: { __COMPANY__: '"Acme"' },
  },
})
```

An app gets the workspace's `defaults`, then those of its fleet over them, then its own config over both. Values are joined as Vite joins configs: objects key by key, lists one after the other. Mariner's options and plugins have rules of their own:

| Key       | What an app's own config does                                                                                                 |
| --------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `shared`  | Adds its packages. Its range wins over the one here. `shared: { vue: false }` leaves `vue` out, so the app bundles it         |
| `cargo`   | Its `mode` wins                                                                                                               |
| `ssr`     | `true` keeps the options given here (`cache`, `prerender`), an object is joined with them, `false` turns server rendering off |
| `plugins` | Its plugins come after the ones here. One with the same name replaces it                                                      |

Any other Vite option may be here too: `define`, `css`, `resolve`, `build.sourcemap`, `build.target`, and so on. `mariner` and `mountId` are each app's own.

::: tip `plugins` is a function
A Vite plugin belongs to the one Vite it was made for, and each app has its own. So `plugins` is a function that makes them, called once for each app: `plugins: () => [vue()]`. A JSON file cannot have it.
:::

An app in several fleets, or in a shared one: [Whose Defaults an App Gets](#whose-defaults-an-app-gets).

## dev

`sail dev`'s options. Each does what its flag does, described in the [CLI reference](./cli/dev).

| Key               | Type                                              | Flag                 |
| ----------------- | ------------------------------------------------- | -------------------- |
| `fleet`           | `string`                                          | `--fleet`            |
| `all`             | `boolean`                                         | `--all`              |
| `mode`            | `string`                                          | `--mode`             |
| `rootBase`        | `string`, when dev's differs from the workspace's | `--rootBase`         |
| `port`            | `number`                                          | `--port`             |
| `hostname`        | `string`                                          | `--hostname`         |
| `origin`          | `string`                                          | `--origin`           |
| `https`           | `boolean`                                         | `--https`            |
| `open`            | `boolean \| string`                               | `--open`             |
| `types`           | `boolean`                                         | `--no-types`         |
| `ssr`             | `boolean`                                         | `--no-ssr`           |
| `debug`           | `boolean`                                         | `--debug`            |
| `proxy`           | `string`                                          | `--proxy`            |
| `proxyMode`       | `'buffered' \| 'in-order' \| 'any-order'`         | `--proxy-mode`       |
| `proxyBase`       | `string`                                          | `--proxy-base`       |
| `islandRedirects` | `boolean`                                         | `--island-redirects` |
| `islandActions`   | `boolean`                                         | `--island-actions`   |
| `socket`          | `string`                                          | `--socket`           |
| `socketMode`      | `string`, such as `'660'`                         | `--socket-mode`      |
| `socketBuffer`    | `string \| number \| false`                       | `--socket-buffer`    |

<kbd>r</kbd> in `sail dev` reads the file again: new fleets and defaults apply at once. For a new port or another option of the server itself, it says so and you start `sail dev` again.

## build

`sail build`'s options, described in the [CLI reference](./cli/build).

| Key         | Type                                         | Flag                        |
| ----------- | -------------------------------------------- | --------------------------- |
| `fleet`     | `string`                                     | `--fleet`                   |
| `all`       | `boolean`                                    | `--all`                     |
| `mode`      | `string`                                     | `--mode`                    |
| `cargo`     | `'build' \| 'runtime' \| 'inline' \| 'page'` | `--cargo`                   |
| `importMap` | `boolean`                                    | `--import-map`              |
| `overrides` | `boolean`                                    | `--overrides`               |
| `overlay`   | `boolean`                                    | `--overlay`                 |
| `types`     | `boolean`                                    | `--types`                   |
| `prerender` | `boolean`                                    | `--prerender`               |
| `release`   | `string`, or `false` to record none          | `--release`, `--no-release` |
| `promote`   | `boolean`                                    | `--no-promote`              |

`all: true` builds each app on its own, whatever its fleet's mode. With `fleet` too, that fleet is built in its mode and every other app on its own. The same holds for `dev`.

`build.cargo` is the mode of the apps that set none. `defaults.cargo` gives the apps one, so it wins over `build.cargo` and `--cargo`.

## serve

`sail serve`'s options, described in the [CLI reference](./cli/serve).

| Key               | Type                                      | Flag                 |
| ----------------- | ----------------------------------------- | -------------------- |
| `port`            | `number`                                  | `--port`             |
| `hostname`        | `string`                                  | `--hostname`         |
| `preview`         | `boolean`                                 | `--preview`          |
| `overrides`       | `boolean`                                 | `--overrides`        |
| `releaseIndex`    | `boolean`                                 | `--release-index`    |
| `workers`         | `number \| 'auto'`                        | `--workers`          |
| `warm`            | `'none' \| 'modules' \| 'render'`         | `--warm`             |
| `render`          | `boolean`                                 | `--render`           |
| `renderOrigin`    | `string`                                  | `--render-origin`    |
| `renderTimeout`   | `number`, in milliseconds                 | `--render-timeout`   |
| `renderThreads`   | `number`                                  | `--render-threads`   |
| `renderCache`     | `string \| number \| false`               | `--render-cache`     |
| `cacheStore`      | `string`                                  | `--cache-store`      |
| `proxy`           | `string`                                  | `--proxy`            |
| `proxyMode`       | `'buffered' \| 'in-order' \| 'any-order'` | `--proxy-mode`       |
| `proxyBase`       | `string`                                  | `--proxy-base`       |
| `proxyCache`      | `string \| number \| false`               | `--proxy-cache`      |
| `islandRedirects` | `boolean`                                 | `--island-redirects` |
| `islandActions`   | `boolean`                                 | `--island-actions`   |
| `socket`          | `string`                                  | `--socket`           |
| `socketMode`      | `string`, such as `'660'`                 | `--socket-mode`      |
| `socketBuffer`    | `string \| number \| false`               | `--socket-buffer`    |

A cache store's URL may hold a password (`redis://user:password@host`). Keep such a one in `SAIL_CACHE_STORE`.

## The File

| File                | For                                                                     |
| ------------------- | ----------------------------------------------------------------------- |
| `fleet.config.ts`   | Everything on this page, typed. It may import other files and run code  |
| `fleet.config.js`   | The same, in JavaScript                                                 |
| `fleet.config.json` | Everything but `plugins` and other functions, with a schema to check it |

Keep one of them: two at once is an error.

A JSON file names its schema, so your editor completes and checks the keys:

```json
{
  "$schema": "./node_modules/mariner-fe/dist/fleet.schema.json",
  "rootBase": "mfe",
  "fleets": { "shop": { "apps": ["cart", "catalog"], "mode": "shared" } },
  "dev": { "port": 3100 }
}
```

A JSON file that holds [only fleets](#only-fleets), the shape before these settings existed, still works.

**Secrets never go in the file.** `SAIL_RENDER_SECRET` and `SAIL_OVERRIDE_SECRET` stay in the environment.

## Which Value Wins

For a command's option, the first of these that gives a value:

1. The flag: `sail dev --port 4000`
2. Its [environment variable](./cli/#environment-variables): `SAIL_PORT=4000`
3. The fleet config: `dev: { port: 3100 }`
4. Mariner's default: 3000

For an app's option, its own `mariner.config` wins over the [defaults](#defaults) here.

`sail doctor` lists every setting in effect and where it comes from. For the file at the top of this page, with `SAIL_PORT=4000` set:

```
ok    Settings: 5 from fleet.config.ts, 1 from the environment (a flag wins over both)
      rootBase: mfe
      dev.fleet: shop
      dev.port: 4000 (SAIL_PORT; the file says 3100)
      build.all: true
      build.cargo: runtime
      serve.workers: auto
      defaults of every app: shared
```

## defineFleetConfig

```ts
function defineFleetConfig(config: FleetUserConfig): FleetUserConfig
```

Returns the config as it is, for its types. `FleetUserConfig`, `FleetDefinition`, `FleetAppDefaults`, `FleetDevSettings`, `FleetBuildSettings` and `FleetServeSettings` are exported from `mariner-fe` as types.

## Advanced

### For One Run

Any flag turns a setting on or off for one run, the opposite of a setting too:

- `--no-import-map` when the file says `importMap: true`;
- `--types` when it says `types: false`;
- `--no-proxy`, `--no-socket`, `--no-open`, `--no-cache-store` and `--no-public-url` where the file gives a value.

Apps named on the command line (`-n`, `--fleet`, `--all`) or by `SAIL_FLEET` replace the file's whole selection.

### Mistakes

A wrong key or value stops the command before it does anything, and the message names the key:

```
Error: fleet.config.ts: "dev.prot" is no setting, did you mean port?
Error: fleet.config.ts: "build.dist" goes at the top of the file
```

`sail doctor` runs all the same and lists the mistake with whatever else it finds.

### Whose Defaults an App Gets

**An app in several fleets** takes the defaults of the first fleet in the file that lists it and has any, whichever fleet you run. An app's build never depends on the command that built it. `sail doctor` names an app whose second fleet has defaults too.

**A shared fleet** has one Vite for all its apps, so only its defaults can set an option such as `define` or `css.preprocessorOptions`. See [Which Config Options Apply](../guide/fleets#which-config-options-apply).

### Only Fleets

A `fleet.config.json` may hold the fleets alone, at the top of the file. Each is a list, or an object with both `apps` and `mode`:

```json
{
  "docs": ["help", "search"],
  "shop": { "apps": ["cart", "catalog"], "mode": "shared" }
}
```

Such a file sets nothing else, and one with a mistake is ignored with a warning instead of stopping the command. To add settings, move the fleets under `"fleets"`.

### On a Server Without Vite

On a server that only runs `sail serve`, without Vite installed, a `fleet.config.ts` is read by Node itself. Keep it to TypeScript that Node can strip (types only), and have what it imports installed there.
