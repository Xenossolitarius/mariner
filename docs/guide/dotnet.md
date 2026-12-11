# ASP.NET Core

::: warning Experimental
The .NET package is part of [server rendering](./server-rendering), which is experimental: its API and what it puts in a page may change in a minor release. It is tested with .NET 10 (ASP.NET Core 10, Razor Pages, Blazor).
:::

`Mariner.AspNetCore` puts server-rendered Mariner islands in ASP.NET Core pages: Razor views and pages, Blazor's static server rendering, minimal APIs. A Tag Helper (or a Blazor component) writes the islands, and a middleware sends each finished page to Mariner's page endpoint in one call. The page then goes out with each app's HTML inside its island, the apps' CSS and cargo in its `<head>`, and each island pinned to the release that rendered it. The browser [hydrates](./islands#server-rendered-html-ssr) what it finds. When Mariner is slow or down, the page goes out anyway and the islands mount in the browser, as they would without server rendering.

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

| Configuration            | `MarinerOptions` | Default                                                      |
| ------------------------ | ---------------- | ------------------------------------------------------------ |
| `MARINER_RENDER_URL`     | `Url`            | none: nothing rendered, the islands mount in the browser     |
| `MARINER_RENDER_SECRET`  | `Secret`         | none (`Authorization: Bearer …` when set)                    |
| `MARINER_RENDER_TIMEOUT` | `Timeout`        | `1.5` seconds, the whole call                                |
| `MARINER_BASE`           | `Base`           | none: the page base of the apps' routes                      |
| `MARINER_PROXY`          | `Proxy`          | `false`: Mariner in front for every request                  |
|                          | `ForwardHeaders` | `cookie`, `mariner-release`, `accept-language`, `user-agent` |
|                          | `ForwardCookies` | null: every cookie of the `Cookie` header                    |

`MARINER_RENDER_URL` is the render endpoint, `https://mariner.internal/cdn/_mariner/render`; the package calls its sibling, the page endpoint `…/_mariner/page`.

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
- **`[StreamRendering]`.** A page with streaming rendering sends its first HTML early and its updates later in the same response. The middleware holds such a page whole and renders it once, the updates included (an island in an update, inside Blazor's `<blazor-ssr>` template, is rendered too): the page arrives when it is finished, as if it did not stream. Leave streaming rendering off on pages whose islands matter more than an early first byte, or render the slow part on the client.
- **Interactive components.** In a component with an interactive render mode (Server, WebAssembly, Auto, prerendered or not), `MarinerIsland` writes no `ssr`, `data-permanent` or `data-enhance-nav`: Blazor renders that part again in the browser and would replace the server's HTML, so the island is client-only and its app mounts in the browser. Keep its fallback the same between renders: once the app runs, the island's children are the app's, not Blazor's.
- **Not a microfrontend.** A Blazor app is the host page here. A Blazor app as one of Mariner's microfrontends (an island) is not planned: each would bring its own .NET runtime to the page.

## The middleware

`UseMariner()` looks at each response the app makes. A `200` HTML response (`text/html`, or no type) to a request that is not `HEAD`, not compressed, not an attachment and not a file is held while the app writes it: its writes and flushes stay in memory until the app is done. Then, when the page holds `<mariner-island`, the middleware posts it to the page endpoint, in one call, within the timeout, and sends what the endpoint answers:

- the page with its islands rendered and the head part (the apps' CSS, cargo, state) before `</head>`, its `Content-Length` set;
- `Cache-Control`: the answer's, in place of the page's (the strictest of the two; see [Caching](#caching));
- `Vary`: the answer's names added to the page's;
- `Set-Cookie`: the answer's cookies (a drawn canary seed) after the page's own.

What is not held goes out as the app writes it: another status or type, a file (`SendFileAsync`: static files, `Results.File`, or any response with `Accept-Ranges`), a response that turns off buffering to stream (`DisableBuffering()`: server-sent events, a hand-streamed page; Blazor's `[StreamRendering]` excepted, above), and a page past 8 MiB (the endpoint's own limit). When the app throws, what it had written is dropped, so the exception handler can answer.

## Apps with routes

An app with routes (Helm's `defineRoutes`, vue-router or React Router on Helm's history; see [Helm on the server](./server-rendering#helm-on-the-server)) renders the route of the page's URL. Its routes match the URL's path under the page base, the prefix the page gives the browser in `window.__MARINER__.helm.base`. Send the same base with the calls: `MARINER_BASE` (`options.Base`). A base that is not a path starting with `/` fails the call: the page's islands mount in the browser, with one warning.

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

A missing or wrong `MARINER_RENDER_URL`, a connection failure, the timeout, an error status (`401` for a wrong secret, `400`, `413`, `5xx`), or an answer that is not JSON of the right shape: the page goes out with its content as it was, and one warning is logged (`ILogger<MarinerPages>`). The only change is that its islands lose `ssr`: every `<mariner-island ssr ` (the helpers' exact form) becomes `<mariner-island `, so each island mounts its app over its fallback, as without server rendering, instead of hydrating a fallback as if it were the app's HTML. The page keeps its own `Cache-Control` and sets no cookie.

An island that fails alone (an app that throws on the server, one without `ssr`, a render past `--render-timeout`) is not a failure of the call: it keeps its fallback and mounts in the browser, the others are rendered, and one warning lists those left to the browser.

## CSP nonce

When the page has a `Content-Security-Policy` header with a nonce, the call sends the header, and everything Mariner adds to the page (the stylesheet links, the cargo and state scripts) carries the nonce. Mariner's own scripts read it from the page as described in [Content Security Policy](./csp). Give `<mariner-cargo>` the same nonce.

## Caching

The page is never made more cacheable than it was. The answer's `Cache-Control` is `no-store, private` when the page view depends on the visitor (per-request cargo, cargo from the backend, a canary, an override); otherwise `no-cache`, with the page's own `private` kept. Each island's `src` pins the release that rendered it, so a cached page loads the code that matches its HTML: keep releases for as long as cached pages may name them (`sail link --prune --grace`, [Releases](./releases)). Register output caching after `UseMariner()`: it then keeps the page as the view made it, and the middleware renders that copy on each request. Registered before, it would keep one visitor's rendered page (their cargo, their canary side) for the next.

## Proxy mode

With [Mariner in front of the site](./proxy) (`sail serve --proxy http://aspnet.internal --rootBase cdn`), Mariner renders the islands of the pages it passes on, and the package renders nothing. Every request Mariner sends carries `Mariner-Proxy: 1`; on such a request (or on every request with `MARINER_PROXY=true`) the middleware makes no call, the page keeps its `ssr` islands as the view wrote them, and an HTML response gets `Mariner-Base` (from `MARINER_BASE`) unless it has one. `MARINER_RENDER_URL` may stay set: a request that did not come through Mariner still renders through the endpoint.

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

The package is a helper and one call, the same in every language; this is the call.

`POST /{rootBase}/_mariner/page`, JSON in and out, answered where the render endpoint is (`sail serve --render`, `createMarinerHandler({ render })`, the Nitro module with `render`, `sail dev`), with its checks: `404` when off, `405`, `401` without the secret (`Authorization: Bearer …`), `413` past 8 MiB, `400` for a bad field, errors as `{ "error": "…" }`.

```json
{
  "html": "<!doctype html>…",
  "request": { "url": "https://shop.example/product/1", "headers": { "cookie": "…", "accept-language": "hr" } },
  "headers": { "cache-control": "private, max-age=60", "content-security-policy": "…", "vary": "Accept-Encoding" },
  "base": "/shop"
}
```

`html` is the page, `request` the visitor's request (header names lower case), `headers` the page's own response headers the answer depends on, `base` the page base. Mariner renders the page as the [proxy](./proxy) renders a buffered page: every `ssr` island (not `stream`, not `data-mariner-rendered`) in one render with the request, the base and the nonce, the page's cargo scripts as the call's cargo.

```json
{
  "html": "<!doctype html>… (the islands rendered, the head part in) …",
  "headers": { "cache-control": "no-store, private", "vary": "Cookie" },
  "cookies": ["mariner_seed=…; Path=/; SameSite=Lax; HttpOnly"],
  "islands": [{ "app": "cart", "id": "cart", "error": "…" }],
  "rendered": true
}
```

The package sends `html`, sets `cache-control`, adds `vary`'s names, appends `cookies`, and logs the `islands` with an `error`. `rendered: false`: nothing to render here, `html` is the page as sent.

## Testing your app

Leave `MARINER_RENDER_URL` unset in tests: the middleware then calls nothing and only takes `ssr` off the islands (with a warning), so pages render as they would with Mariner down. To test against a real endpoint, run `sail dev` and set the URL.

## Limits

- Buffered: the page waits for the call, and a streamed page (`DisableBuffering()`) is not rendered; [Mariner in front](./proxy) streams.
- Islands do not nest: an island's content is its fallback or its HTML.
- A redirect while an app renders does not redirect the page: the island is left to the browser.
- Islands inside interactive Blazor components are client-only, and a Blazor app is not a microfrontend ([Blazor](#blazor)).
- The package is not on NuGet yet ([Install](#install)).
