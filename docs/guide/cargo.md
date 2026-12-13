# Cargo: Data From the Server

An app often needs data from a server before it can show anything: prices, feature flags, an API's address. **Cargo** is that data. You write a function that runs on the server, and read its result in the app:

```ts
// cargo.ts, next to navigator.ts: runs on the server
export const cargo = async () => {
  const response = await fetch('https://api.example.com/flags')
  return { greeting: 'Ahoy', flags: await response.json() }
}
```

```ts
// anywhere in the app: runs in the browser
import { useCargo } from 'mariner-fe/navigator'

const cargo = useCargo<{ greeting: string; flags: Record<string, boolean> }>()
cargo?.greeting // 'Ahoy'
```

<Diagram label="cargo.ts runs on the server, reads your API, database or environment, and its result arrives in the app through useCargo.">
  <Flow>
    <Box title="API, database, files" note="whatever you read" />
    <Arrow />
    <Box kind="mariner" title="cargo.ts" note="runs on the server" />
    <Arrow label="JSON" />
    <Box kind="catalog" title="useCargo()" note="in the browser" />
  </Flow>
</Diagram>

The function's code never reaches the browser, only what it returns. That is all of it: no request to write, no loading state. In `sail dev` the function runs on every page load, and again when you edit it.

## Use It in a Component

`useCargo()` works in any file of the app:

::: code-group

```vue [Vue]
<script setup lang="ts">
import { useCargo } from 'mariner-fe/navigator'

const cargo = useCargo<{ greeting: string }>()
</script>

<template>
  <h1>{{ cargo?.greeting ?? 'Welcome' }}</h1>
</template>
```

```tsx [React]
import { useCargo } from 'mariner-fe/navigator'

export function Greeting() {
  const cargo = useCargo<{ greeting: string }>()
  return <h1>{cargo?.greeting ?? 'Welcome'}</h1>
}
```

```ts [Plain JavaScript]
import { defineNavigator, resolveTarget, useCargo } from 'mariner-fe/navigator'

const cargo = useCargo<{ greeting: string }>()

export const navigator = defineNavigator({
  mount(target) {
    const element = resolveTarget(target)
    element.textContent = cargo?.greeting ?? 'Welcome'
    return { update() {}, unmount: () => element.replaceChildren() }
  },
})
```

:::

- **Every call gives the same data.** The cargo belongs to the app, not to one place on the page: two islands of one app see the same cargo.
- **It can be `null`**: when the function failed, or there is no `cargo.ts`. The app still runs, so write a default, as above.

## Cargo Modes

When does the function run once the app is built? You choose, with the app's **cargo mode**:

<CargoModes />

Start with `build`, the default: it needs no server. Take `runtime` when the data must be fresh on each page load.

An app sets its mode in its `mariner.config`:

```ts
// mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'

export default defineMarinerConfig({
  mariner: 'pricing',
  cargo: { mode: 'runtime' },
})
```

Or you set it for all apps that do not say it themselves:

```bash
sail build --all --cargo runtime
```

`runtime` and `inline` need [`sail serve`](./serve-mode) (or Mariner's handler in [a server of yours](../api/server/)). `page` is for [server rendering](./ssr-cargo), where your backend has the data already. [Choosing a Mode](#choosing-a-mode) compares them in detail.

## Cargo or Props

Both give an app data from a server. The question is who knows it:

- **The page knows it**: the product on this page, the visitor's language, a token for a form. Pass it as [props](./islands#props).
- **The app needs it on every page**: its settings, its flags, data from its own backend. Make it cargo.

|                   | Cargo                                             | [Props](./islands#props)                                    |
| ----------------- | ------------------------------------------------- | ----------------------------------------------------------- |
| Comes from        | The app's own `cargo.ts`                          | Your page: its template, or a script setting `island.props` |
| Belongs to        | The app: every instance on the page sees the same | One mount: each island has its own                          |
| Changes           | Per build, or per page load (`runtime`, `inline`) | Any time: an update keeps the app's state                   |
| Knows the visitor | No: the function takes no arguments               | Yes: the template has the request, the user, the session    |

Neither is secret: props are in the page's source, and cargo is in a file any visitor can fetch.

## What the Function Can Do

Anything Node can: fetch, query a database, read files and environment variables.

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

- **It returns JSON**: objects, arrays, strings, numbers, booleans, `null`. A function, a `Map` or a `Date` does not survive ([the details](#return-value-requirements)).
- **It takes no arguments.** It does not know who is visiting. For that, use [props](#cargo-or-props), or the [`page` mode](#page).
- **What it returns is public.** Anyone can read it in the browser. Keep the token in the function, and return only what it fetched.

## When It Fails

A cargo that fails never takes the page down. `useCargo()` gives `null`, and the app shows its defaults:

```ts
const cargo = useCargo<MyData>()

const greeting = cargo?.greeting ?? 'Welcome'
const darkMode = cargo?.features?.darkMode ?? false
```

| Where             | What happens when the function throws                                             |
| ----------------- | --------------------------------------------------------------------------------- |
| Dev               | A warning with the error in the terminal. The next page load runs the cargo again |
| `build`           | The build warns and goes on                                                       |
| `runtime` (serve) | `cargo-data.js` answers `export default null`                                     |
| `inline` (serve)  | `navigator.js` starts with `const __MARINER_CARGO__=null;`                        |

Data JSON cannot hold (a `BigInt`, a cycle) counts as a failure in `runtime` and `inline`. In `build` mode it fails the app's build. Without a `cargo.ts`, or with one that exports no function, `useCargo()` is `null` too, with no error.

## Advanced

### Choosing a Mode

| You need                                                              | Mode                 |
| --------------------------------------------------------------------- | -------------------- |
| Data known when you build: content, a git hash, an environment's URLs | `build`              |
| A static host or a CDN, with no server of yours                       | `build`              |
| Flags, prices, stock: fresh on each page load, with the code cached   | `runtime`            |
| The same, in one request with the code                                | `inline`             |
| Data your backend already has for the page (the user, the cart)       | `page`               |
| The import map's integrity for the app's entry module                 | `build` or `runtime` |

In a table, by what happens:

| Mode              | When the cargo runs                  | Where the page gets the data                                                    | Needs `sail serve`  |
| ----------------- | ------------------------------------ | ------------------------------------------------------------------------------- | ------------------- |
| `build` (default) | Once, in `sail build`                | In the code of `navigator.js`, frozen until the next build                      | No: any static host |
| `runtime`         | On every request for `cargo-data.js` | `/{app}/cargo-data.js`, a module `navigator.js` imports                         | Yes                 |
| `inline`          | On every request for `navigator.js`  | The first line of `navigator.js`, filled in per request                         | Yes                 |
| `page`            | Never: the page gives it             | The page's `<script type="application/json" data-mariner="cargo">`, else `null` | No: any static host |

An app's own `cargo.mode` wins over `sail build --cargo` (or `SAIL_CARGO`), which is the mode of the apps that set none:

```bash
sail build --all                  # every app without cargo.mode: build
sail build --all --cargo runtime  # every app without cargo.mode: runtime; the others keep theirs
```

- **A wrong mode** fails that app's build (`cargo.mode must be one of build, runtime, inline, page, got "…"`), and [`sail doctor`](../api/cli/check#sail-doctor) reports it before you build.
- **An app without a `cargo.ts`** has no mode (`cargo: null` in its manifest), unless its mode is `page`, which needs none.
- **After a build**, `sail build` names the apps that need a server, `cargo per request on sail serve: pricing (inline), app2 (runtime)`, and its `page` apps, `cargo from the page: shop (…)`. Its `--json` report gives each app's `cargo`.

### What Each Mode Does

#### `build`

1. The cargo function runs once, during the app's build (through Vite's module runner, with the app's `MARINER_*` env)
2. The returned data is JSON-stringified
3. The virtual module becomes `export default {"greeting":"Hello",...}`
4. It is bundled into the app's code

The data is **frozen at build time**. Changing the cargo function, or the data it reads, requires a rebuild. No `cargo.mjs` is written.

#### `runtime`

1. The cargo virtual module becomes an import of `/{rootBase}/{app}/cargo-data.js`
2. The cargo function is **not** executed during the build
3. Instead, `cargo.ts` is built separately to `dist/{rootBase}/{app}/cargo.mjs`
4. `sail serve` answers `/{app}/cargo-data.js` by running `cargo.mjs` for that request:

```js
// What the browser receives for /app1/cargo-data.js
export default { greeting: 'Hello', timestamp: 1711234567890 }
```

The navigator code never contains the data, so it stays the same from request to request (`no-cache`, revalidated with its `ETag`). Only `cargo-data.js` is fetched fresh (`Cache-Control: no-store`, `Vary: Origin, Cookie, Mariner-Release`).

To run the cargo less often than once per request, put a cache in front of `cargo-data.js`. Its key must hold what chooses the [release](./releases): the `mariner_seed` cookie when the app has a canary, and with overrides on the `mariner_release` cookie and the `Mariner-Release` header. A [Nitro cache rule](./nitro#cache-rules-and-mariner-s-headers) can do that, and then Mariner leaves `Cache-Control` to it. Never let a CDN keep `cargo-data.js` by URL alone while the choice depends on cookies: it would give one browser's release, and its data, to another.

#### `inline`

1. The build puts one line before the app's code in `navigator.js`: `const __MARINER_CARGO__=/*mariner:cargo*/null;` (the app's sourcemap moves a line down with it), and the cargo module reads that constant
2. The cargo function is **not** executed during the build; `cargo.ts` is built to `dist/{rootBase}/{app}/cargo.mjs`
3. For each request of `navigator.js`, `sail serve` runs `cargo.mjs` and puts the data, as a JavaScript literal, in place of `/*mariner:cargo*/null` on that first line, and only there: the rest of the module is sent byte for byte as built

```js
// What the browser receives for /app1/navigator.js (first line)
const __MARINER_CARGO__ = { greeting: 'Hello', timestamp: 1711234567890 }
```

The data is the cargo's JSON (`JSON.stringify`), which is a valid JavaScript literal; U+2028 and U+2029 are escaped as `\u2028` and `\u2029` for older engines. `</script>` in the data is harmless: the module is a file of its own, never HTML. The response is `Cache-Control: no-store` with `Vary: Origin, Cookie, Mariner-Release`, and no `ETag`.

An inline app's code stays at `navigator.js` in every build. With `--import-map` it gets no pointer and no content-hashed entry, and the map names `navigator.js` (no integrity) as `navigator:{app}`.

Its [releases](./releases) keep a hashed copy for rollbacks, but pages always load `navigator.js`, where `sail serve` fills in the data of the release the request runs. A module script of another origin sends no cookies, so the import map's URL carries a canary's seed or an override: `navigator.js?mariner_seed=…`.

::: tip
Each app's data is a constant of its own module (`inline`), or its own `cargo-data.js` (`runtime`): nothing is placed on `globalThis`, so data never leaks between navigators loaded on the same page.
:::

#### `page`

The page gives the cargo (experimental, with [server rendering](./ssr-cargo)). Your backend puts it in the render call (`cargo: { shop: … }`), which renders the app's islands with it and embeds it in the page's head. Or it writes the script itself. The [Laravel package](./laravel#cargo-from-the-backend)'s `Mariner::cargo()` does both. The app needs no `cargo.ts`:

1. `useCargo()` reads the page's `<script type="application/json" data-mariner="cargo" data-app="{app}">`, once; without one it is `null` (JSON that does not parse is `null` too, with a console error). Nothing is imported
2. On the server (an [`ssr` app](./server-rendering)'s module) it is the render call's value, else the context's, else `null`
3. No `cargo.mjs` is written and no data is built in: `cargo-data.js` is a `404`, and the manifest says `cargo: 'page'`

The page writes the script before the app's code runs (in its head), and as JSON that never ends the script: `<`, U+2028 and U+2029 escaped (`embeddedCargo(app, data, nonce?)` from [`mariner-fe/server`](../api/server/rendering#embeddedcargo) writes it). A client-only island reads it the same way, so a page without a render service can give an app its cargo too.

A `cargo.ts` next to a `page` app is **sample data for `sail dev`**: dev runs it for a page that embeds no cargo (the preview pages, a host page without the script), so the app has something to show while you work on it. Builds ignore it: it is never built, never deployed, never run. [`sail doctor`](../api/cli/check#sail-doctor) says so.

#### Dev

`sail dev` runs every app's cargo on every page load, whatever its mode: the mode decides only what a build does. A `page` app reads the page's script first, and runs its sample `cargo.ts` only without one. Dev's `importmap.js` notes no modes, so islands preload nothing.

### What Each Mode Costs

| Mode      | Requests for an app's first module                                           | Caching of `navigator.js`                          | Server work per page load |
| --------- | ---------------------------------------------------------------------------- | -------------------------------------------------- | ------------------------- |
| `build`   | `navigator.js`                                                               | `no-cache` + `ETag`: a `304` when unchanged        | None                      |
| `runtime` | `navigator.js` and `cargo-data.js` (`no-store`), in parallel with the island | `no-cache` + `ETag`: a `304` when unchanged        | One cargo run             |
| `inline`  | `navigator.js` alone                                                         | `no-store`, no `ETag`: the whole module every load | One cargo run             |
| `page`    | `navigator.js`; the data is in the page                                      | `no-cache` + `ETag`: a `304` when unchanged        | None of Mariner's         |

The app's other modules (lazy chunks, assets, `_shared/`) are content-hashed and `immutable` in every mode: only the first module differs.

- **`build`**: nothing at runtime. The data is as old as the build.
- **`runtime`**: one more request, for a small module. With [`<mariner-island>`](./islands) and a build's `importmap.js` on the page, it starts together with `navigator.js` ([below](#one-request-after-the-other)).
- **`inline`**: no second request, but `navigator.js` is never cached, so each page load downloads the whole module. Keep its code small: what is not needed at once can be a lazy `import()`, which stays cached. No [integrity](./import-maps#with-the-map) can be claimed for a module that changes per request, so the manifest and the import maps list none for it.
- **`page`**: no request and no run: the page carries the data, so it is as fresh as the page (and cached as the page is).

#### One Request After the Other

Without help, a `runtime` app's `cargo-data.js` would be requested only once `navigator.js` has loaded and its imports are known. The island avoids that wait:

1. A build's `importmap.js` tells the page each app's mode (`window.__MARINER__.cargo`).
2. As the island starts importing `navigator.js`, it adds a `<link rel="modulepreload">` for `cargo-data.js`, with the credentials mode (`crossorigin`) and the nonce of its own script tag.
3. The navigator's import then reuses what the preload fetched: one request, sent with the same cookies.

A page that loads `navigator.js` without the island, or without `importmap.js`, makes the two requests one after the other.

### Static Hosting

Only `build` cargo works without Mariner's handler (`sail serve`, [`mariner-fe/server`](../api/server/), or the [Nitro module](./nitro), experimental). On a static host (or a CDN in front of the dist dir with no handler behind it):

| Mode      | What the app gets                                                                                                              |
| --------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `build`   | Its data, as built                                                                                                             |
| `runtime` | Nothing: `cargo-data.js` does not exist, so the import fails and `navigator.js` does not load (an `import` error on an island) |
| `inline`  | `null`: `navigator.js` is served as built, its first line `const __MARINER_CARGO__=/*mariner:cargo*/null;`                     |
| `page`    | What the page embeds, else `null`: Mariner's handler adds nothing either                                                       |

The exception is a page with the app's [prerendered HTML](./prerendering) (experimental): `sail build --prerender` runs the cargo once, whatever its mode, and the app reads the data from the page.

`sail build` says so after a build with `runtime` or `inline` apps, and so does [`sail doctor`](../api/cli/check#sail-doctor) for a built dir. An inline release's copy of `navigator.js` (`navigator-[hash].js`, kept for [rollback](./releases)) is the same: `null` on a static host, the release's data from the handler.

The handler can sit in front of the static host instead of replacing it ([at the edge](./releases#at-the-edge): `createMarinerHandler({ origin })`, or the Nitro module's `origin`). It reads the files from the host, but never a `cargo.mjs`: `runtime` and `inline` cargo run only from the cargo modules the server was given (bundled with it), and are `null` without them. Don't upload `cargo.mjs` files (or the `cargo.js` of a dir an earlier mariner-fe built) to a public host: they are server code, and a static host serves whatever it has.

### Environment Variables

`process.env` in a cargo is the environment of the process that runs it, when it runs:

| Mode                | Whose environment                                                             |
| ------------------- | ----------------------------------------------------------------------------- |
| `runtime`, `inline` | The server's, on each run                                                     |
| `build`             | The build's. What it read is in the app's code until the next build           |
| `page`              | None in a build (no cargo is built). Its sample `cargo.ts` reads `sail dev`'s |
| Dev (every mode)    | `sail dev`'s                                                                  |

```ts
// cargo.ts (runtime): API_URL and API_TOKEN are the server's, set where sail serve runs
export const cargo = async () => {
  const response = await fetch(`${process.env.API_URL}/flags`, {
    headers: { Authorization: `Bearer ${process.env.API_TOKEN}` },
  })
  return response.json()
}
```

So the build needs none of a `runtime` or `inline` cargo's secrets and URLs, and one build runs against staging and production alike.

- "The server" is `sail serve`, [`mariner-fe/server`](../api/server/)'s handler and renderer, or the [Nitro module](./nitro)'s server (on Cloudflare Workers, `process.env` comes with `nodejs_compat`).
- `cargo.mjs` keeps `process.env` (and `globalThis.process.env`) as you wrote it, inside the function or at the top of the file. Only `process.env.NODE_ENV` is replaced, with the build's (`production` under `sail build`), as in the app's code.
- `import.meta.env` is different: it holds what the app's code gets, the mode and the `MARINER_` variables of the app's [`.env` files](./environment) and of the shell, in every mode and in `sail dev`. In `cargo.mjs` it is the build's, replaced as the code is built, so a server's `.env` file changes nothing there. For a value the server gives at run time, read `process.env`.

### Using npm Packages

Import what you need: Node's own modules, and packages such as `pg`, `mysql2`, `mongodb`, `ioredis` or `undici`. For `runtime` and `inline` cargo, `sail build` puts the packages into one file, `cargo.mjs`, so the server needs no `node_modules`.

Two kinds of packages cannot go into one file, because they load other files next to them when they run:

- **A compiled add-on** (a `.node` file): `better-sqlite3`, `sharp`. Use a package in plain JavaScript (Node has `node:sqlite`), or ask a service of yours that uses the add-on.
- **A package that reads its own data files** from its folder in `node_modules`.

`build` cargo has neither limit: it runs in the build, with your `node_modules`. So does `sail dev`. Try a package you are unsure about with `sail build` and [`sail serve`](./serve-mode).

Deployed with the [Nitro module](./nitro) to an edge preset, the function has what that runtime gives: on Cloudflare Workers, Node's APIs through `nodejs_compat`.

### Code at the Top of the File

Code outside the function runs once, and what it makes there (a client, a connection pool, a small cache) is shared by the requests. Whatever must be fresh per request belongs inside the function:

```ts
// cargo.ts
const prices = new PriceClient(process.env.PRICES_URL) // once per version of cargo.mjs

export const cargo = async () => ({ prices: await prices.current() }) // per request
```

This is how the server runs `runtime` and `inline` cargo: it imports `cargo.mjs` once per version of the file and calls its function per request. A deployed `cargo.mjs` is a new version, imported again on its next request. In dev and in a `build`, each run starts from a fresh module.

A directory built by an earlier mariner-fe (3.0.x) keeps its `cargo.js`, and the server runs it as before.

### Return Value Requirements

The result is serialized with `JSON.stringify`: into the app's code (`build`), or into the response that carries it (`runtime`, `inline`).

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

### Export Formats

The cargo file supports two export styles:

```ts
// Named export (preferred)
export const cargo = async () => ({ greeting: 'Hello' })

// Default export
export default async () => ({ greeting: 'Hello' })
```

Both are equivalent. If both are present, the named `cargo` export takes precedence.

### Server-Rendered Apps

An app built with [`ssr: true`](./ssr-apps#cargo-one-page-view-one-value) (experimental) renders on a server with one page view's cargo, and the page carries that cargo in its head:

```html
<script type="application/json" data-mariner="cargo" data-app="catalog">
  { "greeting": "Ahoy" }
</script>
```

In the browser its `useCargo()` reads that script first. Only on a page without it does the app take its mode's way (`runtime` then loads `cargo-data.js` with a dynamic import).

On the server, `runtime`, `inline` and `page` cargo are read when `useCargo()` is called. So call it in a component, not at a module's top level: the build warns (`ssr-cargo`) about a top-level call.

Your backend can also give the cargo itself, instead of a run: [Cargo from the backend](./ssr-cargo).

### Cargo in Cross-App Imports

An app can export its cargo, and other apps [import it](./virtual-modules). That shares settings or flags without writing the function twice:

```ts
// app1/navigator.ts
export const cargo = useCargo<{ apiUrl: string }>()
```

```ts
// app2/navigator.ts
import { cargo } from 'navigator:app1'
console.log(cargo?.apiUrl) // app1's cargo, from app2
```

### How It Works Under the Hood

The `resolve-cargo` Vite plugin (in dev and in every build):

1. Finds every `useCargo()` call in your source files (including generic variants like `useCargo<T>()`)
2. Determines which project the file belongs to (by matching the file path against project roots)
3. Replaces `useCargo()` with an import from the virtual module `virtual:mariner-cargo`
4. The virtual module is the cargo data (dev, `build`), a re-export of `cargo-data.js` (`runtime`), or `export default __MARINER_CARGO__` (`inline`)

#### Transform Example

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

#### Dev Mode Details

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
