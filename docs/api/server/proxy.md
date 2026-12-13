# Server API: The Proxy

With the handler's `proxy` option, Mariner stands in front of your site. It passes every request on, and fills the `ssr` islands of the pages that come back. Use it when the site itself should not change, or cannot call Mariner. [Mariner in Front of the Site](../../guide/proxy) explains it. This page is the option.

<Diagram label="Mariner in front of your site, as a way to use it.">
<WayStrip :way="6" />
</Diagram>

```ts
import http from 'node:http'
import { createMarinerHandler, toNodeListener } from 'mariner-fe/server'

const handler = createMarinerHandler({ dist: 'dist', rootBase: 'mfe', proxy: 'http://localhost:8000' })
http.createServer(toNodeListener(handler)).listen(3000)
```

Every request outside `/{rootBase}/` goes to the site, whatever its method. A `200` HTML page that comes back has its `<mariner-island … ssr>` islands rendered in the handler's process, with the visitor's URL, cookies and headers. The site's answers are its own: Mariner adds no CORS to them.

[`sail serve --proxy`](../cli/serve) is this option, and the [Nitro module](../../guide/nitro#mariner-in-front-of-the-page) takes it too.

::: warning Experimental
Mariner in front of the site is experimental: its options and headers may change in a minor release.
:::

## Options

`proxy` is the site's origin, or an object:

```ts
createMarinerHandler({
  dist: 'dist',
  rootBase: 'mfe',
  proxy: { origin: 'http://localhost:8000', mode: 'in-order', base: '/shop', timeout: 2000 },
})
```

| Option            | Default                          | What it does                                                                                                                                           |
| ----------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `origin`          | (required)                       | The site's origin: `http(s)`, no path. Or `unix:` and [its Unix socket](#a-site-on-a-unix-socket)                                                      |
| `mode`            | `'buffered'`                     | How a page goes out: `'buffered'` (whole), `'in-order'` or `'any-order'` (streamed)                                                                    |
| `base`            | none                             | The pages' Helm base, which the apps' routes start from                                                                                                |
| `islandRedirects` | `false`                          | A buffered page is a `302` where its [island redirected](../../guide/ssr-state-and-routes#an-island-s-redirect)                                        |
| `islandActions`   | `false`                          | A form an app's React Router rendered runs its route's [action](../../guide/ssr-state-and-routes#forms-and-actions)                                    |
| `timeout`         | the `render` option's, else 3000 | How long a page's renders may take, in ms                                                                                                              |
| `maxBody`         | `PROXY_MAX_BODY` (4 MiB)         | The largest page a buffered render reads, and the largest form an action gets. A larger page goes out as it came, a larger form goes to the site alone |
| `fetch`           | undici on Node, else `fetch`     | How the site is fetched. Not with a `unix:` origin                                                                                                     |
| `cache`           | `{ maxSize: PROXY_CACHE_SIZE }`  | [Whole pages kept](#whole-pages-kept) in this process: `{ maxSize, store, storeTimeout }`, or `false`                                                  |

A bad option throws a `TypeError` when the handler is made, and so does a `proxy` without a `rootBase`.

```ts
type MarinerProxyOptions = {
  origin: string
  mode?: ProxyMode
  base?: string
  islandRedirects?: boolean
  islandActions?: boolean
  timeout?: number
  maxBody?: number
  fetch?: (request: Request) => Promise<Response>
  cache?: ProxyCacheOptions
}

type ProxyMode = 'buffered' | 'in-order' | 'any-order'
type ProxyCacheOptions = false | { maxSize?: number; store?: CacheStore; storeTimeout?: number }
```

## Headers a Page Can Set

A page of the site says with its response headers how it goes out. Mariner reads them, removes them, and falls back to the option when a page says nothing:

| Header                     | Value                                                                       | In place of       |
| -------------------------- | --------------------------------------------------------------------------- | ----------------- |
| `Mariner-Stream`           | `buffered` (or `false`), `in-order`, `any-order` (or `true`)                | `mode`            |
| `Mariner-Base`             | The page's Helm base, such as `/shop`. Empty: none                          | `base`            |
| `Mariner-Island-Redirects` | `1` or `0`                                                                  | `islandRedirects` |
| `Mariner-Island-Actions`   | `0`: a form posted to this page is the site's own, and no app's action runs | `islandActions`   |

Every request to the site carries `Mariner-Proxy: 1`, so a backend that renders islands itself leaves them to Mariner. The other headers it adds: [What passes through](../../guide/proxy#what-passes-through).

## What Happens to a Page

| The site's answer                                               | What Mariner does                                                                                                                                                                                                                                  |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Not a `200` `text/html` (UTF-8 or no charset) answer to a `GET` | Passes it through: status, headers (no connection headers, no `Mariner-*`), body                                                                                                                                                                   |
| A page without `ssr` islands                                    | Sends its bytes as they came                                                                                                                                                                                                                       |
| Buffered                                                        | Renders the islands in one call and puts the head part before `</head>`. `Cache-Control` is the strictest of both, `Cookie` is added to `Vary`, the site's `Content-Length` and `ETag` are dropped, and the render's cookies come after the site's |
| In order                                                        | Streams it: each island in place once its app rendered it, the early head before the first island waiting                                                                                                                                          |
| In any order                                                    | Streams it: each island as a `stream` island with its fallback (ids assigned), its app's early head before it, and each app's [`streamedMarkup`](./rendering#streamedmarkup) before the last `</body>`                                             |
| Kept (buffered, or streamed to an earlier visitor)              | Sends the kept page's bytes and headers, with `Age`. The site is not asked, and nothing renders                                                                                                                                                    |
| Buffered, an island redirected, with `islandRedirects`          | Answers a `302` to where it went, `no-store`, no body. The site's other headers and cookies stay, then come the render's cookies                                                                                                                   |
| A `200` page to a form (`POST`), with `islandActions`           | Runs the action of the app's route first, then sends the page buffered, `no-store`, with the action's cookies. Its `redirect()` is a `303`                                                                                                         |

A streamed page, in either order, is `no-store, private`, with `X-Accel-Buffering: no` and the seed cookie for a visitor without one.

## WebSockets

A WebSocket to a path of the site's goes to the site through [`toNodeUpgrade`](./#tonodeupgrade). `sail serve --proxy` and `sail dev --proxy` attach it for you ([WebSockets](../../guide/proxy#websockets)).

## Constants

| Name               | Value                                   |
| ------------------ | --------------------------------------- |
| `PROXY_MODES`      | `['buffered', 'in-order', 'any-order']` |
| `PROXY_MAX_BODY`   | 4 MiB: `maxBody`'s default              |
| `PROXY_CACHE_SIZE` | 64 MiB: `cache.maxSize`'s default       |

## Advanced

### Whole Pages Kept

A kept page is answered before the site is asked. Mariner keeps one when both of these hold:

- **The site's answer says a shared cache may keep it**: `public` or `s-maxage` with a lifetime, and no `private`, `no-store`, `no-cache`, `Set-Cookie` or `Vary: *`.
- **Every app rendered on it keeps its renders** (`ssr: { cache }`), and rendered it the same for every request its key covers.

It is kept for the shortest of their times. A streamed page is kept by the same rules once it has gone out, as the buffered page its renders make. Its first visitor gets the stream, the next one the page.

`handler.pageCacheStats()` counts them:

```ts
type PageCacheStats = {
  hits: number // pages answered from the cache
  misses: number // pages rendered to be kept
  entries: number
  size: number
  maxSize: number
  store?: StoreStats
}
```

**With `cache.store`** (an unstorage storage, experimental) the pages, and what the proxy knows of each URL, go to a store shared between processes too. Then the page views of a process that ask for a buffered page while it is rendered to be kept wait for that render. `storeTimeout` is how long a read may take, in ms (`STORE_TIMEOUT`, 50).

The key, and when a page is not kept: [Whole pages kept](../../guide/proxy#whole-pages-kept) in the guide.

### A Site on a Unix Socket

`origin: 'unix:/run/site/site.sock'` is a site listening on a Unix domain socket of the same machine ([the guide](../../guide/proxy#a-site-on-a-unix-socket)). Each request goes there in plain HTTP/1.1, with the visitor's `Host` and the same `X-Forwarded-*` headers. The client is undici, its connections kept, on Node and Deno, and Bun's own `fetch` on Bun.

`fetch` beside a `unix:` origin is refused, and so is the origin in the Nitro module.
