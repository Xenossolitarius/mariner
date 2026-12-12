# Caching per Microfrontend

::: warning Experimental
Server rendering is experimental: what is here may change in a minor release.
:::

Turn this on for an app when its renders cost real CPU and many visitors see the same thing.

An app's islands can have their renders kept by the render service (experimental): the next page view that gives an island the same inputs gets the kept HTML instead of a new render. Most of a server-rendered page's CPU is the apps' own renders, so a kept island costs a lookup instead. Mariner cannot see everything a render reads, so each app opts in with its policy:

```ts
// catalog/mariner.config.ts
export default defineMarinerConfig({
  mariner: 'catalog',
  ssr: { cache: { maxAge: 300, vary: { headers: ['accept-language'], cookies: ['region'] } } },
  plugins: [vue()],
})
```

- **`maxAge`**: how long a render is kept, in seconds (default 60). **`vary`**: the request headers and cookies the render reads (default none). `ssr: { cache: true }` takes both defaults; `ssr: true` and `ssr: {}` keep nothing
- **The release's policy**: the build writes it into the manifest (`"ssr": { …, "cache": { "maxAge": 300, "vary": { "headers": ["accept-language"], "cookies": ["region"] } } }`: header names lower case, names sorted), so a rollback brings its own back. `sail doctor` lists the apps that keep their renders, and warns when a build has another policy than the config (rebuild it)

**The key** is everything Mariner gives the render: the server module (so the release: a deploy, a rollback, a canary's side or an override never share a render), the island's props and `id`, the page's origin, the app's cargo value in the page view (`runtime` and `inline` cargo still runs per page view; only the render is skipped when its value repeats), the app's Lighthouse state and the beacons the import map notes, the Pinia state the context carried, for an app with routes (its manifest has `helm`) the page's path and query, the base and the app's Helm data (its loaders still run per page view), and the headers and cookies `vary` names. In each process the key is that JSON text itself, never a hash of it: two inputs never share a render. In a [store shared between processes](#a-store-shared-between-processes) it is the SHA-256 of the same text, so no cookie's or header's value is written there.

**What the render sees** is only what the key holds: its `context.request` has the page's origin as its URL (with the path and query for an app with routes) and only the headers and cookies `vary` names, so a read of anything else finds nothing instead of keeping one visitor's HTML for the next. What Mariner cannot narrow is the app's to keep out of its render: module-scope state, a `fetch` inside the render, `Date.now()`, `Math.random()`. `maxAge` bounds what slips through, and `sail dev` checks for it ([In `sail dev`](#in-sail-dev)). The renders see the narrowed request whether or not the server keeps them, so an app renders alike with the cache on or off.

**A kept render is replayed**: its HTML, its head tags, what it wrote and read in Lighthouse and its Pinia state go into the page view as if the island had rendered there, so the HTML, the head part (the state and Pinia scripts), `context` and `Cache-Control` are what a render would have given. The island's answer says `"cached": true` (in the JSON, the NDJSON lines and the preview panel's `server-rendered in 1 ms (kept)`). Page views asking for the same render at once wait for one render. **Never kept**: a render that failed, timed out or redirected; props or state that are not JSON; an island of an app whose pinia is made at module scope and shared by its renders; an app that read a route while its manifest has no `helm` (a route handle of another app: its render depends on the URL its key does not hold).

**A call opts out** with `"cache": false` in its input (`renderIslands({ islands, cache: false })`): nothing looked up or kept, and its renders see the whole request. For a page behind a login, or to compare.

**The cache** is the render service's own, in each process: 64 MiB of records by default (`RENDER_CACHE_SIZE`; each `--workers` process its own), the least recently used dropped past it. Size it, or turn it off (the narrowed request stays):

| Where                                         | Option                                                                                                              |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `sail serve --render`, `--proxy`, `--preview` | `--render-cache <size>` (`SAIL_RENDER_CACHE`): `64m`, `512k`, `1g`, a number of bytes, or `off`                     |
| `createMarinerHandler`                        | `renderCache: false \| { maxSize }`                                                                                 |
| `createMarinerRenderer`                       | `cache: false \| { maxSize }`                                                                                       |
| [The Nitro module](./nitro#server-rendering)  | `renderCache: false \| { maxSize }` (8 MiB on the presets whose server does not listen itself: serverless and edge) |

`renderer.cacheStats()` and `handler.renderCacheStats()` give `{ hits, misses, entries, size, maxSize }` (undefined with the cache off; with a store, its counts as `store`).

## A store shared between processes

Each process keeps its own renders, so with several (`--workers`, several servers behind a load balancer, render threads) an island is rendered once per process before every process has it. A store shared between them (experimental) fills that gap: a process asks it when it has no render of its own for an island, replays a record another process wrote as its own kept render (the same HTML, byte for byte, the same head part, Lighthouse and Pinia state) and keeps it in the process too; a render is written to both. The store is [unstorage](https://unstorage.unjs.io)'s (an optional peer of mariner-fe, 1.17 or 2; Redis through `ioredis`):

```bash
npm install unstorage ioredis
sail serve --render --workers 4 --cache-store redis://cache.internal:6379
```

| Where                                         | Option                                                                                                                                                                                                                                                          |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sail serve --render`, `--proxy`, `--preview` | `--cache-store <spec>` (`SAIL_CACHE_STORE`): `redis://host:port` (`rediss://`; a user, password and database as ioredis takes them) or `fs:<dir>` (one machine); each worker its own connection; with `--proxy` the [whole pages](./proxy#whole-pages-kept) too |
| `createMarinerHandler`                        | `renderCache: { store }`: an unstorage storage (`createStorage({ driver })`), or a spec                                                                                                                                                                         |
| `createMarinerRenderer`                       | `cache: { store }`: the same; with `threads` a spec only (each thread makes its own store from it)                                                                                                                                                              |
| [The Nitro module](./nitro#server-rendering)  | `renderCache: { store: 'renders' }`: the name of a storage mount of the Nitro config (`storage: { renders: { driver: 'redis', url } }`)                                                                                                                         |
| [Next](./next), [Nuxt](./nuxt)                | `createMariner({ dist, cache: { store } })`; the Nuxt module's `cache: { store: 'redis://…' }` (a spec: its options go into the server build)                                                                                                                   |

- **Asked only on a miss**: the process's own records answer first, with no I/O; the store only when the process has none, then the render. A miss costs one round trip more than without a store
- **Keys and records**: `mariner:render:v1:{2 hex digits}:{62 more}`, the SHA-256 of the part's inputs (with the service's root base and origin), the island's `id` and its props: the same in every process. A record is JSON with its version and expiry, written with the app's `maxAge` as its time to live (Redis's `EX`); a record past its expiry, broken or of another version is a miss, in a store whose driver keeps no expiry too
- **Bounded**: a read waits 50 ms at most (`storeTimeout`, `STORE_TIMEOUT`), then the island renders; a write is not waited for (1 s at most, 64 in flight at most, more dropped); five failures in a row leave the store alone for 10 s at a time, one read then trying it again. One warning per problem. With Redis gone, the pages render as without a store
- **Its counts**: `cacheStats().store` and `renderCacheStats().store`: `{ hits, misses, failures, skipped, writes, dropped }`
- `sail doctor` checks `SAIL_CACHE_STORE`: the spec, unstorage (and ioredis) installed next to mariner-fe, the version, Redis answering, an app keeping its renders

**When it pays**: when an island's render costs more than a round trip to the store. On the bench's heavy page (two islands of about 25 ms of CPU each; 4 workers, 300 values of the props, `maxAge` 20 s), Redis cut Mariner's CPU per view by 38% (17.3 to 10.8 ms), the renders per view by 54% and the median view from 25 ms to 1.6 ms. On the light page (renders of about 0.1 ms) it gained nothing: the renders per view fell by 72%, but a store hit costs about what the render does, so Mariner's CPU did not change clearly (+3%, −0.2 to +6.5%), and with Redis's own the stack's grew by 5% and the median view from 0.74 to 0.82 ms. Give a store to a server whose apps render slowly; for apps whose renders are cheap, each process's own cache is enough.

**The trade-off: a slower tail**. On the same heavy page the 95th percentile grew by 16% (30 to 36 ms). A view that misses in its process asks the store first and renders only after the answer, and that answer waits behind the renders the worker is already running. Mariner keeps this on purpose. Asking the store and rendering at once would remove the wait, but every store hit would then render too, and saving those renders is the point of the store. A lower `storeTimeout` does not shorten this wait: the answer comes in time, and the worker is busy when it comes. Measure your own pages' tail before and after you turn the store on.

## In `sail dev`

Nothing is kept (the sources change), but an app with `ssr: { cache }` renders with the narrowed request, as in production, and each island's render is compared with the last one for the same inputs: other HTML, head or state warns once per version of the app's code (`catalog: an island rendered other HTML or state than an earlier page view with the same inputs …`) and lists the app in the preview panel's errors as `catalog · server cache`. Render the same page twice to check an app before turning its cache on.
