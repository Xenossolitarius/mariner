# Project Structure

This page explains the key files and directories in a Mariner project and how they relate to each other.

## Key Files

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

## Generated Directories

### `.mariner/`

`sail generate` (or <kbd>t</kbd> in the `sail dev` console) writes `.mariner/mariner.d.ts` in the directory it runs from, normally the workspace root. It is one file for the whole workspace: a `declare module 'navigator:<app>'` block for every TypeScript navigator, so imports like `navigator:shared` are typed. Apps include it from their `tsconfig.json`. See [Type Generation](../guide/type-generation).

::: warning
Do not edit files inside `.mariner/` manually. The next `sail generate` overwrites them.
:::

## Monorepo Scanning

In a monorepo setup, Mariner automatically discovers all apps by scanning for `mariner.config.ts` (or `.js`) files across the workspace. You do not need to register apps manually -- placing a config file in a directory is enough for Mariner to recognize it as an app.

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

## How Files Relate

The relationship between these files follows a clear pattern:

1. **`mariner.config.ts`** declares the app and its build configuration (name, Vite plugins, options).
2. **`navigator.ts`** provides the runtime entry point that other apps and host pages consume.
3. **`cargo.ts`** optionally provides server-side data, read in the app with `useCargo()`.
4. **`fleet.config.ts`** optionally ties multiple apps together, so they can be developed and built as a group, and holds what the whole workspace has in common.
5. **`.mariner/`** is generated from the TypeScript navigators, providing TypeScript definitions for all cross-app imports.

When `sail dev` starts, it scans for config files, applies your selection (apps or a fleet), and starts one Vite dev server per isolated app and one per shared fleet. Types are not generated on start: run `sail generate`, or press <kbd>t</kbd> in the dev console.
