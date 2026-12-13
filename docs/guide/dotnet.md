# ASP.NET Core

The `Mariner.AspNetCore` package puts the apps you built with Mariner on the pages of your ASP.NET Core app, with their HTML already in the page. It works with Razor views and pages, Blazor's static server rendering, and minimal APIs.

A Tag Helper or a Blazor component writes a tag where an app goes. A middleware sends each finished page to a Mariner server, which fills in the tags.

<Diagram label="Your view writes the tags with the mariner-island Tag Helper. The middleware holds the finished page and sends it to a Mariner server, which renders the apps and sends the page back with their HTML in it.">
  <Flow>
    <Box title="Your view" note="a Tag Helper writes the tag" />
    <Arrow label="the page" />
    <Box title="The middleware" note="holds the page" />
    <Arrow both label="apps’ HTML" />
    <Box kind="mariner" title="A Mariner server" note="renders the apps" />
  </Flow>
</Diagram>

The middleware, before whatever makes your pages:

```csharp
// Program.cs
builder.Services.AddRazorPages();
builder.Services.AddMariner();

var app = builder.Build();
app.UseMariner();
app.MapRazorPages();
app.Run();
```

The tag, in a view (with `@addTagHelper *, Mariner.AspNetCore` in `_ViewImports.cshtml`):

```cshtml
<head>
  <script type="module" src="https://cdn.example.com/cdn/mariner-island.js"></script>
</head>
<body>
  <mariner-island name="catalog" props="new { category }"><p>Loading…</p></mariner-island>
</body>
```

And where Mariner is, in the environment (or `appsettings.json`):

```bash
MARINER_RENDER_URL=https://mariner.internal/cdn/_mariner/render
MARINER_RENDER_SECRET=…
```

This page has what is particular to ASP.NET Core. [From Your Backend](./backends) explains how it works, what each setting does, and what happens when something fails.

::: warning Experimental
The .NET package is part of [server rendering](./server-rendering), which is experimental: its API and what it puts in a page may change in a minor release. It is tested with .NET 10 (ASP.NET Core 10, Razor Pages, Blazor).
:::

## What You Need

- .NET 10.
- Apps built for the server, a Mariner server and the island runtime ([What You Need](./backends#what-you-need)).

## Install

The package lives in the Mariner repository, in `integrations/dotnet/`, and is not on NuGet yet. Until it is, reference the project from a checkout:

```xml
<ItemGroup>
  <ProjectReference Include="../mariner/integrations/dotnet/src/Mariner.AspNetCore/Mariner.AspNetCore.csproj" />
</ItemGroup>
```

## Razor Views and Pages

Add the Tag Helpers in `_ViewImports.cshtml`:

```cshtml
@addTagHelper *, Mariner.AspNetCore
```

Then write the tag where an app goes:

```cshtml
<mariner-island name="cart" props="Model.Cart" id="cart" loading="visible" class="wide">
  <p>Loading your cart…</p>
</mariner-island>
```

- **`props`** takes a C# value, not text: `props="Model.Cart"`, `props="new { id = 42 }"`. It must be a JSON object.
- **The content** is the fallback. It shows until the app has its HTML, and again if it fails.
- **`id`, `loading`** and the others are the [island's attributes](./islands#all-attributes). Any other attribute goes on the tag as Razor writes it.
- **`ssr="false"`** leaves an app to the browser: `<mariner-island name="reviews" ssr="false"></mariner-island>`.

`<mariner-cargo>` gives an app [its data](./backends#giving-an-app-its-data) for this page view:

```cshtml
<mariner-cargo app="cart" data="Model.CartCargo" nonce="@nonce" />
```

## Blazor

Blazor's [static server rendering](https://learn.microsoft.com/en-us/aspnet/core/blazor/components/render-modes) makes the whole page on the server, so the middleware renders its islands like any other page's. Add the namespace in `_Imports.razor`:

```razor
@using Mariner.AspNetCore.Components
```

Then use the two components:

```razor
<MarinerCargo App="cart" Data="cartCargo" />

<MarinerIsland Name="cart" Props="cart" Id="cart">
  <p>Loading your cart…</p>
</MarinerIsland>
```

`MarinerIsland` takes `Name`, `Props`, `Id`, `Src`, `Loading`, `Timeout`, `Ssr` and any other attribute. Its child content is the fallback.

- **The app keeps running from page to page.** When the next page has the same island, Blazor's enhanced navigation keeps it, with its state, and new `Props` reach the app as an update. Give two islands of one app different `Id`s when they are different islands.
- **In an interactive component** (Server, WebAssembly, Auto) the app starts in the browser, without server rendering.
- **Leave `[StreamRendering]` off** on pages whose apps matter more than an early first byte.

[Blazor in Detail](#blazor-in-detail) has the reasons, and how links work.

## The Middleware

`UseMariner()` goes after the exception handler and compression, and before whatever makes pages:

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

It renders [the pages your app sends whole](./backends#which-pages-are-rendered). These go out as the app writes them:

- a file: static files, `Results.File`, or any response with `Accept-Ranges`
- a response that turns off buffering to stream (`DisableBuffering()`), such as server-sent events. Blazor's `[StreamRendering]` is the exception ([Blazor in Detail](#blazor-in-detail))
- a page past 8 MiB, the most Mariner takes

When the app throws, what it had written is dropped, so the exception handler can answer. When the visitor leaves, the call to Mariner ends (`HttpContext.RequestAborted`).

## In Development

```jsonc
// appsettings.Development.json
{
  "MARINER_RENDER_URL": "http://localhost:3000/cdn/_mariner/render",
  "MARINER_RENDER_TIMEOUT": "6",
}
```

Your pages then render the apps from their source. The timeout is longer because `sail dev` takes up to 5 seconds, an app's first render the longest. In the layout, load `sail dev`'s scripts while you develop ([why](./backends#while-you-develop)):

```cshtml
<environment include="Development">
  <script src="http://localhost:3000/cdn/importmap.js"></script>
  <script type="module" src="http://localhost:3000/cdn/mariner-island.js"></script>
</environment>
<environment exclude="Development">
  <script type="module" src="https://cdn.example.com/cdn/mariner-island.js"></script>
</environment>
```

## Configuration

`AddMariner()` reads the configuration's keys with the environment's names, so environment variables and `appsettings.json` both work. `AddMariner(options => …)` sets them in code and wins over both:

```csharp
builder.Services.AddMariner(options =>
{
    options.Base = "/shop";
    options.ForwardCookies = ["mariner_seed", "mariner_release"];
});
```

What each setting does, and its default, is on [From Your Backend](./backends#settings).

| Environment                    | `MarinerOptions`                                                         |
| ------------------------------ | ------------------------------------------------------------------------ |
| `MARINER_RENDER_URL`           | `Url`                                                                    |
| `MARINER_RENDER_SECRET`        | `Secret`                                                                 |
| `MARINER_RENDER_TIMEOUT`       | `Timeout`                                                                |
| `MARINER_STREAM`               | `Stream`: `MarinerOptions.StreamInOrder` and the others                  |
| `MARINER_BASE`                 | `Base`                                                                   |
| `MARINER_ISLAND_REDIRECTS`     | `IslandRedirects`                                                        |
| `MARINER_PROXY`                | `Proxy`                                                                  |
| `MARINER_PAGE_FORM`            | `Form`: `MarinerOptions.FormJson` for the JSON form                      |
| `MARINER_RENDER_SOCKET`        | `Socket`                                                                 |
| `MARINER_RENDER_SOCKET_BUFFER` | `SocketBuffer`                                                           |
| none                           | `ForwardHeaders`: the headers to [forward](./backends#what-is-forwarded) |
| none                           | `ForwardCookies`: the cookies to forward, all of them when null          |

The whole `Cookie` header is forwarded, the app's authentication and antiforgery cookies included, unless you set `ForwardCookies`.

### Behind a Load Balancer

The apps get the page's URL from `Request.GetEncodedUrl()`. Use the forwarded headers middleware, so it has the visitor's scheme and host.

## Limits

- An island inside an interactive Blazor component is client-only, and a Blazor app is the page here, not one of the apps on it ([Blazor in Detail](#blazor-in-detail)).
- The package is not on NuGet yet ([Install](#install)).
- What every backend shares: [Limits](./backends#limits).

## Advanced

### The Helpers in Detail

- `props` is written by System.Text.Json with the web defaults: camelCase property names, dictionary keys as they are.
- An island written by hand in a view with the Tag Helpers on is theirs too. `<!mariner-island>…</!mariner-island>` opts one out.
- `@Html.MarinerIsland("cart", Model.Cart, "<p>Loading…</p>", id: "cart")` and `@Html.MarinerCargo("cart", data, nonce)` write the same from a view.
- `MarinerHtml.Island(…)` and `MarinerHtml.Cargo(…)` return the strings for your own code.

[What the Helpers Write](./backends#what-the-helpers-write) has the rest.

### Blazor in Detail

**Enhanced navigation.** Blazor's script fetches the next page and patches the DOM in place of a page load. In static rendering the island is written with `data-permanent` (its `Id`, else its `Name`):

- When the next page has an island with the same value, Blazor keeps the one running, the app and its state, and updates its attributes. So new `Props` reach the app as an update.
- An island the next page does not have is removed, and its app unmounts.
- An island the page did not have is added, and the island runtime starts it.

**Links and Helm.** The island is written with `data-enhance-nav="false"`, so Blazor leaves the links inside it to the browser. An app's router (or a `HelmLink`) handles its own links. A plain link to one of the apps' routes goes to [Helm](./helm), Mariner's page router: it navigates in the page when that app is on it, else the browser loads the page.

For a link of your Blazor page to an app's route, add `data-enhance-nav="false"` to the link (or a container) for the same. Without it, Blazor fetches the page from the server, which renders the route's islands, and patches it in.

**`[StreamRendering]`.** A page with streaming rendering sends its first HTML early and its updates later in the same response. The middleware holds such a page whole and renders it once, the updates included. (An island in an update, inside Blazor's `<blazor-ssr>` template, is rendered too.) The page goes to Mariner when it is finished, as if it did not stream. What can stream is Mariner's answer ([Streamed Pages](#streamed-pages)). Leave streaming rendering off on pages whose islands matter more than an early first byte, or render the slow part on the client.

**Interactive components.** In a component with an interactive render mode (Server, WebAssembly, Auto, prerendered or not), `MarinerIsland` writes no `ssr`, `data-permanent` or `data-enhance-nav`. Blazor renders that part again in the browser and would replace the server's HTML, so the island is client-only and its app mounts in the browser. Keep its fallback the same between renders: once the app runs, the island's children are the app's, not Blazor's.

**Not a microfrontend.** A Blazor app is the host page here. A Blazor app as one of Mariner's microfrontends (an island) is not planned: each would bring its own .NET runtime to the page.

### Streamed Pages

Set `MARINER_STREAM`, or `options.Stream = MarinerOptions.StreamInOrder` ([the two orders](./backends#streamed-pages)). The middleware flushes each part to the browser as it comes.

### Over a Unix Socket

Set `MARINER_RENDER_SOCKET` ([what it does](./backends#over-a-unix-socket)). The calls then connect to the file with `SocketsHttpHandler`, with the same handler settings as over TCP.

### Good to Know

- **Output caching** goes after `UseMariner()`. It then keeps the page as the view made it, and the middleware renders that copy on each request. Before it, output caching would give one visitor's rendered page to the next.
- **Warnings** go to `ILogger<MarinerPages>`.
- **When Mariner stops halfway**, the response is aborted (`HttpContext.Abort()`). What the server had not yet sent is dropped.
- **Character sets:** US-ASCII, Latin-1 and the Unicode ones, and the others once the app registers `CodePagesEncodingProvider`.
- **CSP:** give `<mariner-cargo>` your page's nonce.

### Calling Mariner Yourself

For an app that sends its pages another way, without the middleware:

| Call                                                                          | What you get                                                                                                                           |
| ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `MarinerPages.WriteAsync(body, responseHeaders, url, requestHeaders, output)` | The page written to a stream of yours, with everything the middleware does but [an island's redirect](./backends#an-island-s-redirect) |
| `MarinerPages.RenderAsync(…)`                                                 | The page's bytes, read whole                                                                                                           |
| `PageClient.PipeAsync(PageCall)`                                              | Mariner's answer alone (`HttpResponseMessage`), its body unread                                                                        |
| `PageClient.PostAsync(payload)`                                               | The [JSON form](./backends#the-json-form)'s answer, as a `PageAnswer`                                                                  |
