# Fleets

A **fleet** is a group of apps you run and build together. You give the group a name in `fleet.config.ts`, next to your workspace's `package.json`:

```ts
// fleet.config.ts
import { defineFleetConfig } from 'mariner-fe'

export default defineFleetConfig({
  fleets: {
    shop: ['header', 'catalog', 'orders'],
  },
})
```

Then you use the name instead of typing the apps:

```bash
sail dev --fleet shop
sail build --fleet shop
```

The names in the list are the apps' own, the `mariner` field of each [`mariner.config`](./configuration). [`sail create`](../api/cli/create) can add the app it makes to a fleet.

The same file can configure your whole workspace, so you need not repeat yourself in every app.

## Configure the Whole Workspace

Put here what you would otherwise repeat in every app, or type on every command line:

```ts
// fleet.config.ts
import vue from '@vitejs/plugin-vue'
import { defineFleetConfig } from 'mariner-fe'

export default defineFleetConfig({
  rootBase: 'mfe', // every command: /mfe/catalog/navigator.js

  fleets: {
    shop: { apps: ['header', 'catalog', 'orders'], mode: 'shared' },
    docs: ['help'],
  },

  // what every app gets
  defaults: {
    shared: ['vue'],
    plugins: () => [vue()],
  },

  // the commands' options
  dev: { fleet: 'shop', port: 3100 },
  build: { all: true, fleet: 'shop' },
})
```

Now plain `sail dev` runs the `shop` fleet on port 3100, and plain `sail build` builds every app, the `shop` fleet's together.

- **A flag wins** for one run (`sail dev --port 4000`), then a `SAIL_*` variable, then this file, then Mariner's default.
- **An app's own `mariner.config` wins** over the `defaults`.
- **A wrong key stops the command** and the message names it: `"dev.prot" is no setting, did you mean port?`
- **`sail doctor`** lists every setting in effect and where it comes from.

The [Fleet Config reference](../api/fleet-config) has every key.

## Isolated or Shared?

By default each app of a fleet is **isolated**: it has its own Vite and its own dependencies. You can put a fleet in **shared** mode instead, where all its apps go through one Vite:

<Fleets />

```ts
fleets: {
  shop: { apps: ['header', 'catalog', 'orders'], mode: 'shared' },
}
```

| Choose **isolated** when                                   | Choose **shared** when                                       |
| ---------------------------------------------------------- | ------------------------------------------------------------ |
| The apps use different frameworks                          | They use one framework, and share a component or CSS library |
| They need different versions of a package                  | They can agree on one version of everything                  |
| Different teams deploy them on their own                   | One team owns and deploys them together                      |
| An app that breaks must not stop the others in development | You want a faster start of `sail dev` and smaller builds     |

Not sure? Stay with isolated. To load a big library only once, you need no shared fleet: [share that package](./shared-dependencies) alone.

::: warning
All apps of a shared fleet must work with one Vite configuration. When one needs a plugin that conflicts with another app's, keep it isolated.
:::

An app can be in several fleets, for example in an isolated one for its own tests and in a shared one with the others.

## Choose What to Run

| You want to run                                | Command                              |
| ---------------------------------------------- | ------------------------------------ |
| One fleet                                      | `sail dev --fleet shop`              |
| One app, or a few                              | `sail dev -n catalog,orders`         |
| Every app, each on its own                     | `sail dev --all`                     |
| One fleet in its mode, and every other app too | `sail dev --all --fleet shop`        |
| The same fleet every time, without a flag      | `dev: { fleet: 'shop' }` in the file |

`--navigator` is the long form of `-n`, which you can also repeat: `-n catalog -n orders`. These flags leave the fleets aside: each app runs isolated. `--all` alone does so too, whatever mode a fleet has.

Without a flag, in a terminal, `sail` asks for the fleet and the apps, and then prints the command that does the same: `↳ next time: sail dev -f shop`. Without a terminal it never asks: pass a flag, or `--yes` to take the last selection. See [Navigator Selection](../api/cli/#navigator-selection).

A fleet that lists an app the workspace does not have is reported, with the closest app name.

## Build a Fleet

The same flags work for builds:

```bash
sail build --fleet shop
sail build --all
```

An isolated fleet's apps are built in parallel, each on its own. A shared fleet is one build, with the code its apps share in common files.

### Several Shared Fleets

One command builds one fleet in `shared` mode. Build several one after the other, into the same directory:

```bash
sail build --fleet shop
sail build --fleet account
```

Each build adds its apps and leaves the others' files in place. So the directory holds both fleets, and their apps can import each other.

## Advanced

### In JSON

`fleet.config.json` takes the same keys, except `plugins` and other functions:

```json
{
  "$schema": "./node_modules/mariner-fe/dist/fleet.schema.json",
  "fleets": {
    "shop": { "apps": ["header", "catalog", "orders"], "mode": "shared" },
    "docs": ["help"]
  },
  "dev": { "fleet": "shop" }
}
```

A JSON file with nothing but fleets may leave out the `"fleets"` key around them: `{ "docs": ["help"] }`.

### Modes

What each mode does in `sail dev` and in a build.

#### Isolated Mode

Each app has a Vite dev server of its own, so apps can use different versions of the same package.

| In `sail dev`                                                                      | In a build                                                                |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| One Vite server per app, mounted at `/{app}/`                                      | Apps are built in parallel, by a pool of workers                          |
| Each with its own dependency pre-bundling and its own hot-update connection (port) | Each app is complete in `dist/{app}/`, with no chunks shared between apps |
| One app that crashes its server does not affect the others                         | Imports of other apps stay external URLs (`/{app}/navigator.js`)          |
| Each app uses the whole of its own `mariner.config.ts`                             |                                                                           |

#### Shared Mode

All apps of the fleet go through one Vite.

| In `sail dev`                                                                                              | In a build                                                                             |
| ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| One Vite server: it starts faster, uses less memory and pre-bundles common packages once                   | One build with an entry per app                                                        |
| Apps are served at `/{app}/navigator.js`, the same URL as an isolated app and a build                      | Code the apps share is extracted into `chunks/`, so the output is smaller              |
| The fleet's Vite itself (`@vite/client`, pre-bundled packages, source files) is at `/_fleet/{fleet-name}/` | Imports between the fleet's apps are bundled, imports of other apps stay external      |
| Plugins of all apps are merged (one per plugin name), PostCSS and Tailwind are set up once                 | Each app brings its own styles and those of the code it shares, wherever it is mounted |
| One hot-update connection                                                                                  | A stylesheet that several apps import is added to the page once                        |

A shared build looks like this:

```
dist/
  app1/
    navigator.js         # references shared chunks
  shared/
    navigator.js
  tailwind-vue/
    navigator.js
  chunks/
    vue-DkE3x9f2.js      # shared Vue code
    pinia-Bx7mK1a3.js    # shared Pinia code
```

### Which Config Options Apply

One Vite serves and builds every app of a shared fleet. It takes its options from two places:

**From the fleet's `defaults`** (and the workspace's), every Vite option that should hold for the whole fleet, such as `define` or `css`:

```ts
fleets: {
  shop: {
    apps: ['cart', 'catalog'],
    mode: 'shared',
    defaults: {
      define: { __CURRENCY__: '"EUR"' },
      css: { preprocessorOptions: { scss: { additionalData: '$brand: #0a66c2;' } } },
    },
  },
}
```

**From each app's `mariner.config`**, only these:

- `plugins`, merged (one per plugin name)
- `resolve.alias` and `resolve.tsconfigPaths`
- `build.rolldownOptions.external`, merged (names and patterns; a function is ignored)
- Mariner's own: `shared`, `cargo` and `ssr`

A PostCSS config file in an app's folder is found too, one for the fleet.

Any other option in an app's own config has no effect in a shared fleet, and `sail doctor` names it. Move it to the fleet's `defaults`, or keep an app that needs its own value in an isolated fleet.

**Path aliases** follow the app that imports. When two apps each have their own `@`, `@/utils` is `app1/src/utils` in app1's files and `app2/src/utils` in app2's, in scripts and in stylesheets. An alias that only one app has, or that all of them set the same way, works in every file of the fleet. Files outside the apps, such as a folder they all import from, get only those.

`resolve.tsconfigPaths` is on for the whole fleet when one app turns it on. Each file uses the `paths` of its nearest `tsconfig.json`.

### Imports Between Apps of a Fleet

An app imports another one as [`navigator:{app}`](./virtual-modules). Between apps of one shared fleet the import is a file, bundled with the rest, and needs no request of its own. Everywhere else it is the other app's URL:

| The importing app is in | The other app is in    | The import becomes               |
| ----------------------- | ---------------------- | -------------------------------- |
| a shared fleet          | the same fleet         | the app's file, bundled together |
| a shared fleet          | another fleet, or none | its URL (`/app3/navigator.js`)   |
| an isolated fleet       | any fleet, or none     | its URL (`/app1/navigator.js`)   |
