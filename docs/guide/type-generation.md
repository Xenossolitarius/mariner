# Type Generation

Mariner can generate TypeScript declarations for cross-app imports, providing full type safety when using `navigator:` virtual modules.

## Running Type Generation

```bash
sail generate
```

This scans all apps and generates type definitions based on each app's `navigator.ts` exports.

### Options

```bash
sail generate [options]
```

| Option               | Description                        | Default       |
| -------------------- | ---------------------------------- | ------------- |
| `-m, --mode <mode>`  | Vite mode                          | `development` |
| `--all`              | Generate for all navigators        | `false`       |
| `--navigator <name>` | Generate for specific navigator(s) | —             |
| `--fleet <name>`     | Generate for specific fleet group  | —             |
| `-t, --threads <n>`  | Number of worker threads           | auto          |

## Output

The command produces a `.mariner/mariner.d.ts` file at the workspace root. This file contains `declare module` blocks for each app, and the `MarinerIslands` interface:

```ts
// .mariner/mariner.d.ts (auto-generated)
declare module 'navigator:shared' {
  export const pinia: import('pinia').Pinia
  export const useCounter: import('pinia').StoreDefinition<...>
}

declare module 'navigator:app1' {
  import { NavigatorProps } from 'mariner-fe/navigator'
  export const cargo: { greeting: string; timestamp: number }
  // App.vue's defineProps<{ title?: string }>()
  export const navigator: import('mariner-fe/navigator').Navigator<{
    readonly title?: string
  }>
  export type App1Props = NavigatorProps<typeof navigator>
}

/** The props of each app's navigator, for typed <mariner-island> elements (`MarinerIslandElement<'app1'>`) */
interface MarinerIslands {
  'app1': import('mariner-fe/navigator').NavigatorProps<typeof import('navigator:app1').navigator>
}
```

### Global Declarations: Lighthouse

A `declare global` block in a TypeScript module the navigator reaches (not only the navigator file) is kept in the app's `declare module` block, so `.mariner/mariner.d.ts` carries it to every app that includes the file. That is how apps share [Lighthouse](./lighthouse#types)'s types: app1 declares its beacons and events, and app3 is checked against them without importing app1. A beacon declared as `typeof cart` brings the beacon's declaration along (its value and its actions), even when the navigator never exports it:

```ts
// .mariner/mariner.d.ts (auto-generated)
declare module 'navigator:app1' {
  type CartItem = { id: string; name: string; price: number }
  const cart: import('mariner-fe/lighthouse').Beacon<
    CartItem[],
    {
      add: (items: CartItem[], item: CartItem) => CartItem[]
      clear: () => CartItem[]
    }
  >
  global {
    interface MarinerState {
      cart: typeof cart
    }
    interface MarinerEvents {
      'cart:add': CartItem
    }
  }
  export type { CartItem }
}
```

[`sail check --types`](./check#lighthouse-types) compares two apps' declarations of one key.

### Routes: `MarinerRoutes`

The file also declares every app's named routes for [Helm](./helm#typed-names-marinerroutes), from the tables the build reads (vue-router's `name`s, React Router's `id`s, `helm`'s keys; JavaScript apps' too), with their params:

```ts
// .mariner/mariner.d.ts (auto-generated)
interface MarinerRoutes {
  /** /catalog/:id */
  'catalog:item': { id: string }
  /** /help/:topic */
  'help:topic': { topic: string }
}
```

A param `defineRoutes` gives a type ([Typed Params](./helm#typed-params)) has it here: `id: number`, `view: 'list' | 'grid'`. So `href('catalog:item', { id })`, `navigate(…)` and `<HelmLink to="catalog:item" :params="…">` check their params in every app. `sail generate` says how many it wrote (`7 routes in MarinerRoutes`), and `sail dev` writes the block again when an app's routes change.

## Navigator Props

A navigator's type carries its props: `Navigator<{ readonly title?: string }>` above. Another app that mounts app1 through `navigator:app1` gets them checked:

```ts
import { navigator } from 'navigator:app1'

navigator.mount('#app1', { title: 'Hello' }) // ✅
navigator.mount('#app1', { title: 42 }) // ❌ Type 'number' is not assignable to type 'string'
```

The props are what the navigator's adapter infers or is given (see [Typing Props](./navigators#typing-props)): a React, Preact or Solid navigator's are its component's, a Vue navigator's its component's `defineProps` or `props` option, a `.vue` file's included (see [`.vue` Components](#vue-components)), a Svelte navigator's its component's `$props()` (see [`.svelte` Components](#svelte-components)), a Lit navigator's its element's `static properties` (`state: true` ones, private and protected ones left out), each typed by its `declare`d field. `NavigatorProps<typeof navigator>` extracts them.

## `.vue` Components

TypeScript alone sees a `.vue` file only through a `declare module '*.vue'` shim, which says nothing about its props. When a navigator's declarations can come from `.vue` files (it imports one, or a script it imports does), `sail generate` writes them with a tool that reads Vue, the app's own, picked from what the app has installed:

| The app has                                                                        | Tool              | What runs                                                                                       |
| ---------------------------------------------------------------------------------- | ----------------- | ----------------------------------------------------------------------------------------------- |
| TypeScript 7.1+, a content mapper for `.vue` in its `tsconfig.json`                | `content-mappers` | `tsc --runExternalCode --declaration` (Vue's content mapper, `@vue/content-mapper`)             |
| TypeScript 7, `golar` and `@golar/vue`, a `golar.config.ts` importing `@golar/vue` | `golar`           | `golar tsc --declaration` (what `sail create` sets up for a Vue app on TypeScript 7)            |
| TypeScript 5 or 6 and `vue-tsc`                                                    | `vue-tsc`         | `vue-tsc --declaration` (what `sail create` sets up before TypeScript 7)                        |
| none of those, `vue` installed                                                     | `compiler-sfc`    | each component's props read with the app's `@vue/compiler-sfc`, into a sidecar TypeScript reads |

Each of the first three writes the whole program's declarations (`--emitDeclarationOnly --noCheck`, with the app's `tsconfig.json`) into a temp dir, and the navigator's are bundled from there as for any app; an `incremental` or `composite` config's build information (`.tsbuildinfo`) is neither read nor written. The `tsconfig.json` is the nearest one from the app's folder up, or, when that one only lists others (`references`, as create-vue and create-vite write it), the one of them that includes the navigator. The fallback parses each component the navigator reaches with `@vue/compiler-sfc` and writes, in a temp dir (never next to your files), a sidecar per component: `DefineComponent<Props>` for `defineProps<Props>()` (`withDefaults` too), `defineComponent({ props })` for runtime props (`defineProps({ … })`, the Options API's `props`), with the component's imports and type declarations copied so an imported props type still resolves. A generic component (`<script setup generic="T">`) or a default export it cannot read takes any props, as the shim did.

The task list names the tool after the time (`✔ app1  374 ms  .vue: golar`); the fallback adds a note with what would give Vue's own declarations:

```
✔ app1  290 ms  .vue: compiler-sfc
  .vue props read with @vue/compiler-sfc (install golar and @golar/vue, with a golar.config.ts importing @golar/vue for Vue's own declarations)
```

So a Vue navigator needs no explicit generic for other apps: `createVueNavigator(App)` is enough, and `navigator:app1` mounts with `App.vue`'s props. In `sail dev`, saving a `.vue` file the navigator reaches generates the app's declarations again. Inside the app itself, its props are what its own type-check sees: with Golar or vue-tsc, the component's; under a shim alone, give them explicitly (`createVueNavigator<{ title?: string }>(App)`).

### TypeScript 7.1's Content Mappers

TypeScript 7.1 takes files it does not know through a package that turns them into TypeScript, named in `contentMappers`. Vue's is `@vue/content-mapper`:

```json
{
  "compilerOptions": { "module": "ESNext", "moduleResolution": "bundler", "strict": true },
  "contentMappers": [{ "package": "@vue/content-mapper" }]
}
```

Mariner uses it when the app's TypeScript is 7.1 or newer and a mapper takes `.vue`: by its own `extensions`, or the ones its package declares, in the app's config or in one it extends. An app under such a config without any `.vue` file is generated by `tsc --runExternalCode` too (the task list then says `content-mappers`). `tsc --noEmit --runExternalCode` is what type-checks the app.

::: warning
TypeScript 7.1 is a release candidate and `@vue/content-mapper` an alpha at the time of writing (Mariner's tests run 7.1.1-rc with 4.0.0-alpha.12), so `sail create` still sets a Vue app up with TypeScript 7.0 and Golar. TypeScript 7.0 refuses a config with `contentMappers`.
:::

## `.svelte` Components

TypeScript sees a `.svelte` file through Svelte's `declare module '*.svelte'`, which gives any props. When a navigator's declarations can come from `.svelte` files, `sail generate` reads each one with the app's own `svelte/compiler` (its `parse`): the type of its `$props()` (`let { title }: { title?: string } = $props()`, or an interface the component declares), the types its `<script>` blocks declare and import, and writes a declaration of the component from them (in a temp dir, beside the app's sources through `rootDirs`: nothing is written in the app). The task list names it (`✔ lantern  310 ms  .svelte: svelte/compiler`).

A `$props()` with no type gives `Record<string, any>`, a component with no `$props()` `Record<string, never>`, and a generic component (`generics="…"`) `Record<string, any>`. Without `svelte` installed for the app, its `.svelte` files keep the module declaration's types (a note says so). In `sail dev`, saving a `.svelte` file the navigator reaches generates the app's declarations again.

So `createSvelteNavigator(App)` is enough for other apps: `navigator:lantern` mounts with `App.svelte`'s props. (Svelte's own `svelte2tsx`, which `svelte-check` uses, needs TypeScript's JavaScript API, which TypeScript 7 removed.)

## Typed Islands

The `MarinerIslands` interface maps every TypeScript app that exports a navigator to its props. It is global, and `mariner-fe/island` reads it: `MarinerIslandElement<'app1'>` types its `props` as app1's. See [Islands](./islands#typed-islands).

```ts
import type { MarinerIslandElement } from 'mariner-fe/island'

const island = document.querySelector<MarinerIslandElement<'app1'>>('mariner-island[name="app1"]')
if (island) island.props = { title: 'Hello' } // checked against App1Props
```

::: warning
Do not edit `.mariner/mariner.d.ts` manually. It is regenerated each time you run `sail generate` and your changes will be overwritten.
:::

## How It Works

### Step-by-Step Process

1. **Discovery**: All apps are discovered via `mariner.config.{ts,js}` scanning
2. **Filtering**: JavaScript navigators (`navigator.js`) are skipped — only TypeScript navigators are processed
3. **Worker pool**: Each TypeScript app is sent to a worker thread for parallel processing
4. **Type extraction**: Each worker bundles the navigator's declarations with Rolldown and [`rolldown-plugin-dts`](https://github.com/sxzz/rolldown-plugin-dts), using your project's TypeScript and the app's `tsconfig.json` (with `.vue` files, from the declarations a Vue-aware tool wrote: see [`.vue` Components](#vue-components)). Package imports such as `vue` or `pinia` stay as imports
5. **Per-app output**: Individual `index.d.ts` files are written to `.mariner/{appname}/`
6. **Combination**: All per-app declarations are read and wrapped in `declare module 'navigator:{appname}'` blocks
7. **Final output**: Combined declarations are written to `.mariner/mariner.d.ts`
8. **Cleanup**: Per-app directories (`.mariner/{appname}/`) are removed

### Type Transform

The generator takes the exports from each navigator file and wraps them in ambient module declarations:

```ts
// Input: shared/navigator.ts
export const pinia = createPinia()
export const useCounter = defineStore('counter', { ... })

// Output in .mariner/mariner.d.ts
declare module 'navigator:shared' {
  export const pinia: import("pinia").Pinia
  export const useCounter: import("pinia").StoreDefinition<"counter", { counter: number }, {}, { update(): void }>
}
```

### Worker Pool

Type generation uses the same worker pool as the build system:

- **Default threads**: `Math.min(Math.floor(os.cpus().length / 2), 4)`
- **Override**: Use `-t, --threads <n>` to customize
- Each worker generates the declarations for one app independently
- Apps are processed in parallel for speed

In a terminal, `sail generate` shows the same live task list as [`sail build`](./building#progress-and-summary): a row per app as it ends (`✔ app1  820 ms`), JavaScript apps listed as skipped, a failed app with its output and error. Every app runs even when one fails; `.mariner/mariner.d.ts` is then left as it was and the exit code is `1`. Without a terminal it prints plain lines (`done     app1     820 ms`), failures on stderr.

## TypeScript Configuration

Type generation uses the TypeScript installed in your project: TypeScript 5.x or 6.x (via `tsc`) or TypeScript 7 (via `tsgo`).

Add the generated declarations to your `tsconfig.json` so the TypeScript compiler can resolve `navigator:` imports:

```json
{
  "include": ["src/**/*.ts", "src/**/*.vue", "../.mariner/mariner.d.ts"]
}
```

The path `../.mariner/mariner.d.ts` assumes your `tsconfig.json` is inside an app directory one level below the workspace root. Adjust the relative path to match your monorepo structure.

### Example tsconfig.json

```json
{
  "compilerOptions": {
    "target": "ES2020",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "strict": true
  },
  "include": ["navigator.ts", "src/**/*.ts", "src/**/*.vue", "../.mariner/mariner.d.ts"]
}
```

## JavaScript Navigators

Apps with `navigator.js` (not TypeScript) are skipped during type generation. They:

- Don't produce a `declare module` block
- Can still be imported by other apps, but without type safety
- The import `navigator:js-app` will work at runtime but won't have autocomplete or type checking

If you need type safety for a JavaScript navigator, convert it to TypeScript or create a manual type declaration.

## When to Re-run

Re-run `sail generate` when:

- Adding a new app to the workspace
- Changing a navigator's exports (adding, removing, or renaming exports)
- Changing the types of existing exports, a navigator's props included
- Switching a navigator from `.js` to `.ts`

`sail dev` does it for the apps it runs: when a TypeScript app's navigator, or a script, `.vue` or `.svelte` component its relative imports reach, changes, it generates that app's declarations again and puts them into `.mariner/mariner.d.ts`, keeping the other apps' (see [Types Follow the Navigators](./dev-server#types-follow-the-navigators); `--no-types` turns it off). <kbd>t</kbd> generates every app that runs. [`sail doctor`](../api/cli#sail-doctor) tells when `.mariner/mariner.d.ts` is older than a navigator or misses an app.

You do **not** need to re-run when:

- Changing internal app code (components, utilities)
- Modifying `mariner.config.ts` settings
- Updating dependencies

## CI Integration

Include type generation in your CI pipeline to keep declarations in sync:

```yaml
# GitHub Actions example
- name: Generate types
  run: pnpm sail generate --all

- name: Type check
  run: pnpm tsc --noEmit
```

Or use it as a pre-commit hook:

```bash
# .husky/pre-commit
pnpm sail generate --all
git add .mariner/
```

::: tip
Include `sail generate` in your CI pipeline or as a pre-commit hook to keep type definitions in sync with your code. Stale type definitions can mask breaking changes in navigator exports.
:::

`.mariner/mariner.d.ts` checks the apps of one workspace against each other as they are now. Apps built and deployed separately need the types they were built against: `sail build --types` writes each app's declarations next to its code (with the ones of the apps it imports or takes types from), and [`sail check --types`](./check#types) compares each imported name's type with what the importer was built against, before a deploy.

## Troubleshooting

### No types generated for an app

- Check that the app has `navigator.ts` (not `.js`)
- Check that the app has a valid `mariner.config.ts`
- Check that the app name matches what you're importing

### Types are outdated

- Re-run `sail generate --all`
- Check that `.mariner/mariner.d.ts` is included in your `tsconfig.json`

### Import errors in editor

- Verify the relative path to `.mariner/mariner.d.ts` is correct in `tsconfig.json`
- Restart your TypeScript language server after generating types
- Check that the app name in the import matches the slugified name
