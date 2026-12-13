# Caching per Microfrontend

When many visitors see the same thing, an app need not render for each of them. Mariner can keep its HTML and use it for the next visitor who would get the same. Most of the work a server-rendered page makes is the apps' own rendering, so a kept render costs a lookup instead. Turn it on for an app whose renders are slow.

<Diagram label="The first visitor asks for the catalog: the app renders, and Mariner keeps its HTML. The next visitor who would get the same HTML gets the kept one, and the app does not render.">
  <div class="m-column">
    <Flow keep>
      <Box title="First visitor" />
      <Arrow />
      <Box kind="catalog" title="catalog" note="renders" style="flex-grow: 4" />
      <Arrow />
      <Box title="HTML" note="is kept" />
    </Flow>
    <Flow keep>
      <Box title="Next visitor" />
      <Arrow />
      <Box kind="mariner" title="Mariner" note="has it" style="flex-grow: 4" />
      <Arrow />
      <Box title="HTML" note="the same" />
    </Flow>
  </div>
</Diagram>

Each app says for itself how long its HTML may be kept, and what it depends on:

```ts
// catalog/mariner.config.ts
export default defineMarinerConfig({
  mariner: 'catalog',
  ssr: { cache: { maxAge: 300, vary: { headers: ['accept-language'], cookies: ['region'] } } },
  plugins: [vue()],
})
```

- **`maxAge`**: how long a render is kept, in seconds (60 by default).
- **`vary`**: the request headers and cookies the app reads while it renders (none by default). Here each language and region gets HTML of its own.

`ssr: { cache: true }` takes both defaults. `ssr: true` and `ssr: {}` keep nothing.

Then build the app and run the Mariner server as before. There is nothing to turn on there.

::: warning Experimental
Server rendering is experimental: what is here may change in a minor release.
:::

## What Counts as the Same

Mariner uses a kept render only when everything it gives the app is the same: the app's release, its props and `id`, its [cargo](./cargo), its shared state, the page's URL for an app with routes, and the headers and cookies you list in `vary`. So a new release never shows old HTML, and other props never show the wrong product. [The whole key](#the-key) is in Advanced.

Your part is to list in `vary` what the app reads of the request, and to keep the rest out of its render:

- **A cookie or header you did not list is not there.** The app does not see it while it renders, so one visitor's HTML cannot reach the next.
- **Mariner cannot see everything.** A `fetch` inside the render, the current time, a random number and state kept at the top of a file can all make two renders differ. Keep them out of a kept app's render. Fetch in the app's cargo instead: there, other data means another render.

`maxAge` bounds what slips through.

## Check an App First

`sail dev` keeps nothing, but it tests the app for you. It compares each render with the last one for the same inputs. When they differ it warns, and the preview panel lists the app as `catalog · server cache`. Open the app's [preview page](./preview) twice before you turn its cache on.

`sail doctor` lists the apps that keep their renders. It warns when a build has another policy than the config: build that app again.

## How Much Is Kept

Each Mariner process keeps 64 MiB of renders by default, and drops the least recently used ones past that. Change the size, or turn it off:

| Where                                         | Option                                                                                                              |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `sail serve --render`, `--proxy`, `--preview` | `--render-cache <size>` (`SAIL_RENDER_CACHE`): `64m`, `512k`, `1g`, a number of bytes, or `off`                     |
| `createMarinerHandler`                        | `renderCache: false \| { maxSize }`                                                                                 |
| `createMarinerRenderer`                       | `cache: false \| { maxSize }`                                                                                       |
| [The Nitro module](./nitro#server-rendering)  | `renderCache: false \| { maxSize }` (8 MiB on the presets whose server does not listen itself: serverless and edge) |

The default is also `RENDER_CACHE_SIZE`. To see whether it works, `renderer.cacheStats()` and `handler.renderCacheStats()` give `{ hits, misses, entries, size, maxSize }`. They are undefined with the cache off.

For one call without the cache, such as a page behind a login, send `"cache": false` in its input (`renderIslands({ islands, cache: false })`). Nothing is looked up or kept, and its renders see the whole request.

## A Store Shared Between Processes

Each process keeps its own renders. With several (`--workers`, several servers behind a load balancer, render threads), each of them renders an island once before all have it. A store they share fills that gap, such as Redis:

```bash
npm install unstorage ioredis
sail serve --render --workers 4 --cache-store redis://cache.internal:6379
```

A process asks the store only when it has no render of its own, and writes each new render to both. When Redis is gone, the pages render as without a store.

Use it when your apps render slowly. For apps whose renders are cheap, each process's own cache is enough: [When a Store Pays](#when-a-store-pays) has the numbers.

| Where                                         | Option                                                                                                                                                                                                                                                                       |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sail serve --render`, `--proxy`, `--preview` | `--cache-store <spec>` (`SAIL_CACHE_STORE`): `redis://host:port` (`rediss://`; a user, password and database as ioredis takes them) or `fs:<dir>` (one machine). Each worker has its own connection. With `--proxy` it holds the [whole pages](./proxy#whole-pages-kept) too |
| `createMarinerHandler`                        | `renderCache: { store }`: an unstorage storage (`createStorage({ driver })`), or a spec                                                                                                                                                                                      |
| `createMarinerRenderer`                       | `cache: { store }`: the same. With `threads` a spec only (each thread makes its own store from it)                                                                                                                                                                           |
| [The Nitro module](./nitro#server-rendering)  | `renderCache: { store: 'renders' }`: the name of a storage mount of the Nitro config (`storage: { renders: { driver: 'redis', url } }`)                                                                                                                                      |
| [Next](./next), [Nuxt](./nuxt)                | `createMariner({ dist, cache: { store } })`. The Nuxt module's `cache: { store: 'redis://…' }` (a spec: its options go into the server build)                                                                                                                                |

## Advanced

### The Key

A render is kept under everything Mariner gives it:

- the server module, so the release: a deploy, a rollback, a canary's side or an override never share a render
- the island's props and `id`
- the page's origin
- the app's cargo value in the page view. `runtime` and `inline` cargo still runs per page view, and only the render is skipped when its value repeats
- the app's Lighthouse state and the beacons the import map notes
- the Pinia state the context carried
- for an app with routes (its manifest has `helm`): the page's path and query, the base and the app's Helm data. Its loaders still run per page view
- the headers and cookies `vary` names

In each process the key is that JSON text itself, never a hash of it: two inputs never share a render. In a [store shared between processes](#a-store-shared-between-processes) it is the SHA-256 of the same text, so no cookie's or header's value is written there.

### What the Render Sees

An app that keeps its renders sees only what the key holds. Its `context.request` has the page's origin as its URL (with the path and query for an app with routes) and only the headers and cookies `vary` names. A read of anything else finds nothing.

The renders see this narrowed request whether or not the server keeps them, so an app renders alike with the cache on or off.

### A Kept Render Is Replayed

Its HTML, its head tags, what it wrote and read in Lighthouse and its Pinia state go into the page view as if the island had rendered there. So the HTML, the head part (the state and Pinia scripts), `context` and `Cache-Control` are what a render would have given. The island's answer says `"cached": true` (in the JSON and the NDJSON lines), and the preview panel `server-rendered in 1 ms (kept)`.

Page views asking for the same render at once wait for one render.

**Never kept:**

- a render that failed, timed out or redirected
- props or state that are not JSON
- an island of an app whose pinia is made at module scope and shared by its renders
- an app that read a route while its manifest has no `helm` (a route handle of another app): its render depends on the URL, which its key does not hold

### The Policy Belongs to the Release

The build writes the policy into the manifest, with header names in lower case and names sorted. A rollback brings its own back:

```json
{ "ssr": { "cache": { "maxAge": 300, "vary": { "headers": ["accept-language"], "cookies": ["region"] } } } }
```

### In `sail dev`

Nothing is kept, since the sources change. An app with `ssr: { cache }` renders with the narrowed request, as in production. Each island's render is compared with the last one for the same inputs. Other HTML, head or state warns once per version of the app's code: `catalog: an island rendered other HTML or state than an earlier page view with the same inputs …`.

### How the Store Works

The store is [unstorage](https://unstorage.unjs.io)'s, an optional peer of mariner-fe (1.17 or 2), with Redis through `ioredis`. It is experimental. A record another process wrote is replayed as the process's own kept render, with the same HTML, byte for byte, and the same head part, Lighthouse and Pinia state. It is then kept in the process too.

- **Asked only on a miss.** The process's own records answer first, with no I/O. A miss costs one round trip more than without a store.
- **Keys**: `mariner:render:v1:{2 hex digits}:{62 more}`, the SHA-256 of the part's inputs (with the service's root base and origin), the island's `id` and its props. They are the same in every process.
- **Records** are JSON with their version and expiry, written with the app's `maxAge` as their time to live (Redis's `EX`). A record past its expiry, broken or of another version is a miss, in a store whose driver keeps no expiry too.
- **Reads are bounded.** One waits 50 ms at most (`storeTimeout`, `STORE_TIMEOUT`), then the island renders.
- **Writes are not waited for**: 1 s at most, 64 in flight at most, more dropped.
- **A failing store is left alone.** Five failures in a row leave it for 10 s at a time, then one read tries it again. There is one warning per problem.
- **Its counts**: `cacheStats().store` and `renderCacheStats().store` give `{ hits, misses, failures, skipped, writes, dropped }`.

`sail doctor` checks `SAIL_CACHE_STORE`: the spec, unstorage (and ioredis) installed next to mariner-fe, the version, Redis answering, and an app keeping its renders.

### When a Store Pays

It pays when an island's render costs more than a round trip to the store. On our benchmark:

| Page                                                                                              | Mariner's CPU per view               | Renders per view | Median view     | 95th percentile    |
| ------------------------------------------------------------------------------------------------- | ------------------------------------ | ---------------- | --------------- | ------------------ |
| Heavy: two islands of about 25 ms of CPU each (4 workers, 300 values of the props, `maxAge` 20 s) | −38% (17.3 to 10.8 ms)               | −54%             | 25 ms to 1.6 ms | +16% (30 to 36 ms) |
| Light: renders of about 0.1 ms                                                                    | No clear change (+3%, −0.2 to +6.5%) | −72%             | 0.74 to 0.82 ms |                    |

On the light page a store hit costs about what the render does, and with Redis's own CPU the whole stack's grew by 5%.

**The trade-off is a slower tail**, as the heavy page shows. A view that misses in its process asks the store first and renders only after the answer, and that answer waits behind the renders the worker is already running. Mariner keeps this on purpose. Asking the store and rendering at once would remove the wait, but every store hit would then render too, and saving those renders is the point of the store. A lower `storeTimeout` does not shorten this wait: the answer comes in time, and the worker is busy when it comes. Measure your own pages' tail before and after you turn the store on.
