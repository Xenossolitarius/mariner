# Server API: Endpoints

A Mariner server answers a few URLs of its own, below `/{rootBase}/_mariner/`. Your backend calls some of them, your load balancer two, and the browser the rest by itself. They are the same wherever Mariner's handler runs: [`sail serve`](../../guide/serve-mode), [`createMarinerHandler`](./#createmarinerhandler) in your own server, and the [Nitro module](../../guide/nitro). `sail dev` answers the ones your backend calls.

```bash
curl 'http://localhost:3000/cdn/_mariner/route?url=/shop/42'
```

| URL                                                | Who calls it       | What it does                                                                | On                  |
| -------------------------------------------------- | ------------------ | --------------------------------------------------------------------------- | ------------------- |
| [`POST render`](#the-render-endpoint)              | Your backend       | Gives the HTML of a page's islands, as JSON (experimental)                  | With `render`       |
| [`POST page`](#the-page-endpoint)                  | Your backend       | Takes a whole page, gives it back with its islands rendered (experimental)  | With `render`       |
| [`GET route`](#the-route-lookup)                   | Your backend       | Says which apps have a page at a URL                                        | Always              |
| [`GET health`, `GET ready`](#health-and-readiness) | Your load balancer | Say that the process is alive, and ready for traffic (experimental)         | Always              |
| [`GET releases`](#the-release-index)               | `sail check`       | Lists each app's releases                                                   | With `releaseIndex` |
| [`GET choice`](#the-release-choice)                | The island runtime | Names the release of each app for this visitor                              | Always              |
| `GET override`                                     | A tester           | Puts this browser on a release: [Overrides](../../guide/releases#overrides) | With `overrides`    |

## The Render Endpoint

::: warning Experimental
Server rendering is experimental: the endpoint and its JSON may change in a minor release.
:::

[`renderIslands`](./rendering#renderislands) over HTTP, for a backend in any language: the islands of a page in, their HTML out, one call per page view. [The Render Service Over HTTP](../../guide/render-service) walks through it. With a [package for your language](../../guide/backends) you never call it yourself.

```bash
SAIL_RENDER_SECRET=… sail serve --render --rootBase cdn --render-origin https://cdn.example.com
```

```http
POST /cdn/_mariner/render HTTP/1.1
Content-Type: application/json
Authorization: Bearer <SAIL_RENDER_SECRET>

{
  "islands": [{ "app": "shop", "props": { "sku": "42" }, "id": "shop-1" }],
  "request": { "url": "https://www.example.com/shop/42", "headers": { "cookie": "mariner_seed=…", "accept-language": "de" } },
  "nonce": "r4nd0m"
}
```

The body is a [`RenderIslandsInput`](./rendering#renderislands) and the answer a `RenderIslandsResult`, as JSON, its `Cache-Control` the result's `cacheControl`. Then:

1. Put `head` before the page's `</head>`.
2. Put each island's `html` inside its `<mariner-island>`, with its `attributes` on the tag.
3. Send `cacheControl` as the page's `Cache-Control`, and each of `cookies` as a `Set-Cookie`.
4. Send `context` with the next call of the same page view, if there is one ([several calls](./rendering#several-calls-for-one-page)).

### Options

`render: true`, or:

```ts
type MarinerRenderOptions = {
  origin?: string
  timeout?: number
  secret?: string
}
```

| Option    | `sail serve`         | Default | What it does                                                                                          |
| --------- | -------------------- | ------- | ----------------------------------------------------------------------------------------------------- |
| `origin`  | `--render-origin`    | none    | The origin the browser loads the dir from (no path): the islands' `src` and the head's URLs are on it |
| `timeout` | `--render-timeout`   | `3000`  | How long a call may take, in ms. The islands not rendered by then keep their fallbacks                |
| `secret`  | `SAIL_RENDER_SECRET` | none    | What a caller sends as `Authorization: Bearer <secret>`                                               |

**Set a secret, or keep the endpoint on a private network.** Without one, whoever reaches the server may call it (`sail serve --render` warns). The secret is compared in constant time (hashes of both). The endpoint sends no CORS headers: no browser page calls it. It is checked before everything else but the [probes](#health-and-readiness), so no app named `_mariner` can shadow it.

### Status Codes

A problem is `{ "error": "…" }`, JSON, `no-store`.

| Status | When                                                                                                                                                                        |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `200`  | The islands: each one rendered or with its `error`. A failing app, a timeout or an app without a server module never fails the call                                         |
| `400`  | The body is not JSON, not a `RenderIslandsInput` (the error names the field, a `cargo` value JSON cannot give back too), or has more than `RENDER_MAX_ISLANDS` (64) islands |
| `401`  | With a `secret`: no `Authorization: Bearer` header, or another secret (`WWW-Authenticate: Bearer realm="mariner"`)                                                          |
| `404`  | Without `render`, for any method                                                                                                                                            |
| `405`  | Another method than `POST` (`Allow: POST`)                                                                                                                                  |
| `413`  | A body larger than `RENDER_MAX_BODY` (2 MiB), by its `Content-Length` or as it is read                                                                                      |

### The Call Streamed

With `Accept: application/x-ndjson` the answer comes in parts (experimental): one [`RenderStreamPart`](./rendering#renderislandsstream) as JSON per line, each app's as it finishes, the `end` line last.

- **Its headers**: `200`, `Content-Type: application/x-ndjson; charset=utf-8`, `Cache-Control: no-store`, `X-Accel-Buffering: no`.
- **Each island needs its `id`** (`400` otherwise). The checks before the first line (`400`, `401`, `405`, `413`) answer JSON as above.
- **A failure after the first line** ends the body with no `end` line.
- **A caller that closes the connection** aborts the renders.

[One call, streamed](../../guide/ssr-streaming#the-streamed-call-ndjson) has an example.

## The Page Endpoint

::: warning Experimental
Server rendering is experimental: the endpoint and its JSON may change in a minor release, with the [packages that call it](#the-packages-side).
:::

For a backend that has its page in hand once its template ran, such as a middleware. It posts the whole page, and Mariner answers with the page, its islands rendered. The backend writes only the island tags and, for its own data, the cargo script.

`POST /{rootBase}/_mariner/page` is answered wherever the render endpoint is, with the same secret. Mariner renders the page exactly as [the proxy](./proxy) renders one, over the posted HTML instead of the site's answer.

**Which islands render**: those with `ssr`, without `stream` and without `data-mariner-rendered`. They render in one call, with the visitor's request, the base, the page's CSP nonce and the cargo scripts the page has already. Each answer goes in place, and the head part before `</head>` (else after `<body>`, else before the first island). An island without HTML loses `ssr`: it mounts in the browser over its fallback.

The page goes over in one of two forms, chosen by the call's `Content-Type`:

| Form                   | `Content-Type`         | The body                              | The answer                                                                |
| ---------------------- | ---------------------- | ------------------------------------- | ------------------------------------------------------------------------- |
| [The pipe](#the-pipe)  | `text/html`            | The page's bytes, the rest as headers | The page itself, whole or streamed                                        |
| [JSON](#the-json-form) | anything else, or none | The page in a JSON object             | The page in a JSON object, each island's result beside it. Never streamed |

### The Pipe

No JSON to build or read on either side, and the answer can be copied to the visitor as it arrives.

```http
POST /cdn/_mariner/page HTTP/1.1
Content-Type: text/html; charset=utf-8
Authorization: Bearer <SAIL_RENDER_SECRET>
Mariner-Url: https://shop.example/product/1
Mariner-Page-Cache-Control: private, max-age=60
Mariner-Page-Vary: Accept-Encoding
Mariner-Base: /shop
Mariner-Stream: in-order
Cookie: session=…; mariner_seed=…
Accept-Language: de
User-Agent: Mozilla/5.0 …

<!doctype html><html><head>…</head><body>… <mariner-island ssr name="cart" props="{…}">…</mariner-island> …</body></html>
```

| Request header                         | What it is                                                                                                                        |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `Content-Type`                         | `text/html`, in UTF-8 (`charset=utf-8` or none; another charset is a `400`)                                                       |
| `Mariner-Url`                          | The visitor's URL, an absolute `http(s)` URL (required)                                                                           |
| the visitor's headers                  | As the backend forwards them: `Cookie`, `Mariner-Release`, `Accept-Language`, `User-Agent` ([which ones](#the-visitor-s-headers)) |
| `Mariner-Page-Cache-Control`           | The page's `Cache-Control`. The strictest of it and the render's is answered                                                      |
| `Mariner-Page-Content-Security-Policy` | The page's policy: its nonce goes on what is added                                                                                |
| `Mariner-Page-Vary`                    | The page's `Vary`                                                                                                                 |
| `Mariner-Base`                         | The page's Helm base, checked as the proxy's `Mariner-Base`                                                                       |
| `Mariner-Stream`                       | How the page comes back: `buffered` (default, `false`), `in-order` or `any-order` (`true`). Another value is a `400`              |

The answer is `200` `text/html; charset=utf-8`, the page:

| Answer header             | Buffered                                                                                                                           | In order, in any order                                   |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `Content-Length`          | Set                                                                                                                                | None: chunked, each part as it is ready                  |
| `Cache-Control`           | The strictest of the page's and the render's, when an island renders here                                                          | `no-store, private`                                      |
| `Vary`                    | The page's with the names it lacks, when an island renders here                                                                    | None                                                     |
| `Set-Cookie`              | Per cookie (a drawn canary seed)                                                                                                   | The seed, for a visitor without one (none in `sail dev`) |
| `X-Accel-Buffering`       | None                                                                                                                               | `no`                                                     |
| `Mariner-Island-Errors`   | When an island was left to the browser: `[{ "app", "id"?, "error" }]` as JSON, past ASCII escaped, an error at most 500 characters | None: the failures are in Mariner's log                  |
| `Mariner-Island-Redirect` | When an island [redirected](../../guide/ssr-state-and-routes#an-island-s-redirect): where to. The body is the page all the same    | None                                                     |

What the backend does with it:

1. Copy the body to the visitor as it arrives.
2. Set `Cache-Control` in place of the page's, merge `Vary`, append each `Set-Cookie`, pass `X-Accel-Buffering` on.
3. Log `Mariner-Island-Errors`. To follow an island's redirect, answer a `302` to `Mariner-Island-Redirect`.
4. **Until the answer's first byte**, take any failure (the network, the timeout, a status other than `200`) as a failed call and send the page as it was, without `ssr` on its islands. After that byte, the answer is the page.

A failed call inside Mariner is still a `200`: the page with every island's `ssr` removed, and the errors header.

A streamed page is the [proxy](./proxy#what-happens-to-a-page)'s, with the page in hand. The first part (the page up to its first island, or to its last `</body>` in any order) leaves before any island renders.

### The JSON Form

For a backend that wants each island's result as data, or whose calls pass something that refuses HTML in a request's body.

```http
POST /cdn/_mariner/page HTTP/1.1
Content-Type: application/json
Authorization: Bearer <SAIL_RENDER_SECRET>

{
  "html": "<!doctype html><html><head>…</head><body>… <mariner-island ssr name=\"cart\" props=\"{…}\">…</mariner-island> …</body></html>",
  "request": { "url": "https://shop.example/product/1", "headers": { "cookie": "…", "accept-language": "de" } },
  "headers": { "cache-control": "private, max-age=60", "content-security-policy": "…", "vary": "Accept-Encoding" },
  "base": "/shop"
}
```

| Field     | What it is                                                                                                                                                                                                     |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `html`    | The page as the backend made it (required)                                                                                                                                                                     |
| `request` | The visitor's request, as the render endpoint's (required): `url`, `headers` with lower-case names. `cookie` (`mariner_seed`, `mariner_release`) and `mariner-release` choose the releases                     |
| `headers` | The page's own response headers the answer depends on, and only these: `cache-control` (the strictest of it and the render's is answered), `content-security-policy` (its nonce goes on what is added), `vary` |
| `base`    | The page's Helm base, checked as the render endpoint checks it                                                                                                                                                 |

The answer is `200`, `application/json`, `Cache-Control: no-store`:

```ts
type PageAnswer = {
  html: string // the page to send
  headers: { 'cache-control'?: string; vary?: string } // set cache-control (in place of the page's), add vary's names to its Vary
  cookies: string[] // Set-Cookie values to append after the page's own
  islands: { app: string; id?: string; error?: string; cached?: true }[] // every island that renders here, in page order
  rendered: boolean // false: no island renders here, html is the page as posted (headers {}, nothing to set)
  redirect?: string // an island redirected while it rendered: where to, for a 302 in place of the page
  submitted?: true // redirect is where a form's action sent the visitor: answer a 303 there, always
}
```

- **`headers.vary`** holds the names the page's `vary` lacks (`Cookie`, with overrides `Mariner-Release` too). None when the answer is `no-store` or the page varies by `*`.
- **An island with an `error`** (its app failed or timed out, or its props are no JSON object) is left to the browser. Log them, one line per page view.
- **`redirect`** is where the first island in page order that redirected went: a path on the page's own origin, else a URL. To follow it, answer `302` with it, `no-store`, the page's cookies and `cookies`. `html` is the page all the same, with that island left to the browser ([An island's redirect](../../guide/ssr-state-and-routes#an-island-s-redirect)).
- **A form the page answers** goes in `request` as `method` (`"POST"`) and `body` (its text), with its `content-type`, `origin` and `sec-fetch-site` headers. Its React Router route's action runs ([Forms and actions](../../guide/ssr-state-and-routes#forms-and-actions)), and a `redirect` with `submitted` is answered `303`.
- **When the call itself fails**, every island loses `ssr` and `headers` is empty. The page is still answered.

The types `PageInput`, `PageHeaders`, `PageAnswer` and `PageIslandReport` are exported.

### Its Status Codes

Both forms have the render endpoint's [checks and problems](#status-codes): `404` without `render`, `405`, `401`, and `400` naming the field or the header. A page past `PAGE_MAX_BODY` (8 MiB, in the JSON form the page as JSON) is a `413`.

## The Route Lookup

`GET /{rootBase}/_mariner/route?url=/shop/42` is [`matchRoutes`](./rendering#matchroutes) over HTTP. It says which apps have a page at a URL, so your backend can send a real `404`. Every Mariner server always answers it, `sail dev` too.

The options are query parameters (`url`, `base`, `seed`, `nonce`, `origin`). The request's own headers stand for the visitor's: forward `Cookie`, `Mariner-Release` and `X-Forwarded-Proto`. The default `origin` is the [`render` option's](#options) (`--render-origin`), and the dev server's own URL in `sail dev`.

The answer is a [`MatchedRoutes`](./rendering#matchroutes) as JSON. No app has the URL when its `matches` and `unread` are both empty.

| Status | When                                                               |
| ------ | ------------------------------------------------------------------ |
| `200`  | The answer as JSON, a URL no app has included (`matches` empty)    |
| `400`  | No `url`, or a value it cannot take: `{ "error": "…" }` names it   |
| `405`  | Another method than `GET`, `HEAD` or `OPTIONS` (`sail dev`: `404`) |

Every answer is `no-store`, with the CORS headers of the other files. It takes no secret: `importmap.js`, which every visitor can read, has the apps' named routes and modules already. The seed it drew is in `cookies`, not in a `Set-Cookie` of its own, since the caller is your server and not the browser.

## Health and Readiness

Two probes for a load balancer or an orchestrator (experimental). `GET` or `HEAD`, `application/json`, `Cache-Control: no-store`, no CORS, no secret. Another method is a `405` with `Allow: GET, HEAD`.

| URL                           | Answers                                                                                                                                    |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `/{rootBase}/_mariner/health` | `200` `{"status":"ok"}`, always. It checks nothing else: not the files, not the site behind `proxy`                                        |
| `/{rootBase}/_mariner/ready`  | `200` `{"status":"ready"}` once warm and not stopping. Else `503` `{"status":"warming"}` or `{"status":"stopping"}`, with `Retry-After: 1` |

Every handler answers them, before anything else it does (the proxy included). Why liveness must not depend on anything else, and a Kubernetes example: [Health and readiness](../../guide/ssr-production#health-and-readiness).

### Warming

The handler starts warming as it is made, through the caches the requests use. The [`warm`](./#options) option says how much (`WARM_LEVELS`):

| `warm`                | What it does before `/ready` says ready                                                                                                           |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `'none'`              | Nothing                                                                                                                                           |
| `'modules'` (default) | Imports the live and canary releases' `cargo.mjs` files and, with `render`, `proxy` or `preview` and a server module loader, their server modules |
| `'render'`            | Then renders each `ssr` app once, with empty props, in one call (its cargo runs then)                                                             |

`handler.warmed` resolves with what it did:

```ts
type WarmReport = {
  level: WarmLevel
  ms: number
  cargo: number // cargo modules imported
  modules: number // server modules imported
  rendered: number // apps rendered once ('render')
  failures: { app: string; what: 'state' | 'cargo' | 'module' | 'render'; error: string }[]
}
```

A failure is logged and leaves that app cold. `warmed` never rejects, and `/ready` says ready once it settled.

Requests are answered while it runs. To take no traffic before, listen once `warmed` resolved (as `sail serve --workers` does in each worker), or let a load balancer probe `/ready`.

### Stopping

Call `handler.stopping()` when the server begins a graceful stop (`SIGTERM`), before it closes. `/ready` answers `stopping` from then on, so a load balancer takes the server out while the requests in flight finish. [The example](./#the-handler) does both.

## The Release Index

`GET /{rootBase}/_mariner/releases`, with `releaseIndex` (`sail serve --release-index`): each app's live release, canary and kept releases. [`sail check --against <url>`](../../guide/check#against-what-is-deployed) reads it to see them on a server. `404` without the option.

```ts
type ReleaseIndexAnswer = { version: 1; apps: Record<string, IndexedApp> }

type IndexedApp = {
  manifest: IndexedManifest | null // the live build's (null: the app has only release records)
  live: string | null
  canary: { release: string; share: number } | null
  releases: { id: string; at: string; manifest: IndexedManifest }[]
}
```

It is JSON, `no-store`. An `IndexedManifest` has the manifest's `name`, `exports`, `imports`, `types`, `lighthouse` and `helm`: no cargo, no code.

## The Release Choice

`GET /{rootBase}/_mariner/choice` says which release each app runs for this visitor, as JSON, `no-store`. The [island runtime](../../guide/islands) asks it on a page without an import map, with the visitor's cookies, so a canary and an override reach such a page too. You do not call it yourself. `sail dev` has no releases, and so no choice.

How a release is chosen: [How a Choice Is Applied](../../guide/releases#how-a-choice-is-applied).

## Advanced

### The Visitor's Headers

In [the pipe](#the-pipe), every header of the call that is not the call's own is the visitor's. The call's own are `Accept`, `Accept-Encoding`, `Authorization`, `Content-Type`, `Content-Length`, `Host`, `Expect`, the connection's (`Connection`, `Keep-Alive`, `Transfer-Encoding`, `TE`, `Trailer`, `Upgrade`, `Proxy-*`) and every `Mariner-*` header but `Mariner-Release`, the visitor's override.

So a backend sends the visitor's `User-Agent` or none, never its HTTP client's. Where the client always adds the header (the JDK's, Mint's), send an empty one.

The header names are `URL_HEADER`, `PAGE_HEADER_PREFIX`, `ISLAND_ERRORS_HEADER` and `ISLAND_REDIRECT_HEADER` in the code (`proxy/page-endpoint.ts`).

### The Packages' Side

The [packages for backends](../../guide/backends) (`integrations/`: Go, Python, Ruby, Java, .NET, Elixir, Rust) call the page endpoint from a middleware, through the pipe by default. [Their settings](../../guide/backends#settings) are the same environment variables everywhere, `MARINER_RENDER_URL` first: it is the render endpoint's URL, and they post to its sibling `…/_mariner/page`. This is what one does, for when you write your own:

- **The helpers** write `<mariner-island ssr name="…" props="…">fallback</mariner-island>` (`ssr` first, the props JSON in the attribute, escaped as the [Islands guide](../../guide/islands) says), and the script [`embeddedCargo`](./rendering#embeddedcargo) writes.
- **The call**: on a `200` HTML page holding `<mariner-island` the middleware posts the page's bytes, the visitor's URL and forwarded headers, the page's `Cache-Control`, `Content-Security-Policy` and `Vary` as `Mariner-Page-*`, the base and the mode.
- **Charsets**: the page goes in UTF-8. One in another charset is converted, and the answer converted back as it arrives, a character it cannot write as a numeric reference.
- **The timeout** (`MARINER_RENDER_TIMEOUT`, 1.5 s) runs until the answer's headers and first part, none after them: a streamed page may take as long as its slowest island.
- **A failure until then** (no answer, the timeout, a status other than `200`, an answer that is no page) sends the page as it was, with every `<mariner-island ssr ` made `<mariner-island `, so those islands mount in the browser. It logs one line.
- **An answer that breaks off** after its first part cannot be taken back: the visitor's response ends there, aborted, with one log line.
- **Part by part**: the answer's body is copied as it arrives, its `Content-Length` with a buffered answer, chunked with a streamed one. A streamed answer's first part comes on its own, so the middleware reads, writes and flushes it apart from the rest, which costs the backend more CPU than a buffered page ([what it costs](../../guide/backends#streamed-pages)).
- **Behind `sail serve --proxy`** (the `Mariner-Proxy: 1` request header) it posts nothing: the proxy renders the page.

**With `MARINER_PAGE_FORM=json`** (each package's `form` option) the middleware posts [the JSON form](#the-json-form) instead, as the packages did before the pipe. It sends the answer's `html` with its `headers` and `cookies` applied, and logs each island's `error`. The fallback is the same, the timeout is the deadline for the whole answer, and a streamed `MARINER_STREAM` is logged once and ignored. The pipe costs the backend less ([the measures](https://github.com/xenossolitarius/mariner/blob/main/ROADMAP.md)).

**The Laravel package** places the islands itself by default, through the [render endpoint](#the-render-endpoint) (`MARINER_PAGE_FORM=render`: one call or one per app, its NDJSON when streamed). `MARINER_PAGE_FORM=pipe` pipes the page: [the pipe form](../../guide/laravel#the-pipe-form).

- It posts the page as proxy mode makes it: the `ssr` islands as written, each app's cargo from `Mariner::cargo()` as an embedded script. The headers, the timeout and the fallback are the same.
- `MARINER_STREAM` and the route's `mariner:stream`, `mariner:in-order` or `mariner:buffered` become `Mariner-Stream`. The answer is read whole when buffered, and written part by part through a `StreamedResponse` when streamed (buffered when PHP compresses its output).
- A buffered answer that breaks off falls back too, since nothing has gone out.
- A page whose view called `Mariner::island()` first (its `context` has no place in the pipe), or in a charset other than UTF-8, keeps the render calls.

**For your tests**, `integrations/fixtures/page-endpoint.mjs` answers both forms as this endpoint does, with a pretend render. A page holding one of these gets:

| In the page                              | The fake answers                                                   |
| ---------------------------------------- | ------------------------------------------------------------------ |
| `fixture:status=N`                       | That status                                                        |
| `fixture:delay=N`                        | After waiting before its headers                                   |
| `fixture:pause=N`                        | With a wait between its two parts                                  |
| `fixture:cut`                            | A body that breaks off after the first part                        |
| `fixture:bad-json`, `fixture:bad-answer` | In the JSON form: an answer that is no JSON, or one without `html` |

### Over a Unix Socket

A backend on the same machine may call the render and page endpoints over a Unix domain socket: `sail serve --render --socket <path>` listens there ([Unix socket](../cli/serve#unix-socket)). In a server of your own, `http.createServer(toNodeListener(handler)).listen(path)` does. Node then removes the file when the server closes, and its buffers stay the system's: `sail serve --socket-buffer` is the CLI's.

The callers give the path as `MARINER_RENDER_SOCKET` next to `MARINER_RENDER_URL`, and the least size of each connection's buffers as `MARINER_RENDER_SOCKET_BUFFER` (128 KiB by default, or `off`). `mariner-fe/next` and `mariner-fe/nuxt` take them as `socket` and `socketBuffer` too. When to choose a socket: [Over a Unix socket](../../guide/ssr-production#over-a-unix-socket).

### Who Else Calls the Render Endpoint

[`mariner-fe/next`](../../guide/next#two-ways-to-render) and [`mariner-fe/nuxt`](../../guide/nuxt#two-ways-to-render) call it when given a `url` (or `MARINER_RENDER_URL`) in place of `dist`, at the edge as well.

The release choice, the dir's state and the cargo modules are the handler's own: each `cargo.mjs` is imported once for both. An island's pinned `src` runs no second cargo in the browser. The [Nitro module](../../guide/nitro#the-render-endpoint) has the server modules in its server build.

### In `sail dev`

`sail dev` answers the same paths with the same JSON, checks and status codes, rendering the apps' sources through their Vite dev servers ([the endpoint in `sail dev`](../../guide/render-service#the-endpoint-in-sail-dev)). What differs:

- **No `404` and no `401`**: it always answers, whatever `--no-ssr` says, and it has no secret.
- **No releases**: each island's `src` is the app's dev `navigator.js`, and there is no `release`.
- **The head's CSS links** are marked `data-mariner-dev`. The dev `importmap.js` removes them once the app mounted.
- **The `context`** carries the cargo values. A call's `cargo` goes by each app's `cargo.mode` in its `mariner.config`. A `page` app given none has the context's, else a run of its sample `cargo.ts`, else `null`.
- **Always `no-store`**, and no cookies.
- **A call may take** the dev renderer's 5 s. Both answer in parts too: the render endpoint's NDJSON, the page endpoint's streamed pipe.
