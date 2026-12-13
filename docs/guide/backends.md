# From Your Backend

Your backend keeps making its pages as it does today, in Laravel, Rails, Django or anything else. You write a tag where an app goes. Before the page goes out, a package for your language sends it to a Mariner server, which puts the apps' HTML into it.

<Diagram label="The build gives you the apps’ files. On your servers, your backend asks a Mariner server to render the apps. The visitor’s browser gets the page with their HTML in it, and the apps take over.">
  <WayStrip :way="5" />
</Diagram>

Each package has a helper that writes the tag:

::: code-group

```blade [Laravel]
@mariner('catalog', ['category' => $category])
```

```erb [Rails]
<%= mariner_island "catalog", { category: @category } do %>
  <p>Loading…</p>
<% end %>
```

```jinja [Python]
{{ mariner_island('catalog', {'category': category}, fallback='<p>Loading…</p>') }}
```

```html [Spring Boot]
<th:block th:utext="${#mariner.island('catalog', props, {fallback: '<p>Loading…</p>'})}"></th:block>
```

```cshtml [ASP.NET Core]
<mariner-island name="catalog" props="new { category }">
  <p>Loading…</p>
</mariner-island>
```

```html [Go]
{{ marinerIsland "catalog" .Catalog "fallback" "Loading…" }}
```

```heex [Phoenix]
<.mariner_island name="catalog" props={%{category: @category}}>
  <p>Loading…</p>
</.mariner_island>
```

```jinja [Axum]
{{ mariner_island("catalog", {"category": category}, fallback="Loading…") }}
```

:::

When Mariner is slow or down, the page goes out anyway, and the apps start in the browser.

::: warning Experimental
Server rendering is experimental: what is here may change in a minor release.
:::

## Find Your Language

Your language's guide shows how to install the package, write the tag and add the middleware. This page has what they all share.

| Backend                                         | Templates                                      |
| ----------------------------------------------- | ---------------------------------------------- |
| [Laravel](./laravel)                            | Blade                                          |
| [Python](./python) (FastAPI, Flask, Django)     | Jinja2                                         |
| [Rails](./ruby) (and any Rack app)              | ERB, or any engine with Rails' view helpers    |
| [Spring Boot](./java)                           | Thymeleaf                                      |
| [ASP.NET Core](./dotnet)                        | Razor, Blazor                                  |
| [Go](./go) (`net/http` and routers built on it) | `html/template`                                |
| [Phoenix](./elixir) (and any Plug app)          | HEEx                                           |
| [Axum](./rust) (and any tower service)          | minijinja, askama                              |
| [Any other language](./render-service)          | write the tag yourself, and make one HTTP call |

::: tip Laravel does some of this in its own way
By default its package asks Mariner for each app's HTML and places it in the page itself. The rest of this page is true of it too, unless its [guide](./laravel) says otherwise.
:::

## How It Works

1. Your template writes an **island**, the tag that says which app goes there. The package's helper gives it the app's name, its props, and a fallback.
2. Your app finishes the page. The package's middleware holds it and looks for islands in it.
3. The middleware sends the page to Mariner in one HTTP call, with the visitor's URL and a few of their headers.
4. Mariner renders each app, puts the HTML into its island and the apps' CSS and data into the `<head>`, and answers with the page.
5. The middleware passes the answer on to the browser as it arrives. The browser runs each app on the HTML it finds ([hydration](./islands#server-rendered-html-ssr)).

What your template writes:

```html
<head>
  <script type="module" src="https://cdn.example.com/cdn/mariner-island.js"></script>
</head>
<body>
  <mariner-island ssr name="catalog" props='{"category":"boots"}'>
    <p>Loading…</p>
  </mariner-island>
</body>
```

What the browser gets:

```html
<head>
  <script type="module" src="https://cdn.example.com/cdn/mariner-island.js"></script>
  <link rel="stylesheet" href="…/catalog/style-Vb2k.css" data-mariner-css="catalog" />
</head>
<body>
  <mariner-island ssr name="catalog" props='{"category":"boots"}' src="…/catalog/navigator-Hk3x.js">
    <ul class="products">
      …
    </ul>
  </mariner-island>
</body>
```

The `src` names the [release](./releases) that rendered the HTML, so the browser always loads the code that matches it.

## What You Need

1. **Apps built for the server:** `ssr: true` in their config, then `sail build` ([Preparing an App](./ssr-apps)).
2. **A Mariner server your backend can reach.** An internal address is fine, since only your backend calls it:

   ```bash
   export SAIL_RENDER_SECRET=…
   sail serve --render --rootBase cdn --render-origin https://cdn.example.com
   ```

   `--render-origin` is the address browsers load the apps from. The secret keeps others from calling it.

3. **The island runtime on your page:** `mariner-island.js` from the build, the script that starts the apps ([Islands](./islands)).
4. **The package for your language.**

[Running a Render Server](./ssr-production) covers workers, health checks and more. A server of your own with `createMarinerHandler({ render })`, or the [Nitro module](./nitro) with `render`, works too.

## Settings

Two settings are enough to start: where the Mariner server is, and the secret you gave it.

```bash
MARINER_RENDER_URL=https://mariner.internal/cdn/_mariner/render
MARINER_RENDER_SECRET=…   # the server's SAIL_RENDER_SECRET
```

The address is your Mariner server, its root base (`cdn` here), then `/_mariner/render`.

Every package reads the same environment variables. Your language's guide has their names in code.

| Variable                       | Default | What it does                                                                                                             |
| ------------------------------ | ------- | ------------------------------------------------------------------------------------------------------------------------ |
| `MARINER_RENDER_URL`           | none    | Mariner's address. Without it the apps start in the browser                                                              |
| `MARINER_RENDER_SECRET`        | none    | The Mariner server's `SAIL_RENDER_SECRET`                                                                                |
| `MARINER_RENDER_TIMEOUT`       | `1.5`   | Seconds to wait for the answer's first byte ([When Something Fails](#when-something-fails))                              |
| `MARINER_STREAM`               | off     | `in-order` or `any-order`: send the page in parts ([Streamed Pages](#streamed-pages))                                    |
| `MARINER_BASE`                 | none    | The path your apps' routes start from ([Apps With Routes](#apps-with-routes))                                            |
| `MARINER_ISLAND_REDIRECTS`     | off     | `true`: an app's redirect becomes the page's ([An Island's Redirect](#an-island-s-redirect))                             |
| `MARINER_PROXY`                | off     | `true`: Mariner stands in front of every request ([Behind Mariner's Proxy](#behind-mariner-s-proxy))                     |
| `MARINER_PAGE_FORM`            | `pipe`  | `json`: send the page as JSON ([The JSON Form](#the-json-form)). Laravel's values are [its own](./laravel#the-pipe-form) |
| `MARINER_RENDER_SOCKET`        | none    | Call Mariner over a Unix socket ([Over a Unix Socket](#over-a-unix-socket))                                              |
| `MARINER_RENDER_SOCKET_BUFFER` | `128k`  | That socket's buffer size; `off` leaves the system's. Not in Laravel                                                     |

## Giving an App Its Data

Your backend often has an app's data already: the signed-in visitor, their cart. Write it into the page with the package's second helper, and the app reads it as its [cargo](./cargo) (the data `useCargo()` gives it), on the server and in the browser:

::: code-group

```php [Laravel]
// in the controller
Mariner::cargo('cart', $cart);
```

```erb [Rails]
<%= mariner_cargo "cart", @cart_cargo, nonce: true %>
```

```jinja [Python]
{{ mariner_cargo('cart', cart_cargo, nonce=csp_nonce) }}
```

```html [Spring Boot]
<th:block th:utext="${#mariner.cargo('cart', cartCargo, cspNonce)}"></th:block>
```

```cshtml [ASP.NET Core]
<mariner-cargo app="cart" data="Model.CartCargo" nonce="@nonce" />
```

```html [Go]
{{ marinerCargo "cart" .CartCargo .Nonce }}
```

```heex [Phoenix]
<.mariner_cargo app="cart" data={@cart_cargo} nonce={@csp_nonce} />
```

```jinja [Axum]
{{ mariner_cargo("cart", cart_cargo, nonce) }}
```

:::

The nonce is your page's [CSP nonce](#csp-nonce); leave it out when you have none. The data is in the page, where the visitor can read it, so never put a secret in it. [Cargo From the Backend](./ssr-cargo) says which apps can take it.

## While You Develop

Point the package at `sail dev`, and your pages render the apps from their source. An edit shows on the next page load.

```bash
MARINER_RENDER_URL=http://localhost:3000/cdn/_mariner/render
MARINER_RENDER_TIMEOUT=6   # an app's first render can take a few seconds
```

In your layout, load `sail dev`'s `importmap.js` before the island runtime ([the dev import map](./dev-server#the-dev-import-map)):

```html
<script src="http://localhost:3000/cdn/importmap.js"></script>
<script type="module" src="http://localhost:3000/cdn/mariner-island.js"></script>
```

`sail dev` takes up to 5 seconds for a render, so the timeout is longer than in production. It checks no secret, has no releases, and answers everything as `no-store`.

## When Something Fails

The page still goes out. (The one exception is an answer that [stops halfway](#when-mariner-stops-halfway).)

**The whole call fails:** no URL is set, Mariner does not answer in time, it answers with an error, or its answer is not a page. The page goes out as your app made it, and one warning is logged. The only change is that its islands lose `ssr`, so each app starts in the browser over its fallback.

**One app fails:** it throws, it takes longer than Mariner's `--render-timeout`, or it was built without `ssr`. That island keeps its fallback and starts in the browser, and the others are rendered. One warning names it. On a streamed page the warning is in Mariner's log.

**The timeout** (`MARINER_RENDER_TIMEOUT`) is the time until the answer's first byte. That covers the render for a page sent whole, and only the first part for a streamed one. Keep Mariner's own `--render-timeout` (3000 ms by default) below it, for example `--render-timeout 1000`: then one slow app costs you one island, not the page.

::: tip Writing the tag by hand
Keep `ssr` as its first attribute, as the helpers do. When a call fails, the middleware looks for exactly `<mariner-island ssr `.
:::

## Streamed Pages

By default the page goes out whole, once its slowest app has rendered. With `MARINER_STREAM` it goes out in parts:

- **`in-order`**: the page comes top to bottom, each app in its place once it has rendered. What follows a slow app waits for it. The HTML is all there without JavaScript.
- **`any-order`** (or `true`): the whole page comes at once with every island's fallback, and each app's HTML follows as it finishes. The island runtime puts it in place.

Both send each app's CSS and code early. [Streamed Pages](./ssr-streaming) compares the two orders.

A streamed page:

- is sent as `no-store, private`, so no cache in between keeps it
- sets the cookie of a [canary](./releases) for every visitor who has none
- needs nothing between your app and the browser that collects the response first. nginx passes it on because of the `X-Accel-Buffering: no` header

Your app's page is still made whole before the call. What streams is Mariner's answer. [What it costs](#what-streaming-costs) is in Advanced.

## Apps With Routes

An app with routes renders the route that matches the page's URL ([Helm on the server](./ssr-state-and-routes#helm-on-the-server)). When your apps' routes start below a path, such as `/shop`, set that path:

```bash
MARINER_BASE=/shop
```

It is the same base the page gives the browser in `window.__MARINER__.helm.base`. A base that does not start with `/` fails the call, and the apps start in the browser.

An app may also redirect while it renders: [An Island's Redirect](#an-island-s-redirect).

## Testing Your App

Leave `MARINER_RENDER_URL` unset in your tests. The middleware then calls nothing and only takes `ssr` off the islands (with a warning), so the pages look as they would with Mariner down. To test against real apps, run `sail dev` and set the URL.

## Limits

- A response your app streams itself is not rendered. [Mariner in front of your site](./proxy) can do that: it streams the page as it comes.
- Islands do not nest: what is inside one is its fallback or its HTML.
- The packages are not in their registries yet. Each guide shows how to install from the repository.

## Advanced

### What the Helpers Write

**The island helper** writes `<mariner-island …>` with `ssr` first, then `name`, `props`, `id`, `src`, `loading`, `timeout`, and any other attribute you give it. (Laravel's writes `name` before `ssr`.)

- **The props** are written as a JSON object, HTML-escaped in the attribute, with U+2028 and U+2029 as JSON escapes ([From a Server Template](./islands#from-a-server-template)).
- **An extra attribute** whose value is true is written as its name alone, and one whose value is false or null is left out.

**The cargo helper** writes the app's data for this page view as a script that only holds JSON:

```html
<script type="application/json" data-mariner="cargo" data-app="cart">
  {…}
</script>
```

Its JSON is not HTML-escaped, and `<` is written as a JSON escape, so the text cannot end the script. Mariner sends the data to the app's render, and the app's browser code reads the same script.

### Which Pages Are Rendered

The middleware holds a `200` HTML response to a request that is not `HEAD`, when it is not compressed, not a file and not an attachment. Without `<mariner-island` in it, nothing is called.

Everything else goes out as your app wrote it, and so does a response your app streams itself. The middleware must see the page uncompressed, so put compression outside it.

### What Changes on the Response

- the page itself, with its `Content-Length` when Mariner sends the page whole
- `Cache-Control`: the stricter of your page's and Mariner's ([Caching](#caching))
- `Vary`: Mariner's names added to yours
- `Set-Cookie`: Mariner's cookies after yours (a visitor's side of a [canary](./releases))
- `X-Accel-Buffering: no` on a [streamed page](#streamed-pages)

### What Is Forwarded

Each call sends the page's full URL and these headers of the visitor's request:

| Header            | Why                                                                                                            |
| ----------------- | -------------------------------------------------------------------------------------------------------------- |
| `cookie`          | Mariner's two cookies choose each app's release: `mariner_seed` (a canary) and `mariner_release` (an override) |
| `mariner-release` | An [override](./releases) by header                                                                            |
| `accept-language` | An app may render by it                                                                                        |
| `user-agent`      | The same                                                                                                       |

Both lists can be changed in your language's settings: which headers go, and which cookies. The whole `Cookie` header goes by default, your session cookie included. To send only Mariner's, list `mariner_seed` and `mariner_release`. Never add `authorization`.

Behind a load balancer, make sure the URL is the one the visitor asked for, with `https`. Your language's guide says how.

### An Island's Redirect

An app may go elsewhere while it renders, for example when a guard sends a visitor without a session to `/login`. By default the page goes out as it is with that island left to the browser, where the app goes there itself.

With `MARINER_ISLAND_REDIRECTS=true` the page itself becomes the redirect: a `302` to where the app went, with `Cache-Control: no-store`, the cookies of both, and no body.

- The first island on the page that redirected decides. A redirect to the page's own URL counts as none.
- A streamed page has already sent its status, so there the island is always left to the browser.
- For one page only, set the response header `Mariner-Island-Redirects` to `1` or `0` when [Mariner is in front](#behind-mariner-s-proxy).

### CSP Nonce

When your page has a `Content-Security-Policy` header with a nonce, everything Mariner adds to the page carries that nonce. Give the [cargo helper](#giving-an-app-its-data) the same one. [Content Security Policy](./csp) has the rest.

### Caching

A page never becomes more cacheable than your app made it.

- **The page depends on the visitor** (data loaded per request, [cargo from the backend](./ssr-cargo), a canary, an override): it is sent as `no-store, private`.
- **Otherwise** it is `no-cache`, and keeps its own `private`.

A cached page keeps working after a deploy, because each island names the release that rendered it. Keep releases for as long as cached pages may name them ([Releases](./releases)).

A cache inside your application should keep the page as your template made it, before Mariner renders it. Otherwise it could give one visitor's page to the next.

Mariner can also keep each app's rendered HTML, so it need not render it again: [Caching per Microfrontend](./ssr-caching).

### When Mariner Stops Halfway

What was sent cannot be taken back. The response is cut off and the connection closed, so the browser and any cache see that it is incomplete. One warning is logged.

### Character Sets

A page that is not UTF-8 goes to Mariner as UTF-8 and comes back in its own character set. One the package cannot read counts as a failed call.

### What Streaming Costs

The first byte leaves before any app renders: on our benchmark's heavy page after 0.7–0.9 ms instead of about 30 ms, and on the light page 31–38% sooner. Mariner's CPU and the page's total time stay the same.

Your backend pays for it, since it handles the first part apart from the rest: the Go package used 0.13–0.16 ms more CPU per light page (+40–48%) and 6–7% more on the heavy page. A page sent whole costs your backend least.

### Behind Mariner's Proxy

With [Mariner in front of your site](./proxy) (`sail serve --proxy`), Mariner renders the islands of every page it passes on, so the package must not. It notices by itself: each request Mariner sends carries `Mariner-Proxy: 1`. The middleware then makes no call and leaves the islands as your template wrote them. It only adds the response headers `Mariner-Base` and `Mariner-Island-Redirects` from your settings, unless the page has set them.

Whether such a page is streamed is the proxy's setting, not `MARINER_STREAM`. A page can choose for itself with the response header `Mariner-Stream` (`buffered`, `in-order` or `any-order`). Laravel's middleware sets it from `MARINER_STREAM` and the route.

`MARINER_PROXY=true` does the same for every request. `MARINER_RENDER_URL` may stay set: a request that did not come through Mariner is still rendered the usual way.

### Over a Unix Socket

When Mariner runs on the same machine (or in the same Kubernetes pod), the calls can go over a Unix socket instead of a port:

```bash
sail serve --render --socket /run/mariner/mariner.sock
```

```bash
MARINER_RENDER_URL=http://localhost/cdn/_mariner/render
MARINER_RENDER_SOCKET=/run/mariner/mariner.sock
```

- Every call goes to the socket. The URL still gives the path and the `Host` header.
- The socket carries plain HTTP, also when the URL says `https`. No proxy from the environment applies.
- Your app's user needs write permission on the socket file. It is `660` by default, so run your app in the group of `sail serve`'s user.
- A missing socket is a failed call, as a closed port is.

macOS gives a Unix socket small buffers (8 KiB, against 128 KiB for a port), which makes large pages costly. So the packages raise them to 128 KiB on each new connection. They never lower a larger one, such as Linux's (about 208 KiB). `MARINER_RENDER_SOCKET_BUFFER` takes another size (`256k`, `1m` or bytes, at least 1024), or `off`. Laravel's package has no such setting, because PHP's curl cannot set it. Mariner raises its own end, which is enough there.

[Over a Unix socket](./ssr-production#over-a-unix-socket) has the server's side.

### The JSON Form

The packages call the [page endpoint](/api/server/endpoints#the-page-endpoint), `…/_mariner/page`, next to the render endpoint your URL names. The same server answers both.

By default a package sends the page as it is and gets the page back ([the pipe](/api/server/endpoints#the-pipe)). With `MARINER_PAGE_FORM=json` it sends the page inside a JSON object and gets JSON back ([the form](/api/server/endpoints#the-page-endpoint)). Choose it when:

- you call Mariner from your own code and want each island's result as data, with its `error` and whether it came from the cache
- something between your backend and Mariner refuses HTML in a request's body

It costs your backend more, the timeout covers the whole answer, and it cannot stream: `MARINER_STREAM` is ignored, with one line in the log.

Laravel has the pipe and [its own form](./laravel#choosing-a-form), not this one.
