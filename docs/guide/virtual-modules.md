# Imports Between Apps

An app can use code from another app: a store, a helper, a constant. You import it from `navigator:` and the app's name, without knowing where that app lives:

```ts
import { formatPrice } from 'navigator:catalog'
```

<Diagram label="Orders imports formatPrice from navigator:catalog. In the browser, the import loads catalog's navigator.js, the same file the page loads for catalog itself.">
  <Flow>
    <Box kind="orders" title="orders" note="import … from 'navigator:catalog'" />
    <Arrow label="loads" />
    <Box kind="file" title="navigator.js" note="the file catalog's own tag loads" />
    <Arrow back />
    <Box kind="catalog" title="catalog" note="exports it" />
  </Flow>
</Diagram>

The other app stays an app of its own. You can deploy catalog again without building orders, as long as it still exports `formatPrice`.

## Share Something

Export it from the app's `navigator.ts`, next to the navigator:

```ts
// shared/navigator.ts
import { createPinia } from 'pinia'

export const pinia = createPinia()
```

Another app imports it by name:

```ts
// app1/navigator.ts
import { createVueNavigator } from 'mariner-fe/navigator/vue'
import { pinia } from 'navigator:shared'
import App from './src/App.vue'

export const navigator = createVueNavigator(App, { setup: (app) => app.use(pinia) })
```

Only what `navigator.ts` exports can be imported:

```ts
// shared/navigator.ts
export const pinia = createPinia() // ✅ importable
export const useCounter = defineStore(/* … */) // ✅ importable
export const navigator = createVueNavigator(App) // ✅ importable

// shared/src/utils.ts
export const helper = () => {} // ❌ not importable by other apps
```

A store works across apps only when they use one copy of its library: [share](./shared-dependencies) `vue` and `pinia`. For state that apps in different frameworks read, use [Lighthouse](./lighthouse), which needs no import between them.

## Lazy Imports

`import()` works as well. The other app's code then loads only when you need it:

```ts
const { shout } = await import('navigator:lazy')
```

The browser fetches `/lazy/navigator.js` when that line runs.

## Type Safety

Your editor knows what the other apps export once you generate the types:

```bash
sail generate
```

`sail dev` keeps them up to date while you work. They are in the workspace's `.mariner/mariner.d.ts`, which is generated: do not edit it. See [Type Generation](./type-generation).

## Before You Deploy

A deployed app can lose an export that another one imports. [`sail check`](./check) compares what the built apps import with what the others export, and fails before your visitors find out.

## Good to Know

- **The name** is the app's `mariner` name in lower case, with hyphens: `navigator:my-app`, not `navigator:My App`. `navigator:Shared` is not `navigator:shared`.
- **Not itself**: an app cannot import from its own navigator.
- **No circles**: `app1` importing `app2`, which imports `app1`, causes errors when the page runs.
- **ES modules only**: there is no `require('navigator:shared')`.

## Advanced

### How an Import Is Resolved

In the code the browser runs, a `navigator:` import is a plain URL or a bundled file. Which one depends on the [fleet](./fleets) the two apps are in:

| The other app is               | In `sail dev`                                         | In a build                                                  |
| ------------------------------ | ----------------------------------------------------- | ----------------------------------------------------------- |
| anywhere else (the usual case) | `http://localhost:3000/{rootBase}/{app}/navigator.js` | `/{rootBase}/{app}/navigator.js`, loaded when the page runs |
| in the same **shared** fleet   | its `navigator.ts`, in the same Vite server           | its `navigator.ts`, bundled; shared code goes into chunks   |

So inside a shared fleet an import costs no request of its own, and between fleets the apps stay separate. An isolated app can import from a shared fleet's app and the other way round: each has the same URL.

#### Dev Mode (Isolated)

Each app has its own Vite dev server, so the import resolves to a live module with hot updates. The `resolve-virtual-navigators` plugin does it in two hooks:

1. **`config`** adds `navigator:*` to `optimizeDeps.exclude`, so Vite does not pre-bundle imports of other apps.
2. **`resolveId`** resolves the import to an external full URL, `{server.origin}/{rootBase}/<name>/navigator.js`.
   - Vite's import analysis keeps a full URL as it is. A root-relative one would get the importing app's own base in front.
   - Mariner's dev server sets `server.origin` for every app.
   - A Rolldown hook filter means only `navigator:*` imports reach the hook.

#### Dev Mode (Shared Fleet)

Apps of one shared fleet have one Vite server, and the `resolveVirtualNavigatorsFleet` variant of the plugin tells the two cases apart:

```ts
// In app1 (shared-vue fleet), importing shared (same fleet):
import { pinia } from 'navigator:shared'
// → /path/to/shared/navigator.ts (a file)

// In app1 (shared-vue fleet), importing app3 (another fleet):
import { utils } from 'navigator:app3'
// → /app3/navigator.js (external, fetched by the browser)
```

#### Build Mode (Isolated)

The import stays in the built code as an external one: the other app's `navigator.js` is expected at that path on the server. With a `rootBase` it is `/{rootBase}/{app}/navigator.js`.

#### Build Mode (Shared Fleet)

The same as in dev: an app of the fleet is bundled, and code they share is extracted into chunks. Every other app is external, at its URL.

### Dependency Pre-bundling

Mariner sets Vite's `optimizeDeps` for both kinds of imports:

- **`optimizeDeps.entries`** points at the navigator file, so Vite finds the app's npm packages (`vue`, `pinia`) and pre-bundles them
- **`optimizeDeps.exclude`** holds the `navigator:*` imports, which are no files
