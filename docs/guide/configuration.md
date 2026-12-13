# Configuration

Every Mariner microfrontend requires a configuration file named `mariner.config.ts` or `mariner.config.js` in the app root.

## `defineMarinerConfig()`

Use `defineMarinerConfig` to define your app's configuration. It wraps Vite's `defineConfig` and adds Mariner-specific fields.

```ts
// mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'

export default defineMarinerConfig({
  mariner: 'my-app',
})
```

### Required Fields

| Field     | Type     | Description                                                                                                 |
| --------- | -------- | ----------------------------------------------------------------------------------------------------------- |
| `mariner` | `string` | The app name. Used for URL routing (`/{appname}/navigator.js`) and cross-app imports (`navigator:appname`). |

### Optional Fields

| Field     | Type                                            | Description                                                                                                        |
| --------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `mountId` | `string`                                        | Reserved for the mount target's element ID. Mariner does not read it yet.                                          |
| `shared`  | `string[] \| Record<string, string \| boolean>` | Dependencies loaded from one URL by every app that lists them. See [Shared Dependencies](./shared-dependencies).   |
| `cargo`   | `{ mode?: 'build' \| 'runtime' \| 'inline' }`   | How `sail build` delivers the app's cargo; wins over `sail build --cargo`. See [Cargo Modes](./cargo#cargo-modes). |

### Options Every App Shares

What you would repeat in every `mariner.config` can stand once, in the [fleet config](./fleets#configure-the-whole-workspace)'s `defaults`:

```ts
// fleet.config.ts
export default defineFleetConfig({
  defaults: { shared: ['vue'], plugins: () => [vue()] },
})
```

An app's own config wins over them. See [defaults](../api/fleet-config#defaults).

## App Name Slugification

The `mariner` field is slugified before use in URLs and imports:

- Converted to **lowercase**
- Special characters **removed**
- Spaces replaced with **hyphens**

```
"My App"       → "my-app"
"Dashboard V2" → "dashboard-v2"
"app1"         → "app1"
```

The slugified name is used everywhere:

- URL: `http://localhost:3000/my-app/navigator.js`
- Import: `import { ... } from 'navigator:my-app'`
- Build output: `dist/my-app/navigator.js`

### Name Fallback Chain

If the `mariner` field is empty or missing, Mariner falls back:

1. `mariner` field in config (preferred)
2. `name` field in the app's `package.json`
3. `mariner-fe` (last-resort default)

::: warning
Using the default name will cause conflicts if multiple apps omit the `mariner` field. Always set an explicit, unique name.
:::

## Vite Config Inheritance

`defineMarinerConfig` accepts all standard Vite configuration options. Mariner deep-merges your config with its defaults using `defu`, so you only need to specify what you want to override.

Commonly used Vite options:

- `plugins` — add framework plugins, Tailwind, etc.
- `build` — customize build behavior
- `css` — CSS preprocessor options
- `resolve` — path aliases and extensions

## Mariner Defaults (Immutable)

These settings are applied by Mariner and **cannot be overridden**, even if you set them explicitly. `sail build` applies them to every app's config itself, so a `mariner.config` that exports a plain object instead of using `defineMarinerConfig()` builds the same:

| Setting                                         | Value            | Purpose                                                                 |
| ----------------------------------------------- | ---------------- | ----------------------------------------------------------------------- |
| `build.manifest`                                | `true`           | Always generates `.vite/manifest.json`                                  |
| `build.modulePreload.polyfill`                  | `false`          | Navigators are loaded dynamically, not via `<link rel="modulepreload">` |
| `build.rolldownOptions.input`                   | `'navigator'`    | Entry point is always the navigator file                                |
| `build.rolldownOptions.preserveEntrySignatures` | `'exports-only'` | Preserves the export shape of navigator files                           |

These defaults ensure that the built output is always a standalone navigator module with a predictable structure. A navigator that exports nothing fails its app's build (`app1: navigator.ts exports nothing, so its navigator.js would be an empty module`): pages and other apps import what it exports.

## Deep Merging Behavior

Mariner uses `defu` to merge your configuration with its internal defaults. This means:

- **Objects** are recursively merged (your values take precedence)
- **Arrays** are concatenated (your plugins are added alongside Mariner's internal plugins)
- **Primitives** you set override defaults (except the immutable settings above)

For example, if Mariner has default plugins `[A, B]` and you specify `plugins: [C]`, the merged result is `[C, A, B]` — your plugin runs first.

## Internal Plugins

Mariner adds these plugins automatically during dev and build. You don't need to include them:

| Plugin                     | Purpose                                                                               |
| -------------------------- | ------------------------------------------------------------------------------------- |
| `cssInjectedByJs`          | Inlines CSS into the JS bundle (build only)                                           |
| Shared dependencies        | Resolves imports of the packages in `shared` to `/_shared/` URLs (only with `shared`) |
| `resolveVirtualNavigators` | Resolves `navigator:*` imports                                                        |
| `resolveCargo`             | Transforms `useCargo()` calls                                                         |
| `buildAssetUrls`           | Sets the build's `base` and asset URLs (build only)                                   |
| Navigator output           | Writes `mariner-manifest.json` (and the pointer with `--import-map`) (build only)     |

These run alongside your user plugins. The cargo plugin runs without `enforce`, meaning it executes after framework plugins like `@vitejs/plugin-vue` — this ensures `<script setup>` is already compiled when the `useCargo()` transform runs.

## Config Function Form

`defineMarinerConfig` returns a Vite `defineConfig` callback, which means your config receives `{ command, mode }` context:

```ts
export default defineMarinerConfig({
  mariner: 'my-app',
  plugins: [vue()],
  // The config is passed to Vite's defineConfig internally
  // command: 'serve' | 'build'
  // mode: 'development' | 'production' | custom
})
```

## Examples

### Vue with Tailwind and Shared Vue

```ts
// mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'

export default defineMarinerConfig({
  mariner: 'my-app',
  plugins: [vue(), tailwindcss()],
  shared: ['vue'],
})
```

::: tip
Sharing `vue` loads it from `/_shared/vue@3/` (its content-hashed module, which the build links the apps to), built once for every app that shares it. This avoids bundling Vue into every microfrontend, reducing total download size and ensuring all apps share the same Vue instance. See [Shared Dependencies](./shared-dependencies).
:::

### React with Shared React

```ts
// mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'
import react from '@vitejs/plugin-react'

export default defineMarinerConfig({
  mariner: 'my-react-app',
  plugins: [react()],
  shared: ['react', 'react-dom'],
})
```

`react/jsx-runtime` and `react-dom/client` are shared as part of their packages.

### Shared Utility App (No Framework)

```ts
// mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'

export default defineMarinerConfig({
  mariner: 'shared',
  shared: ['vue', 'pinia'],
})
```

A shared app typically doesn't need framework plugins since it just exports data, stores, or utilities. Sharing `vue` and `pinia` here means a store it exports works in every app that shares them too.

### Dependency Provided by the Host Page

```ts
// mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'

export default defineMarinerConfig({
  mariner: 'my-app',
  build: {
    rolldownOptions: {
      external: ['analytics'],
    },
  },
})
```

An external import (`import { track } from 'analytics'`) stays as it is in the build, so the host page must resolve it, usually with its own import map. Use this for dependencies the host page loads itself; use `shared` for dependencies Mariner should build and serve.

### Custom Path Aliases

```ts
// mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'
import vue from '@vitejs/plugin-vue'
import { resolve } from 'path'

export default defineMarinerConfig({
  mariner: 'my-app',
  plugins: [vue()],
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src'),
    },
  },
})
```

In a shared fleet each app keeps its own `@`: see [Which Config Options Apply](./fleets#which-config-options-apply).

## File Format

| File                 | Supported | Notes                                      |
| -------------------- | --------- | ------------------------------------------ |
| `mariner.config.ts`  | Yes       | Preferred — full TypeScript support        |
| `mariner.config.js`  | Yes       | Works, but no type inference from IDE      |
| `mariner.config.mts` | No        | Not recognized by Mariner's scanner        |
| `vite.config.ts`     | No        | Mariner ignores standard Vite config names |

::: warning
The config file must be named exactly `mariner.config.ts` or `mariner.config.js`. Other names (e.g., `vite.config.ts`) are not recognized by Mariner.
:::
