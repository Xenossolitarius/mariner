# Mariner.AspNetCore

Mariner islands in ASP.NET Core pages: a Tag Helper for Razor views and pages, a `<MarinerIsland>` component for
Blazor's static server rendering, both writing the island tag and an app's cargo script, and a middleware that sends
each page holding islands to Mariner's page endpoint (`POST /{rootBase}/_mariner/page`), which renders its `ssr`
islands on the server.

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
`Accept-Ranges`) and holds `<mariner-island`, it posts the page (with the request's URL and forwarded headers, the
page's `Cache-Control`, `Content-Security-Policy` and `Vary`, the page base) to the page endpoint within the timeout,
and sends the answer: its HTML (`Content-Length` set), its `Cache-Control`, its `Vary` names added to the page's, its
cookies after the page's own. A Blazor page with `[StreamRendering]` is held whole and rendered too. Any failure (no
URL, the network, the timeout, a status other than `200`, an answer that is not one) sends the page as it was, every
`<mariner-island ssr ` made `<mariner-island `, so those islands mount in the browser, and logs one warning
(`ILogger<MarinerPages>`). With Mariner in front (`sail serve --proxy`: the request's `Mariner-Proxy` header, or
`MARINER_PROXY`) it calls nothing and adds `Mariner-Base` when one is configured.

## Configuration

| Configuration (environment) | `MarinerOptions` | Default                                                      |
| --------------------------- | ---------------- | ------------------------------------------------------------ |
| `MARINER_RENDER_URL`        | `Url`            | none: nothing rendered, the islands mount in the browser     |
| `MARINER_RENDER_SECRET`     | `Secret`         | none (`Authorization: Bearer …` when set)                    |
| `MARINER_RENDER_TIMEOUT`    | `Timeout`        | `1.5` seconds                                                |
| `MARINER_BASE`              | `Base`           | none: the page base of the apps' routes                      |
| `MARINER_PROXY`             | `Proxy`          | `false`: Mariner in front for every request                  |
|                             | `ForwardHeaders` | `cookie`, `mariner-release`, `accept-language`, `user-agent` |
|                             | `ForwardCookies` | null: every cookie of the `Cookie` header                    |

`AddMariner(options => …)` sets them in code, after the configuration. `MARINER_RENDER_URL` is the render endpoint
(`http://localhost:3000/mariner/_mariner/render`); the page endpoint is its sibling, `…/_mariner/page`.

## Tests

```bash
dotnet test
```

The unit tests run against `integrations/fixtures/page-endpoint.mjs` (Node). The integration test runs against a real
endpoint when `MARINER_RENDER_URL` is set (`MARINER_TEST_APP`, default `tides`).
