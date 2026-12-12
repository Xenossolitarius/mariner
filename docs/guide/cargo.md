# Cargo (Server-Side Data)

**Cargo** is Mariner's mechanism for injecting server-side data into microfrontends. A `cargo.ts` file next to your `navigator.ts` exports an async function that runs on the server. The returned data is made available to your app via `useCargo()`.

## Defining Cargo

Create a `cargo.ts` (or `cargo.js`) in your app root, alongside `navigator.ts`:

```ts
// cargo.ts
export const cargo = async () => {
  return {
    greeting: 'Hello from server',
    timestamp: Date.now(),
    features: { darkMode: true, beta: false },
  }
}
```

The `cargo` function has full Node.js access — you can fetch from APIs, query databases, read environment variables, or perform any server-side logic. (Deployed with the [Nitro module](./nitro) to an edge preset, it has what that runtime gives: on Cloudflare Workers, Node's APIs through `nodejs_compat`.)

### Using npm Packages

Import what you need: Node's own modules, and packages such as `pg`, `mysql2`, `mongodb`, `ioredis` or `undici`. For `runtime` and `inline` cargo, `sail build` puts the packages into one file, `cargo.mjs`, so the server needs no `node_modules`:

```ts
// cargo.ts
import { readFile } from 'node:fs/promises'
import pg from 'pg'

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })

export const cargo = async () => {
  const { rows } = await pool.query('select id, name from products')
  const notice = await readFile('/etc/shop/notice.txt', 'utf8')
  return { products: rows, notice }
}
```

Two kinds of packages cannot go into one file, because they load other files next to them when they run:

- **A compiled add-on** (a `.node` file): `better-sqlite3`, `sharp`. Use a package in plain JavaScript (Node has `node:sqlite`), or ask a service of yours that uses the add-on.
- **A package that reads its own data files** from its folder in `node_modules`.

`build` cargo has neither limit: it runs in the build, with your `node_modules`. So does `sail dev`, so try a package you are unsure about with `sail build` and [`sail serve`](./serve-mode).

### Export Formats

The cargo file supports two export styles:

```ts
// Named export (preferred)
export const cargo = async () => ({ greeting: 'Hello' })

// Default export
export default async () => ({ greeting: 'Hello' })
```

Both are equivalent. If both are present, the named `cargo` export takes precedence.

### Code at the Top of the File

The server that runs `runtime` and `inline` cargo (`sail serve`, [`mariner-fe/server`](../api/server), the [Nitro module](./nitro)) imports `cargo.mjs` once per version of the file and calls its function per request. Code at the top level of the module runs once, and what it makes there (a client, a connection pool, a small cache) is shared by the requests; anything that must be fresh per request belongs inside the function. A deployed `cargo.mjs` is a new version: imported again on its next request. In dev and in a `build`, each run starts from a fresh module. A dist dir built by an earlier mariner-fe (3.0.x) keeps its `cargo.js`, and the server runs it as before.

```ts
// cargo.ts
const prices = new PriceClient(process.env.PRICES_URL) // once per version of cargo.mjs

export const cargo = async () => ({ prices: await prices.current() }) // per request
```

### Environment Variables

`process.env` in a cargo is the environment of the process that runs it, at the time it runs:

| Mode                | Whose environment                                                                                                                                                                                                    |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `runtime`, `inline` | The server's, when the cargo runs: `sail serve`, [`mariner-fe/server`](../api/server)'s handler and renderer, the [Nitro module](./nitro)'s server (on Cloudflare Workers, `process.env` comes with `nodejs_compat`) |
| `build`             | The build's: the cargo runs once in `sail build`, and what it read is in the app's code until the next build                                                                                                         |
| `page`              | None in a build (no cargo is built); its sample `cargo.ts` reads `sail dev`'s                                                                                                                                        |
| Dev (every mode)    | `sail dev`'s                                                                                                                                                                                                         |

So a `runtime` or `inline` cargo takes its secrets and URLs from where it is deployed: the build needs none of them, and one build runs against staging and production alike. `cargo.mjs` keeps `process.env` (and `globalThis.process.env`) as you wrote it; only `process.env.NODE_ENV` is replaced, with the build's (`production` under `sail build`), as in the app's code. Inside the function or at the top of the file, it is the server's either way.

`import.meta.env` is different: it is always the build's (the mode, and the `MARINER_` variables of the [`.env` files](./environment)), replaced as the code is built, in every mode.

```ts
// cargo.ts (runtime): API_URL and API_TOKEN are the server's, set where sail serve runs
export const cargo = async () => {
  const response = await fetch(`${process.env.API_URL}/flags`, {
    headers: { Authorization: `Bearer ${process.env.API_TOKEN}` },
  })
  return response.json()
}
```

### Return Value Requirements

The cargo function must return **JSON-serializable data**. The result is serialized with `JSON.stringify`: into the app's code (`build`), or into the response that carries it (`runtime`, `inline`).

```ts
// ✅ Valid return values
return { name: 'Alice', age: 30 } // objects
return [1, 2, 3] // arrays
return 'hello' // strings
return { nested: { deep: { value: true } } } // nested objects
return null // null

// ❌ Invalid return values (will fail or lose data)
return { handler: () => {} } // functions are not serializable
return { data: new Map() } // Map/Set are not serializable
return { ref: circularRef } // circular references throw
return { sym: Symbol('x') } // symbols are dropped
return { date: new Date() } // Date becomes a string (may be unexpected)
```

## Consuming Cargo with `useCargo()`

Import `useCargo` from `mariner-fe/navigator` and call it anywhere in your app:

```ts
// navigator.ts
import { useCargo } from 'mariner-fe/navigator'
import { createVueNavigator } from 'mariner-fe/navigator/vue'
import App from './src/App.vue'

export const cargo = useCargo()

export const navigator = createVueNavigator(App)
```

`useCargo()` works in any file within the project — `navigator.ts`, Vue components, React components, nested utility modules. The Mariner build plugin detects the call and transforms it.

### TypeScript Generics

Type the return value with a generic parameter:

```ts
type CargoData = {
  greeting: string
  timestamp: number
  features: { darkMode: boolean; beta: boolean }
}

export const cargo = useCargo<CargoData>()
```

This gives you full type safety when accessing cargo properties. The generic parameter is purely compile-time — it doesn't affect runtime behavior.

### Singleton Behavior

`useCargo()` is a **singleton per app**. No matter how many times or in how many files you call it, every call returns the same data. The cargo function runs once per page load (dev, and `runtime`/`inline` on `sail serve`) or once per build (`build`). The data belongs to the app's module, not to a mount: every instance of the app on a page (each `mount`, each [island](./islands)) sees the same cargo. Per-instance input goes in the [props](./navigators#mounting-updating-and-unmounting).

```ts
// navigator.ts
const cargo1 = useCargo() // same data

// src/App.vue
const cargo2 = useCargo() // same data — same reference
```

### Server-Rendered Apps

An app built with [`ssr: true`](./ssr-apps#cargo-one-page-view-one-value) (experimental) renders on a server with one page view's cargo, which the page embeds once in its head (`<script type="application/json" data-mariner="cargo" data-app="{app}">`). In the browser its `useCargo()` reads that script first, and takes its mode's delivery only on a page without it (`runtime` then loads `cargo-data.js` with a dynamic import). On the server, `runtime`, `inline` and `page` cargo are read when `useCargo()` is called, so call it in a component, not at a module's top level: the build warns (`ssr-cargo`) about a top-level call. The backend can give the cargo itself, in the render call, instead of a run: [Cargo from the backend](./ssr-cargo).

## Cargo Modes

In `sail dev` the cargo runs on every page load. A build delivers it one of four ways, the app's **cargo mode**:

| Mode              | When the cargo runs                  | Where the page gets the data                                                    | Needs `sail serve`  |
| ----------------- | ------------------------------------ | ------------------------------------------------------------------------------- | ------------------- |
| `build` (default) | Once, in `sail build`                | In the code of `navigator.js`, frozen until the next build                      | No: any static host |
| `runtime`         | On every request for `cargo-data.js` | `/{app}/cargo-data.js`, a module `navigator.js` imports                         | Yes                 |
| `inline`          | On every request for `navigator.js`  | The first line of `navigator.js`, filled in per request                         | Yes                 |
| `page`            | Never: the page gives it             | The page's `<script type="application/json" data-mariner="cargo">`, else `null` | No: any static host |

An app sets its own mode in its `mariner.config`, and `sail build --cargo <mode>` (or `SAIL_CARGO`) is the mode of the apps that set none:

```ts
// mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'

export default defineMarinerConfig({
  mariner: 'pricing',
  cargo: { mode: 'inline' }, // wins over sail build --cargo
})
```

```bash
sail build --all                  # every app without cargo.mode: build
sail build --all --cargo runtime  # every app without cargo.mode: runtime; pricing stays inline
```

So apps with different needs build together, and an app whose data must be fresh stays so whatever the command line says. A `cargo.mode` that is not one of the four fails that app's build (`cargo.mode must be one of build, runtime, inline, page, got "…"`), and [`sail doctor`](../api/cli#sail-doctor) reports it before you build. An app without a `cargo.ts` has no mode (`cargo: null` in its manifest), unless its mode is `page`, which needs none.

After a build that has `runtime` or `inline` apps, `sail build` names them: `cargo per request on sail serve: pricing (inline), app2 (runtime)`; and its `page` apps: `cargo from the page: shop (…)`. Its `--json` report gives each app's `cargo`.

### Choosing a Mode

| You need                                                              | Mode                 |
| --------------------------------------------------------------------- | -------------------- |
| Data known at deploy time (build metadata, environment URLs, content) | `build`              |
| A static host or a CDN with no server of yours                        | `build`              |
| Fresh data on each page load, and `navigator.js` cached (revalidated) | `runtime`            |
| Fresh data in the same request as the code, no second module          | `inline`             |
| Data your backend already has for the page (the user, the cart)       | `page`               |
| The import map's integrity for the app's entry module                 | `build` or `runtime` |

### What Each Mode Costs

| Mode      | Requests for an app's first module                                           | Caching of `navigator.js`                          | Server work per page load |
| --------- | ---------------------------------------------------------------------------- | -------------------------------------------------- | ------------------------- |
| `build`   | `navigator.js`                                                               | `no-cache` + `ETag`: a `304` when unchanged        | None                      |
| `runtime` | `navigator.js` and `cargo-data.js` (`no-store`), in parallel with the island | `no-cache` + `ETag`: a `304` when unchanged        | One cargo run             |
| `inline`  | `navigator.js` alone                                                         | `no-store`, no `ETag`: the whole module every load | One cargo run             |
| `page`    | `navigator.js`; the data is in the page                                      | `no-cache` + `ETag`: a `304` when unchanged        | None of Mariner's         |

The app's other modules (lazy chunks, assets, `_shared/`) are content-hashed and `immutable` in every mode: only the first module differs.

- **`build`**: nothing at runtime. The data is as old as the build.
- **`runtime`**: one more request, for a small module. Without help it would start only once `navigator.js` has loaded and its imports are known (a waterfall). [`<mariner-island>`](./islands) avoids that: a build's `importmap.js` tells the page each app's mode (`window.__MARINER__.cargo`), and the island adds `<link rel="modulepreload">` for a `runtime` app's `cargo-data.js` as it starts importing `navigator.js`, with the credentials mode (`crossorigin`) and the nonce of its own script tag, so the navigator's import reuses what the preload fetched (one request, sent with the same cookies). A page that loads `navigator.js` without the island, or without `importmap.js`, gets the waterfall.
- **`inline`**: no second request, but `navigator.js` is never cached: each page load downloads the whole module (keep its code small: what is not needed at once can be a lazy `import()`, which stays cached). No [integrity](./import-maps#with-the-map) can be claimed for a module that changes per request: the manifest and the import maps list none for an inline app's `navigator.js`.
- **`page`**: no request and no run: the page carries the data, so it is as fresh as the page (and cached as the page is).

### Static Hosting

Only `build` cargo works without Mariner's handler (`sail serve`, [`mariner-fe/server`](../api/server), or the [Nitro module](./nitro), experimental). On a static host (or a CDN in front of the dist dir with no handler behind it):

| Mode      | What the app gets                                                                                                              |
| --------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `build`   | Its data, as built                                                                                                             |
| `runtime` | Nothing: `cargo-data.js` does not exist, so the import fails and `navigator.js` does not load (an `import` error on an island) |
| `inline`  | `null`: `navigator.js` is served as built, its first line `const __MARINER_CARGO__=/*mariner:cargo*/null;`                     |
| `page`    | What the page embeds, else `null`: Mariner's handler adds nothing either                                                       |

The exception is a page with the app's [prerendered HTML](./prerendering) (experimental): `sail build --prerender` runs the cargo once, whatever its mode, and the app reads the data from the page.

`sail build` says so after a build with `runtime` or `inline` apps, and so does [`sail doctor`](../api/cli#sail-doctor) for a built dir. An inline release's copy of `navigator.js` (`navigator-[hash].js`, kept for [rollback](./releases)) is the same: `null` on a static host, the release's data from the handler.

The handler can sit in front of the static host instead of replacing it ([at the edge](./releases#at-the-edge): `createMarinerHandler({ origin })`, or the Nitro module's `origin`). It reads the files from the host, but never a `cargo.mjs`: `runtime` and `inline` cargo run only from the cargo modules the server was given (bundled with it), and are `null` without them. Don't upload `cargo.mjs` files (or the `cargo.js` of a dir an earlier mariner-fe built) to a public host: they are server code, and a static host serves whatever it has.

### `build`

1. The cargo function runs once, during the app's build (through Vite's module runner, with the app's `MARINER_*` env)
2. The returned data is JSON-stringified
3. The virtual module becomes `export default {"greeting":"Hello",...}`
4. It is bundled into the app's code

The data is **frozen at build time**. Changing the cargo function, or the data it reads, requires a rebuild. No `cargo.mjs` is written.

### `runtime`

1. The cargo virtual module becomes an import of `/{rootBase}/{app}/cargo-data.js`
2. The cargo function is **not** executed during the build
3. Instead, `cargo.ts` is built separately to `dist/{rootBase}/{app}/cargo.mjs`
4. `sail serve` answers `/{app}/cargo-data.js` by running `cargo.mjs` for that request:

```js
// What the browser receives for /app1/cargo-data.js
export default { greeting: 'Hello', timestamp: 1711234567890 }
```

The navigator code never contains the data, so it stays the same from request to request (`no-cache`, revalidated with its `ETag`). Only `cargo-data.js` is fetched fresh (`Cache-Control: no-store`, `Vary: Origin, Cookie, Mariner-Release`).

To run the cargo less often than once per request, put a cache in front of `cargo-data.js` that keys what the release choice reads (the `mariner_release` cookie and `Mariner-Release` header with overrides on, the `mariner_seed` cookie when the app has a canary): a [Nitro cache rule](./nitro#cache-rules-and-mariner-s-headers) does, and then Mariner leaves `Cache-Control` to it. Never let a CDN keep `cargo-data.js` by URL alone while the choice depends on cookies: it would give one browser's release, and its data, to another.

### `inline`

1. The build puts one line before the app's code in `navigator.js`: `const __MARINER_CARGO__=/*mariner:cargo*/null;` (the app's sourcemap moves a line down with it), and the cargo module reads that constant
2. The cargo function is **not** executed during the build; `cargo.ts` is built to `dist/{rootBase}/{app}/cargo.mjs`
3. For each request of `navigator.js`, `sail serve` runs `cargo.mjs` and puts the data, as a JavaScript literal, in place of `/*mariner:cargo*/null` on that first line, and only there: the rest of the module is sent byte for byte as built

```js
// What the browser receives for /app1/navigator.js (first line)
const __MARINER_CARGO__ = { greeting: 'Hello', timestamp: 1711234567890 }
```

The data is the cargo's JSON (`JSON.stringify`), which is a valid JavaScript literal; U+2028 and U+2029 are escaped as ` `/` ` for older engines. `</script>` in the data is harmless: the module is a file of its own, never HTML. The response is `Cache-Control: no-store` with `Vary: Origin, Cookie, Mariner-Release`, and no `ETag`.

An inline app's code stays at `navigator.js` in every build: with `--import-map` it gets no pointer and no content-hashed entry, and the map names `navigator.js` (no integrity) as `navigator:{app}`. Its [releases](./releases) keep a hashed copy for rollbacks, but pages always load `navigator.js`, where `sail serve` fills in the data of the release the request runs (the import map's URL for it carries a canary's seed or an override, `navigator.js?mariner_seed=…`, as a module script of another origin sends no cookies).

::: tip
Each app's data is a constant of its own module (`inline`), or its own `cargo-data.js` (`runtime`): nothing is placed on `globalThis`, so data never leaks between navigators loaded on the same page.
:::

### `page`

The page gives the cargo (experimental, with [server rendering](./ssr-cargo)): the backend puts it in the render call (`cargo: { shop: … }`), which renders the app's islands with it and embeds it in the head part, or writes the script itself (the [Laravel package](./laravel#cargo-from-the-backend)'s `Mariner::cargo()` does both). The app needs no `cargo.ts`:

1. `useCargo()` reads the page's `<script type="application/json" data-mariner="cargo" data-app="{app}">`, once; without one it is `null` (JSON that does not parse is `null` too, with a console error). Nothing is imported
2. On the server (an [`ssr` app](./server-rendering)'s module) it is the render call's value, else the context's, else `null`
3. No `cargo.mjs` is written and no data is built in: `cargo-data.js` is a `404`, and the manifest says `cargo: 'page'`

The page writes the script before the app's code runs (in its head), and as JSON that never ends the script: `<`, U+2028 and U+2029 escaped (`embeddedCargo(app, data, nonce?)` from [`mariner-fe/server`](../api/server#embeddedcargo) writes it). A client-only island reads it the same way, so a page without a render service can give an app its cargo too.

A `cargo.ts` next to a `page` app is **sample data for `sail dev`**: dev runs it for a page that embeds no cargo (the preview pages, a host page without the script), so the app has something to show while you work on it. Builds ignore it: it is never built, never deployed, never run. [`sail doctor`](../api/cli#sail-doctor) says so.

### Dev

`sail dev` runs every app's cargo on every page load, whatever its mode: the mode decides only what a build does. A `page` app reads the page's script first, and runs its sample `cargo.ts` only without one. Dev's `importmap.js` notes no modes, so islands preload nothing.

## How It Works Under the Hood

The `resolve-cargo` Vite plugin (in dev and in every build):

1. Finds every `useCargo()` call in your source files (including generic variants like `useCargo<T>()`)
2. Determines which project the file belongs to (by matching the file path against project roots)
3. Replaces `useCargo()` with an import from the virtual module `virtual:mariner-cargo`
4. The virtual module is the cargo data (dev, `build`), a re-export of `cargo-data.js` (`runtime`), or `export default __MARINER_CARGO__` (`inline`)

### Transform Example

Your source code:

```ts
import { useCargo } from 'mariner-fe/navigator'
const data = useCargo<MyType>()
```

After the plugin transforms it:

```ts
import __mariner_cargo__ from 'virtual:mariner-cargo?root=/path/to/app'
const data = __mariner_cargo__
```

The `useCargo` import is removed and the call is replaced with the virtual module's default export.

::: info
Each app has its own cargo data. The plugin scopes cargo by project root, so there is no cross-contamination between microfrontends. Even when multiple apps are loaded on the same page, each gets its own module-scoped cargo constant.
:::

### Dev Mode Details

In dev mode, the cargo plugin:

1. Finds the app's `cargo.ts` or `cargo.js` file
2. Runs it through Vite's module runner ([`runnerImport`](https://vite.dev/guide/api-javascript#runnerimport)), in a fresh module graph each time
3. Calls the exported `cargo` function (or default export)
4. Serializes the result as `export default { ... }`
5. Returns this as the virtual module content, and watches every file the cargo ran

The module runner resolves imports the way Vite does: the cargo can import TypeScript files without an extension, and read `import.meta.env`.

Every page load runs the cargo again, so live data stays live:

- Vite would keep the module's code until something invalidated it.
- Instead, when the browser asks again for cargo data it already got, the plugin drops the module first.

Each load runs the cargo once. When Vite prepares the module ahead of the browser, that result is the one the page gets.

When `cargo.ts` or any file it imports changes, the page reloads by itself, and the cargo runs with the new code.

## Error Handling

### Cargo Function Throws

If the cargo function throws an error, the behavior depends on the mode:

| Where             | Behavior                                                                                                                      |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Dev               | `useCargo()` returns `null`. A warning with the error is logged to the terminal, and the next page load runs the cargo again. |
| `build`           | `useCargo()` returns `null`. The build warns and continues without cargo data.                                                |
| `runtime` (serve) | `cargo-data.js` answers `export default null`. `useCargo()` returns `null`.                                                   |
| `inline` (serve)  | `navigator.js` starts `const __MARINER_CARGO__=null;`. `useCargo()` returns `null`.                                           |

Data JSON cannot hold (a `BigInt`, a cycle) is a failure too: `null`. In all cases, the app continues to function — cargo failures are non-fatal.

### Missing Cargo File

If `cargo.ts` does not exist:

- `useCargo()` returns `null`
- No error is thrown
- The app works normally without server-side data

### Defensive Coding

Always handle the case where cargo data might be missing:

```ts
const cargo = useCargo<MyData>()

// Use optional chaining and defaults
const greeting = cargo?.greeting ?? 'Welcome'
const darkMode = cargo?.features?.darkMode ?? false
```

## Cargo or Props

Both give an app data from the server, but different data:

|                          | Cargo                                                            | [Props](./islands#props)                                        |
| ------------------------ | ---------------------------------------------------------------- | --------------------------------------------------------------- |
| Comes from               | The app's own `cargo.ts`, run by Mariner (build or `sail serve`) | The host page: its template, or a script setting `island.props` |
| Belongs to               | The app's module: every instance on the page sees the same       | One mount: each island has its own                              |
| Changes                  | Per build, or per page load (`runtime`, `inline`)                | Any time: an update keeps the app's state                       |
| Knows the page's request | No: the cargo function takes no arguments                        | Yes: the host's template has the request, the user, the session |

Use props for what the host page knows (the product on this page, the user's locale, a CSRF token for a form). Use cargo for what the app needs whatever page it is on (its configuration, flags, data from its own backend). Neither is secret: props are in the page's source, and cargo is in a module any visitor can fetch.

## Cargo in Cross-App Imports

Cargo data can be exported from the navigator and consumed by other apps:

```ts
// app1/navigator.ts
export const cargo = useCargo<{ apiUrl: string }>()
```

```ts
// app2/navigator.ts
import { cargo } from 'navigator:app1'
console.log(cargo?.apiUrl) // access app1's cargo from app2
```

This is useful for sharing configuration or feature flags across microfrontends without duplicating the cargo function.

## Use Cases

| Scenario                               | Approach                                                                    |
| -------------------------------------- | --------------------------------------------------------------------------- |
| Feature flags from a flag service      | `runtime` or `inline` (evaluated on each page load)                         |
| Prices, stock, anything time-sensitive | `runtime` or `inline`                                                       |
| API endpoints by environment           | `build` (different `.env` per environment)                                  |
| Static content (about page)            | `build` (data doesn't change between deploys)                               |
| Build metadata (git hash)              | `build` (frozen at deploy)                                                  |
| The signed-in user, the page's product | [Props](./islands#props) from the host page: cargo does not see the request |

See [Serve Mode](./serve-mode) for the full production workflow.

## File Structure

```
my-app/
  mariner.config.ts
  navigator.ts       # exports navigator + useCargo()
  cargo.ts           # exports cargo = async () => ({ ... })
  src/
    App.vue
```

::: warning
If `cargo.ts` does not exist or does not export a valid function, `useCargo()` will return `null`. Make sure the file exports either a named `cargo` function or a default export.
:::
