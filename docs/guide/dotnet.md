# ASP.NET Core

::: warning Experimental
The .NET package is part of [server rendering](./server-rendering), which is experimental: its API and what it puts in a page may change in a minor release. It is tested with .NET 10 (ASP.NET Core 10, Razor Pages, Blazor).
:::

`Mariner.AspNetCore` puts server-rendered Mariner islands in ASP.NET Core pages: Razor views and pages, Blazor's static server rendering, minimal APIs. A Tag Helper (or a Blazor component) writes the islands, and a middleware pipes each finished page through Mariner's page endpoint: one call that sends the page as it is and copies Mariner's answer to the browser as it arrives. The page then goes out with each app's HTML inside its island, the apps' CSS and cargo in its `<head>`, and each island pinned to the release that rendered it. The browser [hydrates](./islands#server-rendered-html-ssr) what it finds. When Mariner is slow or down, the page goes out anyway and the islands mount in the browser, as they would without server rendering.

```cshtml
<head>
  <script type="module" src="https://cdn.example.com/cdn/mariner-island.js"></script>
</head>
<body>
  <mariner-island name="catalog" props="new { category }" id="catalog-1"><p>Loading…</p></mariner-island>
</body>
```

```html
<head>
  <script type="module" src="https://cdn.example.com/cdn/mariner-island.js"></script>
  <link rel="stylesheet" href="https://cdn.example.com/cdn/catalog/style-Vb2kq0sT.css" data-mariner-css="catalog" />
</head>
<body>
  <mariner-island ssr name="catalog" props='{"category":"boots"}' id="catalog-1" src="…/catalog/navigator-Hk3xQ9aB.js">
    <ul class="products">
      …
    </ul>
  </mariner-island>
</body>
```

## What you need

- .NET 10.
- Apps built with [`ssr: true`](./server-rendering#ssr-true-and-the-server-build), served by `sail serve --render` (or `createMarinerHandler({ render })`, the Nitro module with `render`), with `SAIL_RENDER_SECRET` set. ASP.NET Core calls it from the server, so it can be on an internal address. `--render-origin` is the origin the browser loads the build from.
- The island runtime on the page (`mariner-island.js` from the build, [Islands](./islands)).

## Install

The package lives in the Mariner repository, in `integrations/dotnet/`, and is not on NuGet yet. Until it is, reference the project from a checkout:

```xml
<ItemGroup>
  <ProjectReference Include="../mariner/integrations/dotnet/src/Mariner.AspNetCore/Mariner.AspNetCore.csproj" />
</ItemGroup>
```

```csharp
// Program.cs
builder.Services.AddMariner();

var app = builder.Build();
app.UseExceptionHandler("/error");
app.UseResponseCompression(); // if you compress: before Mariner, so Mariner sees the page uncompressed
app.UseMariner();
app.UseStaticFiles();
// … Razor Pages, MVC, Blazor, minimal APIs
```

`UseMariner()` goes after the exception handler and compression and before whatever makes pages.

## Configuration

`AddMariner()` reads the configuration's keys with the environment's names, so the environment variables work as they are; `AddMariner(options => …)` sets them in code, after the configuration.

| Configuration                  | `MarinerOptions`  | Default                                                                                |
| ------------------------------ | ----------------- | -------------------------------------------------------------------------------------- |
| `MARINER_RENDER_URL`           | `Url`             | none: nothing rendered, the islands mount in the browser                               |
| `MARINER_RENDER_SECRET`        | `Secret`          | none (`Authorization: Bearer …` when set)                                              |
| `MARINER_RENDER_TIMEOUT`       | `Timeout`         | `1.5` seconds                                                                          |
| `MARINER_BASE`                 | `Base`            | none: the page base of the apps' routes                                                |
| `MARINER_STREAM`               | `Stream`          | buffered; `in-order` or `any-order` (`true`): [streamed](#streamed-pages)              |
| `MARINER_PAGE_FORM`            | `Form`            | `pipe`; `json`: [the JSON form](#the-json-form), buffered only                         |
| `MARINER_PROXY`                | `Proxy`           | `false` (`1`, `true`, `on`, `yes`): Mariner in front for every request                 |
| `MARINER_ISLAND_REDIRECTS`     | `IslandRedirects` | `false`; `true`: [an island's redirect](#an-island-s-redirect) is the page's           |
| `MARINER_RENDER_SOCKET`        | `Socket`          | none: TCP to the URL's host and port; else [a Unix socket](#over-a-unix-socket)        |
| `MARINER_RENDER_SOCKET_BUFFER` | `SocketBuffer`    | `128k`: the socket's buffers raised to it; `off` the OS's ([why](#over-a-unix-socket)) |
|                                | `ForwardHeaders`  | `cookie`, `mariner-release`, `accept-language`, `user-agent`                           |
|                                | `ForwardCookies`  | null: every cookie of the `Cookie` header                                              |

`MARINER_RENDER_URL` is the render endpoint, `https://mariner.internal/cdn/_mariner/render`; the package calls its sibling, the page endpoint `…/_mariner/page`.

### Over a Unix socket

With Mariner on the same machine (the same VM, or one Kubernetes pod with the socket in a volume both containers mount), the calls can go over a Unix domain socket instead of TCP: start Mariner with `sail serve --render --socket /run/mariner/mariner.sock` and set the path ([Over a Unix socket](./server-rendering#over-a-unix-socket)).

```json
{
  "MARINER_RENDER_URL": "http://localhost/cdn/_mariner/render",
  "MARINER_RENDER_SOCKET": "/run/mariner/mariner.sock"
}
```

Every call, in both forms and every stream mode, connects to that file (`SocketsHttpHandler`'s `ConnectCallback` with a `UnixDomainSocketEndPoint`) instead of the URL's host and port, which still make the `Host` header. The socket's calls keep their own connections, apart from TCP's, with the same handler settings, and never go through a proxy (`HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`, `HttpClient.DefaultProxy`). An `https` URL is called as `http` over it (the socket has no TLS). A socket that is missing or refuses is a failed call like any other: the page as it was, its islands mounting in the browser, one warning naming the socket.

Each new connection raises its socket's receive and send buffers to 128 KiB before it connects (`MARINER_RENDER_SOCKET_BUFFER`, `SocketBuffer`). macOS gives a Unix socket 8 KiB buffers (TCP 128 KiB), so a large page would cross it in many small reads, costing CPU that TCP does not. A buffer the OS already makes larger is left alone: Linux's defaults (about 208 KiB) are never lowered. Set a size in bytes or with `k` or `m` (`256k`, `1m`; 1024 at least), or `off` (or `0`) to leave the OS's buffers alone. Another value is warned about once and the default used. Kept connections keep their buffers, and TCP calls are not touched.

## Razor views and pages

Add the Tag Helpers in `_ViewImports.cshtml`:

```cshtml
@addTagHelper *, Mariner.AspNetCore
```

```cshtml
<mariner-cargo app="cart" data="Model.CartCargo" nonce="@nonce" />

<mariner-island name="cart" props="Model.Cart" id="cart" loading="visible" class="wide">
  <p>Loading your cart…</p>
</mariner-island>
<mariner-island name="reviews" ssr="false"></mariner-island>
```

`<mariner-island>` writes the island's tag with `ssr` first, then `name`, `props`, `id`, `src`, `loading`, `timeout` and any other attribute as Razor writes it; its content is the fallback. `props` takes a C# value, not text (`props="Model.Cart"`, `props="new { id = 42 }"`): System.Text.Json writes it with the web defaults (camelCase property names, dictionary keys as they are), it must be a JSON object, and the JSON is HTML-escaped in the attribute with U+2028 and U+2029 as JSON escapes ([From a Server Template](./islands#from-a-server-template)). `ssr="false"` writes a client-only island. A hand-written island in a view with the Tag Helpers on is theirs too; `<!mariner-island>…</!mariner-island>` opts one out.

`<mariner-cargo>` writes an app's [cargo from the backend](./server-rendering#cargo-from-the-backend) for this page view, `<script type="application/json" data-mariner="cargo" data-app="cart">`, its JSON not HTML-escaped and `<` written as a JSON escape. Mariner sends it to the app's render, and the browser's code reads the same script.

`@Html.MarinerIsland("cart", Model.Cart, "<p>Loading…</p>", id: "cart")` and `@Html.MarinerCargo("cart", data, nonce)` write the same from a view; `MarinerHtml.Island(…)` and `MarinerHtml.Cargo(…)` return the strings for your own code.

## Blazor

Blazor's [static server rendering](https://learn.microsoft.com/en-us/aspnet/core/blazor/components/render-modes) makes the whole page on the server, so the middleware renders its islands like any other page's. Add the namespace in `_Imports.razor`:

```razor
@using Mariner.AspNetCore.Components
```

```razor
<MarinerCargo App="cart" Data="cartCargo" />

<MarinerIsland Name="cart" Props="cart" Id="cart">
  <p>Loading your cart…</p>
</MarinerIsland>
```

`MarinerIsland` takes `Name`, `Props`, `Id`, `Src`, `Loading`, `Timeout`, `Ssr` and any other attribute; its child content is the fallback. What is particular to Blazor:

- **Enhanced navigation.** Blazor's script fetches the next page and patches the DOM in place of a page load. In static rendering the island is written with `data-permanent` (its `Id`, else its `Name`): when the next page has an island with the same value, Blazor keeps the one running, the app and its state, and updates its attributes, so new `props` reach the app as an update. An island the next page does not have is removed (its app unmounts), and one the page did not have is added and started by the island runtime. Give two islands of one app different `Id`s when they are different islands.
- **Links and Helm.** The island is written with `data-enhance-nav="false"`, so Blazor leaves the links inside it to the browser: an app's router (or a `HelmLink`) handles its own links, and a plain link to one of the apps' routes goes to [Helm](./helm), which navigates in the page when that app is on it, else the browser loads the page. For a link of your Blazor page to an app's route, add `data-enhance-nav="false"` to the link (or a container) for the same; without it, Blazor fetches the page from the server, which renders the route's islands, and patches it in.
- **`[StreamRendering]`.** A page with streaming rendering sends its first HTML early and its updates later in the same response. The middleware holds such a page whole and renders it once, the updates included (an island in an update, inside Blazor's `<blazor-ssr>` template, is rendered too): the page goes to Mariner when it is finished, as if it did not stream (what can stream is Mariner's answer, [Streamed pages](#streamed-pages)). Leave streaming rendering off on pages whose islands matter more than an early first byte, or render the slow part on the client.
- **Interactive components.** In a component with an interactive render mode (Server, WebAssembly, Auto, prerendered or not), `MarinerIsland` writes no `ssr`, `data-permanent` or `data-enhance-nav`: Blazor renders that part again in the browser and would replace the server's HTML, so the island is client-only and its app mounts in the browser. Keep its fallback the same between renders: once the app runs, the island's children are the app's, not Blazor's.
- **Not a microfrontend.** A Blazor app is the host page here. A Blazor app as one of Mariner's microfrontends (an island) is not planned: each would bring its own .NET runtime to the page.

## The middleware

`UseMariner()` looks at each response the app makes. A `200` HTML response (`text/html`, or no type) to a request that is not `HEAD`, not compressed, not an attachment and not a file is held while the app writes it: its writes and flushes stay in memory until the app is done. Then, when the page holds `<mariner-island`, the middleware posts it as it is to the page endpoint ([the pipe](#the-page-endpoint)) and sends what the endpoint answers, as it arrives:

- the page with its islands rendered and the head part (the apps' CSS, cargo, state) before `</head>`, its `Content-Length` set when Mariner sends one (a buffered page);
- `Cache-Control`: the answer's, in place of the page's (the strictest of the two; see [Caching](#caching));
- `Vary`: the answer's names added to the page's;
- `Set-Cookie`: the answer's cookies (a drawn canary seed) after the page's own;
- `X-Accel-Buffering: no` on a streamed page.

`MarinerPages.WriteAsync(body, responseHeaders, url, requestHeaders, output)` does the same to a stream of your own, and `MarinerPages.RenderAsync(…)` gives the page's bytes (the answer read whole). With `MARINER_PAGE_FORM=json` the middleware and both of these post the page in the endpoint's [JSON form](#the-json-form) instead.

### Streamed pages

With `MARINER_STREAM=in-order` (`options.Stream = MarinerOptions.StreamInOrder`) the page comes back streamed top to bottom, each island in its place once its app's HTML is ready (what follows a slow island waits for it), visible without JavaScript. With `MARINER_STREAM=any-order` (or `true`) each island comes with its fallback at once and the apps' HTML at the end of the body as each render finishes, which the island runtime swaps in. Both send each app's stylesheet and module early, and the middleware flushes each part to the browser as it comes (chunked, no `Content-Length`). A streamed page goes out `no-store, private` with `X-Accel-Buffering: no`, and the canary seed cookie is set for every visitor without one. Keep no buffering proxy in front (nginx honours `X-Accel-Buffering`). The app's page is still held whole before the call: what streams is Mariner's answer. A buffered answer arrives whole (Mariner renders the page, then sends it) and is copied the same way, part by part. The JSON form is buffered only ([below](#the-json-form)).

A streamed mode's first byte leaves before any island renders: on the bench's heavy page it fell from about 30 ms to 0.7–0.9 ms, on the light page it came 31–38% sooner, and Mariner's CPU and the page's total time stayed the same. The backend pays for it, since the answer's first part arrives on its own and the middleware reads, writes and flushes it apart from the rest: the Go package measured +0.13–0.16 ms of CPU per streamed light page (+40–48%) and +6–7% on the heavy page, and ASP.NET Core pays in its own measure. Buffered, the default, is unchanged and costs the backend least; the streamed modes trade backend CPU for an early first byte.

What is not held goes out as the app writes it: another status or type, a file (`SendFileAsync`: static files, `Results.File`, or any response with `Accept-Ranges`), a response that turns off buffering to stream (`DisableBuffering()`: server-sent events, a hand-streamed page; Blazor's `[StreamRendering]` excepted, above), and a page past 8 MiB (the endpoint's own limit). When the app throws, what it had written is dropped, so the exception handler can answer. The call is made with `HttpContext.RequestAborted`: a visitor gone ends it.

### The JSON form

The middleware speaks the page endpoint in two forms. The pipe, the default, sends the page as it is and copies the answer as it arrives ([The page endpoint](#the-page-endpoint)). The JSON form posts the page inside a JSON object and reads the answer, JSON too, whole ([its call](#the-json-call)). Choose it with `MARINER_PAGE_FORM=json` (`options.Form = MarinerOptions.FormJson`); `pipe`, or no value, is the pipe, and any other value is the pipe with one warning at start-up.

The pipe costs the backend less (no JSON to build or read on either side) and streams. The JSON form fits an app that wants each island's result as data rather than a header to parse (`PageClient.PostAsync(payload)` gives a `PageAnswer`: `Islands`, each with its `error` and `cached`, and `Rendered`), or one whose calls to Mariner pass an intermediary (a WAF, a proxy) that refuses HTML request bodies.

The JSON form is buffered only: with `MARINER_STREAM=in-order` or `any-order` the middleware logs `Mariner: the JSON form is buffered only; MARINER_STREAM=in-order is ignored` once, at start-up, and sends each page whole, with its `Content-Length`. Everything else is as with the pipe: the same `Cache-Control`, `Vary` and cookies on the page, the same warning for the islands left to the browser (the answer's `islands` with an `error`), the same [failures](#failures). Its timeout bounds the whole call, the answer read whole.

## Apps with routes

An app with routes (Helm's `defineRoutes`, vue-router or React Router on Helm's history; see [Helm on the server](./server-rendering#helm-on-the-server)) renders the route of the page's URL. Its routes match the URL's path under the page base, the prefix the page gives the browser in `window.__MARINER__.helm.base`. Send the same base with the calls: `MARINER_BASE` (`options.Base`). A base that is not a path starting with `/` fails the call: the page's islands mount in the browser, with one warning.

### An island's redirect

An app may go elsewhere while it renders on the server: a loader's `redirect()`, a guard that sends a visitor without a session to `/login`. By default the page goes out with that island left to the browser, where its app navigates. With `MARINER_ISLAND_REDIRECTS=true` (`options.IslandRedirects`) the page itself is the redirect: a `302` to where the island went, with `Cache-Control: no-store`, the page's cookies and the answer's, and no body. The first island of the page that redirected decides; a redirect to the page's own URL is none. A [streamed page](#streamed-pages) has sent its status before its islands render, so it goes out as by default. With [Mariner in front](#proxy-mode) the middleware passes the setting on as the response header `Mariner-Island-Redirects: 1`, which an endpoint can set for its own page (`1` or `0`). Only the middleware redirects: `MarinerPages.WriteAsync` and `RenderAsync` have no status to give, so they give the page.

## What is forwarded

Each call sends the page's full URL (`Request.GetEncodedUrl()`) and the request headers in `ForwardHeaders`:

| Header            | Why                                                                                                    |
| ----------------- | ------------------------------------------------------------------------------------------------------ |
| `cookie`          | The canary seed (`mariner_seed`) and the override cookie (`mariner_release`) choose each app's release |
| `mariner-release` | An override by header (`sail serve --overrides`)                                                       |
| `accept-language` | What the apps' `render()` may render by (its `request` has these headers)                              |
| `user-agent`      | The same                                                                                               |

The `Cookie` header goes as the browser sent it, the app's own cookies (authentication, antiforgery) included. To send only Mariner's, set `options.ForwardCookies = ["mariner_seed", "mariner_release"]`. Never add `authorization`. Behind a proxy, use the forwarded headers middleware so the URL has the visitor's scheme and host.

## Failures

A missing or wrong `MARINER_RENDER_URL`, a connection failure, the timeout, an error status (`401` for a wrong secret, `400`, `413`, `5xx`), or an answer that is not a page: the page goes out with its content as it was, and one warning is logged (`ILogger<MarinerPages>`). The only change is that its islands lose `ssr`: every `<mariner-island ssr ` (the helpers' exact form) becomes `<mariner-island `, so each island mounts its app over its fallback, as without server rendering, instead of hydrating a fallback as if it were the app's HTML. The page keeps its own `Cache-Control` and sets no cookie.

An island that fails alone (an app that throws on the server, one without `ssr`, a render past `--render-timeout`) is not a failure of the call: it keeps its fallback and mounts in the browser, the others are rendered, and one warning lists those left to the browser (the answer's `Mariner-Island-Errors`; on a streamed page Mariner logs them).

The timeout is the deadline for the answer's first byte: connecting, sending the page and Mariner's render (a buffered page) or its first part (a streamed one). Once the answer started, it is the page: it is not bounded by the timeout (Mariner's own `--render-timeout` bounds the renders), and an answer that breaks off (Mariner gone mid-page) leaves the page cut short, one warning logged, and the response aborted (`HttpContext.Abort()`, as YARP aborts one) so the browser and any cache see it incomplete. What the server had not yet sent when it aborts is dropped.

In the JSON form an answer that is not JSON of the right shape (no `html`, a `headers` that is not an object of strings, …) fails the call too, and the timeout bounds the whole call: connecting, sending the page and reading the answer. Its answer is read whole before the page goes out, so it cannot break off mid-page.

A page in another charset than UTF-8 (the `Content-Type`'s `charset`, any encoding .NET has: US-ASCII, Latin-1 and the Unicode ones built in, the others once the app registers `CodePagesEncodingProvider`) goes to Mariner in UTF-8 and comes back in its charset as it arrives, the characters it lacks as character references; a charset .NET does not have, or bytes that are not of it, are a failure, the islands left to the browser.

## CSP nonce

When the page has a `Content-Security-Policy` header with a nonce, the call sends the header, and everything Mariner adds to the page (the stylesheet links, the cargo and state scripts) carries the nonce. Mariner's own scripts read it from the page as described in [Content Security Policy](./csp). Give `<mariner-cargo>` the same nonce.

## Caching

The page is never made more cacheable than it was. The answer's `Cache-Control` is `no-store, private` when the page view depends on the visitor (per-request cargo, cargo from the backend, a canary, an override); otherwise `no-cache`, with the page's own `private` kept. Each island's `src` pins the release that rendered it, so a cached page loads the code that matches its HTML: keep releases for as long as cached pages may name them (`sail link --prune --grace`, [Releases](./releases)). Register output caching after `UseMariner()`: it then keeps the page as the view made it, and the middleware renders that copy on each request. Registered before, it would keep one visitor's rendered page (their cargo, their canary side) for the next.

## Proxy mode

With [Mariner in front of the site](./proxy) (`sail serve --proxy http://aspnet.internal --rootBase cdn`), Mariner renders the islands of the pages it passes on, and the package renders nothing. Every request Mariner sends carries `Mariner-Proxy: 1`; on such a request (or on every request with `MARINER_PROXY=true`) the middleware makes no call, the page keeps its `ssr` islands as the view wrote them, and an HTML response gets `Mariner-Base` (from `MARINER_BASE`), and `Mariner-Island-Redirects: 1` with `MARINER_ISLAND_REDIRECTS`, unless it has them. `MARINER_RENDER_URL` may stay set: a request that did not come through Mariner still renders through the endpoint.

## In development

`sail dev` answers the page endpoint too ([The endpoint in `sail dev`](./server-rendering#the-endpoint-in-sail-dev)): point the package at it, and your pages render the apps from their sources.

```jsonc
// appsettings.Development.json
{
  "MARINER_RENDER_URL": "http://localhost:3000/cdn/_mariner/render",
  "MARINER_RENDER_TIMEOUT": "6",
}
```

The timeout is longer because `sail dev` takes up to 5 seconds, an app's first render the longest. In the layout, load `sail dev`'s `importmap.js` before the island runtime ([the dev import map](./dev-server#the-dev-import-map)):

```cshtml
<environment include="Development">
  <script src="http://localhost:3000/cdn/importmap.js"></script>
  <script type="module" src="http://localhost:3000/cdn/mariner-island.js"></script>
</environment>
<environment exclude="Development">
  <script type="module" src="https://cdn.example.com/cdn/mariner-island.js"></script>
</environment>
```

In `sail dev` each island's `src` is the app's dev `navigator.js`, the answer is always `no-store`, and no secret is checked.

## The page endpoint

The package is a helper and one call, the same in every language; this is the call, the page endpoint's pipe ([in the Server API](/api/server#the-pipe)), and below it [the JSON form's](#the-json-call).

`POST /{rootBase}/_mariner/page`, answered where the render endpoint is (`sail serve --render`, `createMarinerHandler({ render })`, the Nitro module with `render`, `sail dev`), with its checks: `404` when off, `405`, `401` without the secret (`Authorization: Bearer …`), `413` past 8 MiB, `400` for a bad header, errors as `{ "error": "…" }`. The body is the page as the app wrote it; the rest goes in the call's headers:

```http
POST /cdn/_mariner/page HTTP/1.1
Content-Type: text/html; charset=utf-8
Authorization: Bearer …
Mariner-Url: https://shop.example/product/1
Mariner-Page-Cache-Control: private, max-age=60
Mariner-Page-Content-Security-Policy: script-src 'nonce-…' 'strict-dynamic'
Mariner-Page-Vary: Accept-Encoding
Mariner-Base: /shop
Mariner-Stream: in-order
Cookie: …
Accept-Language: hr
User-Agent: …

<!doctype html>…
```

`Mariner-Url` is the visitor's URL, the forwarded headers go as they are (the visitor's `User-Agent`, or none: never one of HttpClient's, and no `traceparent` of the request's activity), `Mariner-Page-*` are the page's own response headers the answer depends on, `Mariner-Base` the page base, `Mariner-Stream` the stream mode (none: buffered). Mariner renders every `ssr` island (not `stream`, not `data-mariner-rendered`) with the request, the base and the nonce, the page's cargo scripts as the call's cargo, and answers the page:

```http
HTTP/1.1 200 OK
Content-Type: text/html; charset=utf-8
Cache-Control: no-store, private
Vary: Accept-Encoding, Cookie
Set-Cookie: mariner_seed=…; Path=/; SameSite=Lax; HttpOnly
Mariner-Island-Errors: [{"app":"cart","id":"cart","error":"…"}]
Content-Length: …

<!doctype html>… (the islands rendered, the head part in) …
```

The package copies the body as it arrives, sets `Cache-Control`, merges `Vary`, appends each `Set-Cookie`, passes `X-Accel-Buffering`, and logs `Mariner-Island-Errors`. A buffered answer whose island redirected names where in `Mariner-Island-Redirect`, for the page's own [redirect](#an-island-s-redirect). A page with nothing to render here comes back as it was, without `Cache-Control` or `Vary`. `PageClient.PipeAsync(PageCall)` makes the call alone and gives the answer (`HttpResponseMessage`) with its body unread, for an app that sends its pages another way.

### The JSON call

With `MARINER_PAGE_FORM=json` the same endpoint gets the page in JSON ([in the Server API](/api/server#the-page-endpoint)): `Content-Type: application/json`, the secret as before, and the rest in the body:

```json
{
  "html": "<!doctype html>…",
  "request": { "url": "https://shop.example/product/1", "headers": { "cookie": "…", "accept-language": "hr" } },
  "headers": { "cache-control": "private, max-age=60", "content-security-policy": "…", "vary": "Accept-Encoding" },
  "base": "/shop"
}
```

`html` is the page (decoded by its charset), `request` the visitor's URL and forwarded headers (names lower case), `headers` the page's own response headers the answer depends on, `base` the page base. Mariner renders it as it renders the pipe's buffered page and answers JSON:

```json
{
  "html": "<!doctype html>… (the islands rendered, the head part in) …",
  "headers": { "cache-control": "no-store, private", "vary": "Cookie" },
  "cookies": ["mariner_seed=…; Path=/; SameSite=Lax; HttpOnly"],
  "islands": [{ "app": "cart", "id": "cart", "error": "…" }],
  "rendered": true
}
```

The package sends `html` (in the page's charset) with its `Content-Length`, sets `cache-control`, adds `vary`'s names, appends `cookies`, and logs the `islands` with an `error`. `redirect`, when an island redirected, is where to. `rendered: false`: nothing to render here, `html` is the page as sent. `PageClient.PostAsync(payload)` makes the call alone and gives the answer parsed and checked (`PageAnswer`).

## Testing your app

Leave `MARINER_RENDER_URL` unset in tests: the middleware then calls nothing and only takes `ssr` off the islands (with a warning), so pages render as they would with Mariner down. To test against a real endpoint, run `sail dev` and set the URL.

## Limits

- The page waits for the app: a streamed response (`DisableBuffering()`) is not rendered, and the page goes to Mariner whole (what streams is the answer); [Mariner in front](./proxy) streams the site's page as it comes.
- Islands do not nest: an island's content is its fallback or its HTML.
- The JSON form is buffered only ([The JSON form](#the-json-form)).
- A redirect while an app renders does not redirect the page unless you ask for it ([An island's redirect](#an-island-s-redirect)), and never a streamed one: the island is left to the browser.
- Islands inside interactive Blazor components are client-only, and a Blazor app is not a microfrontend ([Blazor](#blazor)).
- The package is not on NuGet yet ([Install](#install)).
