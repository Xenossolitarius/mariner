# Mariner.AspNetCore

Mariner islands in ASP.NET Core pages: a Tag Helper for Razor views and pages, a `<MarinerIsland>` component for
Blazor's static server rendering, both writing the island tag and an app's cargo script, and a middleware that pipes
each page holding islands through Mariner's page endpoint (`POST /{rootBase}/_mariner/page` with
`Content-Type: text/html`), which renders its `ssr` islands on the server and answers the page, copied to the browser
as it arrives; or, with `MARINER_PAGE_FORM=json`, posts it in the endpoint's JSON form, buffered.

Server rendering is **experimental**, and so is this package. Guide: [docs/guide/dotnet.md](../../docs/guide/dotnet.md).
Not on NuGet: reference the project from a checkout (`src/Mariner.AspNetCore/Mariner.AspNetCore.csproj`). .NET 10.

## Setup

```csharp
builder.Services.AddMariner(); // MARINER_RENDER_URL and the rest from the configuration (the environment)

var app = builder.Build();
app.UseExceptionHandler("/error");
app.UseMariner(); // before static files and the endpoints
```

## Razor views and pages

`@addTagHelper *, Mariner.AspNetCore` in `_ViewImports.cshtml`, then:

```cshtml
<mariner-cargo app="cart" data="Model.CartCargo" nonce="@nonce" />
<mariner-island name="cart" props="Model.Cart" id="cart"><p>Loading…</p></mariner-island>
```

The island writes `<mariner-island ssr name="cart" props="{&quot;count&quot;:2}" id="cart"><p>Loading…</p></mariner-island>`:
`ssr` first (`ssr="false"` for a client-only island), the props (a C# value that serializes to a JSON object,
System.Text.Json with the web defaults) in the attribute, HTML-escaped (U+2028 and U+2029 as JSON escapes), its
content the fallback, then `id`, `src`, `loading`, `timeout` and any other attribute as Razor writes it. The cargo tag
writes the app's cargo for this page view as `<script type="application/json" data-mariner="cargo" data-app="cart">`,
`<` as a JSON escape. `@Html.MarinerIsland(…)` and `@Html.MarinerCargo(…)` write the same; from C#,
`MarinerHtml.Island(…)` and `MarinerHtml.Cargo(…)` return the strings.

## Blazor

`@using Mariner.AspNetCore.Components` in `_Imports.razor`, then:

```razor
<MarinerCargo App="cart" Data="cartCargo" />
<MarinerIsland Name="cart" Props="cart" Id="cart"><p>Loading…</p></MarinerIsland>
```

In static server rendering the island gets `data-permanent` (its `Id`, else its `Name`: Blazor's enhanced navigation
keeps a running island when the next page has the same one, its attributes updated) and `data-enhance-nav="false"`
(Blazor leaves the links inside it to the browser and Helm). Inside an interactive component (Server, WebAssembly,
Auto) it is client-only, as Blazor renders that part again in the browser.

## The middleware

On a `200` HTML response that is neither streamed (`DisableBuffering()`) nor a file (`SendFileAsync`,
`Accept-Ranges`) and holds `<mariner-island`, it holds the page until the app is done, then posts its bytes (in UTF-8:
a page in another charset is converted, and the answer converted back as it arrives) with the request's URL and
forwarded headers, the page's `Cache-Control`, `Content-Security-Policy` and `Vary` (as `Mariner-Page-*`), the page
base and the stream mode, and sends the answer as it arrives: its `Cache-Control` in place of the page's, its `Vary`
names added to the page's, its cookies after the page's own, `X-Accel-Buffering`, its `Content-Length` when it has one
(buffered), else chunked and flushed part by part (`MARINER_STREAM`: `in-order`, `any-order`). With
`MARINER_ISLAND_REDIRECTS` a buffered page whose island redirected while it rendered is sent as a `302` to where the
island went instead: `Cache-Control: no-store`, the page's cookies then the answer's, no body. Islands left to the
browser (`Mariner-Island-Errors`) are one warning. A Blazor page with `[StreamRendering]` is held whole and rendered
too. Until the answer's first byte, within the timeout, any failure (no URL, the network, the timeout, a status other
than `200`, an answer that is not a page) sends the page as it was, every `<mariner-island ssr ` made
`<mariner-island `, so those islands mount in the browser, and logs one warning (`ILogger<MarinerPages>`). After it the
answer is the page, not bounded by the timeout: one that breaks off leaves it cut short, logs one warning and aborts the
response (`HttpContext.Abort()`). With Mariner in front (`sail serve --proxy`: the request's `Mariner-Proxy` header, or
`MARINER_PROXY`) it calls nothing and adds `Mariner-Base` when one is configured, and `Mariner-Island-Redirects: 1` with
`MARINER_ISLAND_REDIRECTS`.

`MarinerPages.WriteAsync(…)` does the same to a stream of your own, `MarinerPages.RenderAsync(…)` gives the page's
bytes (the answer read whole, never a failure), and `PageClient.PipeAsync(…)` makes the call alone. The first two have
no status to give: with `MARINER_ISLAND_REDIRECTS` too they give the page.

### The JSON form

The pipe is the default. With `MARINER_PAGE_FORM=json` (`options.Form = MarinerOptions.FormJson`) the middleware,
`WriteAsync` and `RenderAsync` post the page in the endpoint's JSON form instead (`Content-Type: application/json`:
`html`, `request` with the URL and the forwarded headers, the page's `headers`, `base`;
[docs/api/server/endpoints.md](../../docs/api/server/endpoints.md#the-page-endpoint)) and send the answer's `html` once complete, with its
`Content-Length`, its `cache-control`, its `vary` names, its `cookies`, and one warning for the `islands` with an
`error`; the same fallback when the call fails, the timeout the deadline for the whole call. It fits an app that wants
each island's result as data (`PageClient.PostAsync(payload)` gives a `PageAnswer`: `Islands` with their `error` and
`cached`, `Rendered`), or one whose calls pass an intermediary (a WAF, a proxy) that refuses HTML request bodies. The
pipe costs less and streams. The JSON form is buffered only: with a streamed `MARINER_STREAM` one warning at start-up
(`Mariner: the JSON form is buffered only; MARINER_STREAM=in-order is ignored`), and the page is buffered. Another
value of `MARINER_PAGE_FORM` is the pipe, with one warning.

## Configuration

| Configuration (environment)    | `MarinerOptions`  | Default                                                                      |
| ------------------------------ | ----------------- | ---------------------------------------------------------------------------- |
| `MARINER_RENDER_URL`           | `Url`             | none: nothing rendered, the islands mount in the browser                     |
| `MARINER_RENDER_SOCKET`        | `Socket`          | none: TCP to the URL's host and port                                         |
| `MARINER_RENDER_SOCKET_BUFFER` | `SocketBuffer`    | `128k`: each socket connection's buffers raised to it; `off`: the OS's       |
| `MARINER_RENDER_SECRET`        | `Secret`          | none (`Authorization: Bearer …` when set)                                    |
| `MARINER_RENDER_TIMEOUT`       | `Timeout`         | `1.5` seconds, until the answer's first byte (the JSON form: the whole call) |
| `MARINER_BASE`                 | `Base`            | none: the page base of the apps' routes                                      |
| `MARINER_STREAM`               | `Stream`          | buffered; `in-order` or `any-order` (`true`): streamed                       |
| `MARINER_PAGE_FORM`            | `Form`            | `pipe`; `json`: the JSON form, buffered only                                 |
| `MARINER_PROXY`                | `Proxy`           | `false`: Mariner in front for every request                                  |
| `MARINER_ISLAND_REDIRECTS`     | `IslandRedirects` | `false`: an island's redirect left to its app in the browser                 |
|                                | `ForwardHeaders`  | `cookie`, `mariner-release`, `accept-language`, `user-agent`                 |
|                                | `ForwardCookies`  | null: every cookie of the `Cookie` header                                    |

`AddMariner(options => …)` sets them in code, after the configuration. `MARINER_RENDER_URL` is the render endpoint
(`http://localhost:3000/mariner/_mariner/render`); the page endpoint is its sibling, `…/_mariner/page`.

`MARINER_RENDER_SOCKET` is a Unix domain socket file Mariner listens on (`sail serve --render --socket <path>`: Mariner
and the app on one host, or in one Kubernetes pod with the socket in a shared `emptyDir`). Every call, in both forms
and every stream mode, connects there instead of to the URL's host and port, which still make the `Host` header
(`MARINER_RENDER_URL=http://localhost/mariner/_mariner/render`). The socket's calls keep their own connections,
apart from TCP's, and never go through a proxy (`HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`, `HttpClient.DefaultProxy`).
The socket carries plain HTTP: an `https` URL is called as `http` over it. A socket that is missing or refuses is a
failed call like any other (the page as it was, its islands mounting in the browser, one warning naming the socket).

`MARINER_RENDER_SOCKET_BUFFER` (`SocketBuffer`): each new socket connection raises its receive and send buffers
(`SO_RCVBUF`, `SO_SNDBUF`) to this size before it connects, where the OS gives less: macOS gives a Unix socket 8 KiB
buffers (TCP 128 KiB), so a large page would cross it in many small reads. A larger buffer is left alone (Linux's
defaults, about 208 KiB, are never lowered). Default `128k`; a size in bytes or with `k` or `m` (`kb`, `kib`, `mb`,
`mib`; binary, 1024 at least); `off` or `0` (`none`, `false`, `no`) the OS's buffers. Another value: one warning, then
the default. A buffer the OS refuses to raise leaves the connection as it is (one warning per process). Kept
connections keep their buffers; TCP calls are not touched.

## Tests

```bash
dotnet test
```

The unit tests run against `integrations/fixtures/page-endpoint.mjs` (Node), the JSON form's beside the pipe's, and a
second one on a Unix domain socket in the temp dir for the socket's tests (they read the client's own socket buffers
back). The integration test runs against a real endpoint when `MARINER_RENDER_URL` is set (the pipe in each mode and
the JSON form; `MARINER_TEST_APP`, default `tides`; over `MARINER_RENDER_SOCKET` when it is set, as with
`sail serve --render --socket`).
