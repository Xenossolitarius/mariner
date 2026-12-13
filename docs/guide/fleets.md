# Fleets

A **fleet** is a group of apps you run and build together. Fleets live in `fleet.config.ts`, next to your workspace's `package.json`, and the same file holds whatever the whole workspace has in common.

## Your First Fleet

```ts
// fleet.config.ts
import { defineFleetConfig } from 'mariner-fe'

export default defineFleetConfig({
  fleets: {
    shop: ['cart', 'catalog'],
  },
})
```

The names are the apps' own, the `mariner` field of each [`mariner.config`](./configuration). Then run the fleet by its name:

```bash
sail dev --fleet shop
sail build --fleet shop
```

`sail create` can add the app it makes to a fleet, or start a new one.

## Configure the Whole Workspace

The same file sets what you would otherwise repeat in every app or type on every command line:

```ts
// fleet.config.ts
import vue from '@vitejs/plugin-vue'
import { defineFleetConfig } from 'mariner-fe'

export default defineFleetConfig({
  rootBase: 'mfe', // every command: /mfe/cart/navigator.js

  fleets: {
    shop: { apps: ['cart', 'catalog'], mode: 'shared' },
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

### In JSON

`fleet.config.json` takes the same keys, except `plugins` and other functions:

```json
{
  "$schema": "./node_modules/mariner-fe/dist/fleet.schema.json",
  "fleets": {
    "shop": { "apps": ["cart", "catalog"], "mode": "shared" },
    "docs": ["help"]
  },
  "dev": { "fleet": "shop" }
}
```

A JSON file with nothing but fleets may leave out the `"fleets"` key around them: `{ "docs": ["help"] }`.

## Modes

### Isolated Mode

Each app gets its own Vite dev server. This provides **full dependency isolation** — different apps can use different versions of the same package without conflicts.

| Benefit              | Detail                                                 |
| -------------------- | ------------------------------------------------------ |
| Dependency isolation | App A can use Vue 3.4 while App B uses Vue 3.5         |
| No side effects      | One app crashing its dev server does not affect others |
| Independent config   | Each app uses its own `mariner.config.ts` fully        |
| Independent HMR      | Each app has its own HMR WebSocket connection          |

**Dev server behavior:**

- One Vite dev server per app, mounted at `/{appname}/`
- Each server has unique HMR port to avoid collisions
- Each server runs its own dependency pre-bundling

**Build behavior:**

- Apps built in parallel via worker pool
- Each app produces an independent `dist/{appname}/navigator.js`
- Cross-app imports are external URLs (`/{appname}/navigator.js`)
- No shared chunks — each app is fully self-contained

### Shared Mode

All apps in the fleet share a single Vite dev server. This trades isolation for speed and deduplication.

| Benefit             | Detail                                                     |
| ------------------- | ---------------------------------------------------------- |
| Faster startup      | One Vite server instead of many                            |
| Shared dependencies | Common packages are pre-bundled once                       |
| PostCSS sharing     | Tailwind and other PostCSS plugins are configured once     |
| Lower memory        | Single `node_modules` resolution and dep optimization pass |
| Build deduplication | Shared code extracted into common chunks                   |

**Dev server behavior:**

- Single Vite dev server for all fleet apps
- Apps served at `/{appname}/navigator.js`, the same URL as an isolated app and a build, so imports between fleets work in dev
- The fleet's Vite server itself (`@vite/client`, pre-bundled dependencies, source files) is mounted at `/_fleet/{fleet-name}/`
- Plugins from all apps are merged (deduped by plugin name)
- Single HMR WebSocket connection
- Shared `@vite/client` and pre-bundled dependencies

**Build behavior:**

- Single Vite build with multiple entry points
- Rolldown extracts shared code into `chunks/` directory
- Intra-fleet `navigator:*` imports are resolved to file paths (bundled together)
- Cross-fleet imports remain external
- Significantly smaller total output when apps share large dependencies
- Each app brings its own styles and those of the code it shares, wherever it is mounted; a stylesheet that several apps import is added to the page once

**Shared build output example:**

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

#### Which Config Options Apply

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

::: info
An app can appear in multiple fleets. This is useful when the same app needs to be tested both in isolation and as part of a shared group.
:::

## Virtual Module Resolution in Fleets

How `navigator:*` imports behave depends on the fleet mode and whether the target app is in the same fleet:

| Source Fleet | Target App | Mode     | Resolution                               |
| ------------ | ---------- | -------- | ---------------------------------------- |
| shared-vue   | shared     | shared   | Resolved to file path (bundled together) |
| shared-vue   | app3       | isolated | External URL (`/app3/navigator.js`)      |
| test         | app1       | isolated | External URL (`/app1/navigator.js`)      |
| standalone   | lazy       | isolated | External URL (`/lazy/navigator.js`)      |

In shared mode, same-fleet imports become direct file imports — the browser doesn't need a separate network request. This is the key advantage of shared builds.

## CLI Flags

### Run a specific fleet

```bash
sail dev --fleet shared-vue
```

This starts only the apps listed in the `shared-vue` fleet.

### Run every app

```bash
sail dev --all
```

The `--all` flag starts every app of the workspace, in a fleet or not, each on its own: a fleet's `shared` mode does not apply. Name a fleet with it to run that one in its mode and every other app on its own:

```bash
sail dev --all --fleet shared-vue
```

### Run a single navigator

```bash
sail dev --navigator app1
```

This bypasses fleet grouping and starts a single app in isolation.

`-n` takes several apps: `sail dev -n app1,app2` (or `-n app1 -n app2`).

::: tip
When no flags are provided in a terminal, the CLI asks for the fleet ("No fleet" runs each app on its own), then the apps, preselected from that fleet or from your last run. It then prints the flags that do the same, such as `↳ next time: sail dev -f shared-vue`. Without a terminal it never prompts: pass `--all`, `--fleet` or `--navigator`, or `--yes` to take the last selection. See [Navigator Selection](../api/cli#navigator-selection).
:::

To run the same fleet every time without a flag, name it in the file: `dev: { fleet: 'shared-vue' }`.

A fleet that lists an app the workspace does not have is reported with the closest app name.

## Build with Fleets

Fleet selection works the same way for builds:

```bash
sail build --fleet test
sail build --fleet shared-vue
sail build --all
```

The build system respects the fleet's mode:

- **Isolated fleets**: Apps built in parallel via worker pool, independent output
- **Shared fleets**: Single multi-entry Vite build, shared chunks extracted

### Several Shared Fleets

One command builds one fleet in `shared` mode. Build several one after the other, into the same directory:

```bash
sail build --fleet shop
sail build --fleet account
```

Each build adds its apps and leaves the others' files in place, so the directory holds both fleets and their apps can import each other.

## When to Use Which Mode

### Use Shared Mode When:

- Apps share a CSS framework (Tailwind, UnoCSS)
- Apps share a state manager (Pinia, Zustand)
- Apps share a component library
- You want faster dev server startup
- You want smaller production bundles via deduplication
- Apps are owned by the same team

### Use Isolated Mode When:

- Apps have conflicting dependency versions
- Apps need different Vite plugin configurations
- Apps are owned by different teams that deploy independently
- You need maximum reliability (one app can't break others)
- Apps use different frameworks (Vue + React)

::: warning
Shared mode requires that all apps in the fleet are compatible with a single Vite configuration. If one app needs a Vite plugin that conflicts with another, use isolated mode instead.
:::
