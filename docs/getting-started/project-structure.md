# Project Structure

A Mariner workspace is a set of folders, one per app. Two small files make a folder an app, and everything else is optional.

<Diagram label="A workspace with a fleet.config.ts for all apps and three app folders. Each folder has a mariner.config.ts with its name, a navigator.ts that starts it, its components, and the catalog also has a cargo.ts for its data.">
  <div class="m-group">
    <p class="title">my-workspace/</p>
    <div class="m-row">
      <Box kind="header" title="header/">
        <Box kind="file" title="mariner.config.ts" />
        <Box kind="file" title="navigator.ts" />
      </Box>
      <Box kind="catalog" title="catalog/">
        <Box kind="file" title="mariner.config.ts" />
        <Box kind="file" title="navigator.ts" />
        <Box kind="file" title="cargo.ts" />
      </Box>
      <Box kind="orders" title="orders/">
        <Box kind="file" title="mariner.config.ts" />
        <Box kind="file" title="navigator.ts" />
      </Box>
    </div>
    <Box kind="file" title="fleet.config.ts" note="what all apps have in common" />
  </div>
</Diagram>

| File                                           | What it is                                                |           |
| ---------------------------------------------- | --------------------------------------------------------- | --------- |
| [`mariner.config.ts`](#mariner-config-ts)      | The app's name and how to build it                        | Required  |
| [`navigator.ts`](#navigator-ts)                | How a page starts the app, and what other apps may import | Required  |
| [`cargo.ts`](#cargo-ts-optional)               | Data for the app, fetched on the server                   | If needed |
| [`fleet.config.ts`](#fleet-config-ts-optional) | Groups of apps, and settings for the whole workspace      | If needed |
| [`.mariner/`](#mariner)                        | Types Mariner generates                                   | Generated |

## The Files of an App

### `mariner.config.ts`

The configuration file for a microfrontend app. Every app must have one. Mariner scans your project for these files to discover apps automatically.

```ts
import { defineMarinerConfig } from 'mariner-fe'

export default defineMarinerConfig({
  mariner: 'my-app',
  plugins: [],
})
```

The `mariner` field is the app's unique identifier. It determines the URL path for the navigator module and is used as the key when other apps import from this one.

### `navigator.ts`

The public entry point of a microfrontend. This file exports the `navigator` object, which is what other apps and host pages consume.

```ts
import { createVueNavigator } from 'mariner-fe/navigator/vue'
import App from './src/App.vue'

export const navigator = createVueNavigator(App)
```

A host page mounts it with `navigator.mount('#my-app', props)`, or with a [`<mariner-island name="my-app">`](../guide/islands) tag.

::: tip
The navigator file must be a sibling of `mariner.config.ts` in the same directory. Mariner uses the config file location to find the navigator.
:::

### `cargo.ts` (Optional)

Server-side data for the app. A cargo file sits next to `navigator.ts` and exports a function that runs on the server, with full Node.js access: read environment variables, call APIs, query a database.

```ts
// cargo.ts
export const cargo = async () => ({
  greeting: 'Hello from server',
  features: { darkMode: true },
})
```

The app reads the result with `useCargo()`, in any of its files:

```ts
import { useCargo } from 'mariner-fe/navigator'

const cargo = useCargo<{ greeting: string }>()
```

In dev the cargo runs on every page load. A build puts its result in the navigator (cargo mode `build`, the default), or has `sail serve` run it per request (`runtime`, `inline`: `cargo: { mode }` in `mariner.config`, or `sail build --cargo`). Other apps reach the data only if the navigator exports it. See [Cargo](../guide/cargo).

## The Workspace

### `fleet.config.ts` (Optional)

Configures the whole workspace: which apps run together (**fleets**), what all apps have in common, and the options of the `sail` commands. The file sits at the workspace root, where you run `sail`.

```ts
import { defineFleetConfig } from 'mariner-fe'

export default defineFleetConfig({
  fleets: {
    storefront: ['app1', 'app2', 'shared'],
  },
  defaults: { shared: ['vue'] },
  dev: { fleet: 'storefront' },
})
```

`sail dev --fleet storefront` or `sail build --fleet storefront` starts or builds those apps together; with `dev: { fleet }`, plain `sail dev` does too. A `fleet.config.json` works as well. See [Fleets](../guide/fleets).

### `.mariner/`

`sail generate` (or <kbd>t</kbd> in the `sail dev` console) writes `.mariner/mariner.d.ts` in the directory it runs from, normally the workspace root. It is one file for the whole workspace: a `declare module 'navigator:<app>'` block for every TypeScript navigator, so imports like `navigator:shared` are typed. Apps include it from their `tsconfig.json`. See [Type Generation](../guide/type-generation).

::: warning
Do not edit files inside `.mariner/` manually. The next `sail generate` overwrites them.
:::

### How Apps Are Found

Mariner looks for `mariner.config.ts` (or `.js`) files in the whole workspace. There is no list to keep: a folder with a config file is an app.

A typical monorepo layout looks like this:

```
project-root/
  fleet.config.ts       <-- optional
  pnpm-workspace.yaml
  .mariner/
    mariner.d.ts        <-- generated types for every app
  packages/
    shared/
      mariner.config.ts
      navigator.ts
    app1/
      mariner.config.ts
      navigator.ts
      cargo.ts          <-- optional
    app2/
      mariner.config.ts
      navigator.ts
```

## What `sail dev` Does With Them

It scans for config files, takes the apps you selected (some, all or a fleet), and starts a Vite dev server for each app, or one for a whole [shared fleet](../guide/fleets#shared-mode). It does not generate the types when it starts: run `sail generate` once, or press <kbd>t</kbd> in its console. After that it keeps them up to date as the navigators change.
