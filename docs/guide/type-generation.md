# Type Generation

Apps use each other by name: one imports a store from `navigator:shared`, another mounts `navigator:catalog` with some props. TypeScript cannot follow such a name to a file. `sail generate` reads every app and writes what they export into one file of types, so your editor checks those imports like any other.

<Diagram label="The navigators of the catalog and the orders go through sail generate, which writes the file .mariner/mariner.d.ts. Every app includes the file, and the editor checks imports from navigator:catalog.">
  <Flow>
    <div class="m-column">
      <Box kind="catalog" title="catalog" note="navigator.ts" />
      <Box kind="orders" title="orders" note="navigator.ts" />
    </div>
    <Arrow label="sail generate" />
    <Box kind="file" title="mariner.d.ts" note="the types of every app" />
    <Arrow label="tsconfig.json" />
    <Box title="Your editor" note="checks imports between apps" />
  </Flow>
</Diagram>

Run it once at the root of the workspace:

```bash
sail generate --all
```

Then include the file in each app's `tsconfig.json`:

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

`../.mariner/mariner.d.ts` is right for an app one folder below the root. Adjust it to your folders.

Now an import from another app has its types, and so do the props you mount it with:

```ts
import { navigator } from 'navigator:app1'

navigator.mount('#app1', { title: 'Hello' }) // ✅
navigator.mount('#app1', { title: 42 }) // ❌ Type 'number' is not assignable to type 'string'
```

::: warning
Do not edit `.mariner/mariner.d.ts`. The next `sail generate` overwrites it.
:::

## When to Re-run

While you work, [`sail dev`](./dev-server#types-follow-the-navigators) does it for you. When a TypeScript app's navigator changes, or a component or script it imports, that app's types are written again. <kbd>t</kbd> in its console generates all apps.

Without `sail dev`, run `sail generate` after you:

- add or rename an app
- add, remove or rename something a navigator exports, or change its type
- change the props of the component a navigator shows
- turn a `navigator.js` into a `navigator.ts`

Other changes inside an app, its `mariner.config.ts` and its dependencies do not need it. [`sail doctor`](../api/cli/check#sail-doctor) says when the file is older than a navigator, or misses an app.

## What Is Typed

### Navigator Props

A navigator's type carries the props of its app. They come from the component, so there is nothing to write twice:

| App                  | Its props are                                                                                                                         |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Vue                  | The component's `defineProps`, or its `props` option. See [`.vue` Components](#vue-components)                                        |
| React, Preact, Solid | The component's props                                                                                                                 |
| Svelte               | The component's `$props()`. See [`.svelte` Components](#svelte-components)                                                            |
| Lit                  | The element's `static properties`, each with the type of its `declare`d field. `state: true`, private and protected ones are left out |

You can also [give them yourself](./navigators#typing-props). `NavigatorProps<typeof navigator>` reads them from a navigator.

### Typed Islands

A `<mariner-island>` you set from a script is typed by the app's name:

```ts
import type { MarinerIslandElement } from 'mariner-fe/island'

const island = document.querySelector<MarinerIslandElement<'app1'>>('mariner-island[name="app1"]')
if (island) island.props = { title: 'Hello' } // checked against App1Props
```

The names and props are in the global interface `MarinerIslands`, which has every TypeScript app that exports a navigator. See [Islands](./islands#typed-islands).

### Routes: `MarinerRoutes`

Every app's named routes are in the file too, with their params, for links between apps with [Helm](./helm#typed-names-marinerroutes):

```ts
// .mariner/mariner.d.ts (auto-generated)
interface MarinerRoutes {
  /** /catalog/:id */
  'catalog:item': { id: string }
  /** /help/:topic */
  'help:topic': { topic: string }
}
```

So `href('catalog:item', { id })`, `navigate(…)` and `<HelmLink to="catalog:item" :params="…">` check their params in every app.

The names come from the route tables the build reads: vue-router's `name`s, React Router's `id`s, the keys of Helm's `defineRoutes`. JavaScript apps' routes are included. A param that `defineRoutes` [gives a type](./helm#typed-params) has it here: `id: number`, `view: 'list' | 'grid'`. `sail generate` says how many routes it wrote (`7 routes in MarinerRoutes`), and `sail dev` writes them again when an app's routes change.

### Global Declarations: Lighthouse

Apps that share state with [Lighthouse](./lighthouse#types) declare its types in a `declare global` block. The file carries such a block from any module the navigator reaches to every other app. So app1 declares its shared state and its events, and app3 is checked against them without importing app1. [What it looks like](#the-generated-file) in the file.

[`sail check --types`](./check#lighthouse-types) compares two apps' declarations of one key.

## CI Integration

Generate the types before you check them, so the check sees the apps as they are:

```yaml
# GitHub Actions example
- name: Generate types
  run: pnpm sail generate --all

- name: Type check
  run: pnpm tsc --noEmit
```

Or write them before each commit:

```bash
# .husky/pre-commit
pnpm sail generate --all
git add .mariner/
```

Types that are out of date can hide a breaking change in what a navigator exports.

This checks the apps of one workspace against each other as they are now. Apps that are built and deployed separately need more: `sail build --types` writes each app's types next to its code, with those of the apps it was built against. Then [`sail check --types`](./check#types) compares them before a deploy.

## JavaScript Navigators

An app with a `navigator.js` gets no types: `sail generate` skips it. Others can still import from it, and the import works when it runs, without autocomplete or type checks. To get them, turn the navigator into TypeScript, or write a type declaration for it by hand.

## Troubleshooting

**No types for an app.** Check that it has a `navigator.ts` and not a `.js`, that it has a `mariner.config.ts` that loads, and that the name you import is the app's.

**The types are out of date.** Run `sail generate --all`, and check that the `tsconfig.json` includes `.mariner/mariner.d.ts`.

**The editor reports an import error.** Check the relative path to `.mariner/mariner.d.ts` in the `tsconfig.json`, and that the name is the app's [slug](./configuration#the-app-s-name) (`navigator:my-app`, not `navigator:My App`). Then restart the editor's TypeScript server.

## Advanced

### Options

| Option               | Description                        | Default       |
| -------------------- | ---------------------------------- | ------------- |
| `--all`              | Every app                          | `false`       |
| `--navigator <name>` | These apps                         | —             |
| `--fleet <name>`     | The apps of a [fleet](./fleets)    | —             |
| `-m, --mode <mode>`  | Vite's [mode](./environment#modes) | `development` |
| `-t, --threads <n>`  | Worker threads                     | auto          |

### The Generated File

`.mariner/mariner.d.ts`, at the root of the workspace, has a `declare module` block for each TypeScript app, and the global interfaces:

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

A `declare global` block is kept inside its app's block. A beacon (a piece of shared state) declared as `typeof cart` brings the beacon's declaration along, its value and its actions, even when the navigator never exports it:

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

### `.vue` Components

`createVueNavigator(App)` is enough: other apps mount yours with `App.vue`'s props checked. `sail create` installs what that needs.

TypeScript alone sees a `.vue` file only through a `declare module '*.vue'` shim, which says nothing about its props. So when a navigator's types can come from `.vue` files (it imports one, or a script it imports does), `sail generate` uses a tool that reads Vue, the first of these that the app has installed:

| The app has                                                                        | Tool              | What runs                                                                                       |
| ---------------------------------------------------------------------------------- | ----------------- | ----------------------------------------------------------------------------------------------- |
| TypeScript 7.1+, a content mapper for `.vue` in its `tsconfig.json`                | `content-mappers` | `tsc --runExternalCode --declaration` (Vue's content mapper, `@vue/content-mapper`)             |
| TypeScript 7, `golar` and `@golar/vue`, a `golar.config.ts` importing `@golar/vue` | `golar`           | `golar tsc --declaration` (what `sail create` sets up for a Vue app on TypeScript 7)            |
| TypeScript 5 or 6 and `vue-tsc`                                                    | `vue-tsc`         | `vue-tsc --declaration` (what `sail create` sets up before TypeScript 7)                        |
| none of those, `vue` installed                                                     | `compiler-sfc`    | each component's props read with the app's `@vue/compiler-sfc`, into a sidecar TypeScript reads |

The task list names the tool after the time (`✔ app1  374 ms  .vue: golar`). The last one adds a note with what to install for Vue's own types:

```
✔ app1  290 ms  .vue: compiler-sfc
  .vue props read with @vue/compiler-sfc (install golar and @golar/vue, with a golar.config.ts importing @golar/vue for Vue's own declarations)
```

**The first three** write the whole program's declarations (`--emitDeclarationOnly --noCheck`) into a temp dir, with the app's `tsconfig.json`, and the navigator's are bundled from there as for any app. The build information of an `incremental` or `composite` config (`.tsbuildinfo`) is neither read nor written. The `tsconfig.json` is the nearest one from the app's folder up. When that one only lists others (`references`, as create-vue and create-vite write it), it is the one of them that includes the navigator.

**The last one** parses each component the navigator reaches and writes a sidecar declaration for it, in a temp dir and never next to your files:

- `defineProps<Props>()`, with `withDefaults` too, becomes `DefineComponent<Props>`.
- Runtime props (`defineProps({ … })`, or the Options API's `props`) become `defineComponent({ props })`.
- The component's imports and type declarations are copied, so an imported props type still resolves.
- A generic component (`<script setup generic="T">`), or a default export it cannot read, takes any props, as with the shim.

**Inside the app itself**, its props are what its own type check sees: with Golar or vue-tsc the component's. With a shim alone, give them yourself: `createVueNavigator<{ title?: string }>(App)`.

In `sail dev`, saving a `.vue` file the navigator reaches generates the app's types again.

#### TypeScript 7.1's Content Mappers

TypeScript 7.1 takes files it does not know through a package that turns them into TypeScript, named in `contentMappers`. Vue's is `@vue/content-mapper`:

```json
{
  "compilerOptions": { "module": "ESNext", "moduleResolution": "bundler", "strict": true },
  "contentMappers": [{ "package": "@vue/content-mapper" }]
}
```

Mariner uses it when the app's TypeScript is 7.1 or newer and a mapper takes `.vue`: by its own `extensions`, or the ones its package declares, in the app's config or in one it extends. An app under such a config is generated by `tsc --runExternalCode` even without any `.vue` file, and the task list then says `content-mappers`. To type-check the app, run `tsc --noEmit --runExternalCode`.

::: warning
TypeScript 7.1 is a release candidate and `@vue/content-mapper` an alpha at the time of writing (Mariner's tests run 7.1.1-rc with 4.0.0-alpha.12), so `sail create` still sets a Vue app up with TypeScript 7.0 and Golar. TypeScript 7.0 refuses a config with `contentMappers`.
:::

### `.svelte` Components

`createSvelteNavigator(App)` is enough: other apps mount yours with `App.svelte`'s props checked.

TypeScript sees a `.svelte` file through Svelte's `declare module '*.svelte'`, which gives any props. So `sail generate` reads each one with the app's own `svelte/compiler`. It takes the type of its `$props()` (`let { title }: { title?: string } = $props()`, or an interface the component declares) and the types its `<script>` blocks declare and import, and writes a declaration from them. That goes into a temp dir, beside the app's sources through `rootDirs`, and nothing is written in the app. The task list names it: `✔ lantern  310 ms  .svelte: svelte/compiler`.

| The component has                | Its props               |
| -------------------------------- | ----------------------- |
| `$props()` with no type          | `Record<string, any>`   |
| No `$props()`                    | `Record<string, never>` |
| Type parameters (`generics="…"`) | `Record<string, any>`   |

Without `svelte` installed for the app, its `.svelte` files keep the module declaration's types, and a note says so. In `sail dev`, saving a `.svelte` file the navigator reaches generates the app's types again.

(Svelte's own `svelte2tsx`, which `svelte-check` uses, needs TypeScript's JavaScript API, which TypeScript 7 removed.)

### How It Works

Type generation uses the TypeScript installed in your project: 5.x or 6.x (`tsc`), or 7 (`tsgo`).

1. It finds the apps by their `mariner.config.{ts,js}`, and skips those with a `navigator.js`.
2. Each app goes to a worker thread, which bundles the navigator's declarations with Rolldown and [`rolldown-plugin-dts`](https://github.com/sxzz/rolldown-plugin-dts), using the app's `tsconfig.json`. Imports of packages such as `vue` or `pinia` stay imports.
3. Each app's result goes to `.mariner/{appname}/index.d.ts`.
4. The results are put into one file, each in a `declare module 'navigator:{appname}'` block, and the folders of step 3 are removed.

For example:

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

It runs on as many threads as half your cores, four at most (`Math.min(Math.floor(os.cpus().length / 2), 4)`), or as many as `--threads` says.

In a terminal it shows the live task list of [`sail build`](./building#progress-and-summary): a row per app as it ends (`✔ app1  820 ms`), JavaScript apps as skipped, a failed app with its output and error. Every app runs even when one fails, but then `.mariner/mariner.d.ts` is left as it was and the exit code is `1`. Without a terminal it prints plain lines (`done     app1     820 ms`), failures on stderr.
