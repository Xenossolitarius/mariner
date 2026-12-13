# Configuration

Every app has a `mariner.config.ts` in its folder. It gives the app its name and the Vite plugins it needs. Mariner finds your apps by this file: a folder that has one is an app.

::: code-group

```ts [Vue]
// mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'
import vue from '@vitejs/plugin-vue'

export default defineMarinerConfig({
  mariner: 'catalog',
  plugins: [vue()],
})
```

```ts [React]
// mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'
import react from '@vitejs/plugin-react'

export default defineMarinerConfig({
  mariner: 'catalog',
  plugins: [react()],
})
```

```ts [Preact]
// mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'
import preact from '@preact/preset-vite'

export default defineMarinerConfig({
  mariner: 'catalog',
  plugins: [preact()],
})
```

```ts [Svelte]
// mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'
import { svelte } from '@sveltejs/vite-plugin-svelte'

export default defineMarinerConfig({
  mariner: 'catalog',
  plugins: [svelte()],
})
```

```ts [Solid]
// mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'
import solid from '@solidjs/vite-plugin'

export default defineMarinerConfig({
  mariner: 'catalog',
  plugins: [solid()],
})
```

```ts [Lit]
// mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'

export default defineMarinerConfig({
  mariner: 'catalog',
})
```

```ts [Plain JavaScript]
// mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'

export default defineMarinerConfig({
  mariner: 'catalog',
})
```

:::

`mariner` is the only field you must set. [`sail create`](../getting-started/quick-start) writes the file for you.

## The App's Name

The name is how pages and other apps find this one:

<Diagram label="The name catalog in mariner.config.ts is used in four places: the app’s URL, the tag on a page, the import in another app, and the folder of its build.">
  <Flow>
    <Box kind="file" title="mariner: 'catalog'" note="mariner.config.ts" />
    <Arrow />
    <div class="m-column">
      <Box kind="mariner" title="Its URL"><span class="note"><code>/catalog/navigator.js</code></span></Box>
      <Box kind="mariner" title="Its tag"><span class="note"><code>name="catalog"</code></span></Box>
      <Box kind="mariner" title="Its import"><span class="note"><code>navigator:catalog</code></span></Box>
      <Box kind="mariner" title="Its build"><span class="note"><code>dist/catalog/</code></span></Box>
    </div>
  </Flow>
</Diagram>

Give each app a name of its own. Mariner turns it into one that fits a URL: lowercase, special characters removed, hyphens for spaces.

| You write        | The app is     |
| ---------------- | -------------- |
| `"app1"`         | `app1`         |
| `"My App"`       | `my-app`       |
| `"Dashboard V2"` | `dashboard-v2` |

Use the second form everywhere else: `navigator:my-app`, `http://localhost:3000/my-app/navigator.js`.

## Mariner's Options

| Field     | Type                                                    | What it does                                                                                                                                                          |
| --------- | ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mariner` | `string`                                                | The app's name. Required                                                                                                                                              |
| `shared`  | `string[] \| Record<string, string \| boolean>`         | Packages the app loads from one URL together with the other apps that list them. See [Share a Dependency](#share-a-dependency)                                        |
| `cargo`   | `{ mode?: 'build' \| 'runtime' \| 'inline' \| 'page' }` | When the data of the app's [`cargo.ts`](./cargo) is fetched: in the build, or on each request. Wins over `sail build --cargo`. See [Cargo Modes](./cargo#cargo-modes) |
| `ssr`     | `boolean \| { cache?, prerender? }`                     | The app can be rendered on the server too (experimental). See [Server Rendering](./server-rendering)                                                                  |
| `mountId` | `string`                                                | Reserved for the mount target's element ID. Mariner does not read it yet                                                                                              |

The [Config API](../api/config#marineruserconfig) has every value they take.

## Vite's Options

Everything else in the file is a [Vite option](https://vite.dev/config/), and works as in any Vite project: `plugins`, `css`, `resolve`, `define`, `build.sourcemap` and so on. An app with Tailwind and a path alias:

```ts
// mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { resolve } from 'path'

export default defineMarinerConfig({
  mariner: 'my-app',
  plugins: [vue(), tailwindcss()],
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src'),
    },
  },
})
```

Mariner sets a few options itself, and yours have no effect there: [What Mariner Sets](#what-mariner-sets).

When you change a config while `sail dev` runs, press <kbd>r</kbd> in its console to load it again.

## Share a Dependency

Each app has its own copy of its dependencies, so two apps can use two versions. When several apps use the same framework, list it in `shared` and they load one copy:

::: code-group

```ts [Vue]
// mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'
import vue from '@vitejs/plugin-vue'

export default defineMarinerConfig({
  mariner: 'my-app',
  plugins: [vue()],
  shared: ['vue'],
})
```

```ts [React]
// mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'
import react from '@vitejs/plugin-react'

export default defineMarinerConfig({
  mariner: 'my-react-app',
  plugins: [react()],
  // react/jsx-runtime and react-dom/client come with their packages
  shared: ['react', 'react-dom'],
})
```

:::

The visitor downloads the package once, from `/_shared/vue@3/`, and every app that shares it uses the same instance. See [Shared Dependencies](./shared-dependencies).

## Options Every App Shares

What you would repeat in every `mariner.config` can stand once, in the [fleet config](./fleets#configure-the-whole-workspace)'s `defaults`, at the root of the workspace:

```ts
// fleet.config.ts
import { defineFleetConfig } from 'mariner-fe'
import vue from '@vitejs/plugin-vue'

export default defineFleetConfig({
  defaults: { shared: ['vue'], plugins: () => [vue()] },
})
```

An app's own config wins over them. See [defaults](../api/fleet-config#defaults).

## Advanced

### File Names

| File                 | Is it an app's config?                      |
| -------------------- | ------------------------------------------- |
| `mariner.config.ts`  | Yes, the one to use                         |
| `mariner.config.js`  | Yes, for an app in JavaScript               |
| `mariner.config.mts` | No, Mariner does not look for it            |
| `vite.config.ts`     | No. Mariner ignores Vite's own config files |

`navigator.ts` (or `.js`) must be in the same folder. Without it the app is found, but you cannot run it.

### An App Without a Name

When `mariner` is empty or missing, the name is, in this order:

1. The `name` in the app's `package.json`
2. `mariner-fe`, for an app without either

Two apps that both end up as `mariner-fe` collide, so set the field. [`sail doctor`](../api/cli/check#sail-doctor) finds apps with the same name.

### What Mariner Sets

These are Mariner's, even when your config sets them. `sail build` applies them to every app, so a config that exports a plain object instead of using `defineMarinerConfig()` builds the same:

| Setting                                         | Value            | Why                                                                     |
| ----------------------------------------------- | ---------------- | ----------------------------------------------------------------------- |
| `build.manifest`                                | `true`           | Always generates `.vite/manifest.json`                                  |
| `build.modulePreload.polyfill`                  | `false`          | Navigators are loaded dynamically, not via `<link rel="modulepreload">` |
| `build.rolldownOptions.input`                   | `'navigator'`    | The navigator file is always the entry                                  |
| `build.rolldownOptions.preserveEntrySignatures` | `'exports-only'` | Keeps what the navigator exports                                        |

So every build has the same shape: a `navigator.js` that exports what your `navigator.ts` does. A navigator that exports nothing fails its app's build, because pages and other apps import what it exports: `app1: navigator.ts exports nothing, so its navigator.js would be an empty module`.

Mariner also decides where an app is and how it is served:

- `root`, `base`, `build.outDir` and `envPrefix`. Use `--rootBase`, `--public-url` and `--dist` of [`sail build`](../api/cli/build) to move the apps, and see [Environment Variables](./environment) for the prefix.
- In `sail dev`, `server` and `optimizeDeps` too. The port, the host and HTTPS are options of [`sail dev`](./dev-server#port-and-host-configuration).

### How Your Config Is Merged

Your config is merged with Mariner's key by key, using `defu`:

- **Objects** are merged at every level: your `build.sourcemap` stands beside Mariner's `build.manifest`.
- **Arrays** are joined. Your plugins run first: with your `plugins: [C]` and Mariner's `[A, B]`, the app gets `[C, A, B]`.
- **Single values** are yours, except the ones [Mariner sets](#what-mariner-sets).

### Reading the Mode

`defineMarinerConfig` takes an object. When an option depends on Vite's command or mode, export a function that passes them on:

```ts
// mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'
import type { ConfigEnv } from 'vite'

// command: 'serve' | 'build'
// mode: 'development' | 'production' | custom
export default (env: ConfigEnv) =>
  defineMarinerConfig({
    mariner: 'my-app',
    define: { __STAGING__: JSON.stringify(env.mode === 'staging') },
  })(env)
```

For a value that differs per environment, an [`.env` file](./environment#modes) is usually enough.

### An App That Only Shares Code

An app can hold stores, data or helpers for the others, with nothing to show. It needs no framework plugin:

```ts
// mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'

export default defineMarinerConfig({
  mariner: 'shared',
  shared: ['vue', 'pinia'],
})
```

With `vue` and `pinia` shared here, a store it exports works in every app that shares them too. See [Imports Between Apps](./virtual-modules).

### A Dependency the Host Page Provides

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

An external import (`import { track } from 'analytics'`) stays as it is in the build, so the host page must resolve it, usually with its own import map. Use it for a package your page loads itself, and `shared` for one that Mariner should build and serve.

### In a Shared Fleet

Apps of a [shared fleet](./fleets#shared-mode) run in one Vite, which takes most options from the fleet's `defaults` instead of each app's config. Each app keeps its own `@` alias. See [Which Config Options Apply](./fleets#which-config-options-apply).

### The Plugins Mariner Adds

You do not add these yourself. They run beside yours in dev and build:

| Plugin                     | What it does                                                                       | When          |
| -------------------------- | ---------------------------------------------------------------------------------- | ------------- |
| `resolveVirtualNavigators` | Resolves `navigator:*` imports                                                     | Always        |
| `resolveCargo`             | Gives `useCargo()` its data                                                        | Always        |
| Shared dependencies        | Points imports of the packages in `shared` at `/_shared/` URLs                     | With `shared` |
| `cssInjectedByJs`          | Puts the app's CSS into its JavaScript                                             | Build         |
| `buildAssetUrls`           | Sets the build's `base` and asset URLs                                             | Build         |
| Navigator output           | Writes `mariner-manifest.json`, and with `--import-map` the pointer `navigator.js` | Build         |

The cargo plugin has no `enforce`, so it runs after framework plugins such as `@vitejs/plugin-vue`: `<script setup>` is compiled by the time it looks for `useCargo()` calls. The [Plugins API](../api/plugins) describes the ones you can use in a Vite config of your own.
