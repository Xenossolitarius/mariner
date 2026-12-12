# Express

::: warning Experimental
`mariner-fe/express` is part of [server rendering](./server-rendering), which is experimental: its API and what it puts in a page may change in a minor release. It is tested with Express 5.3 and EJS 7, and declares Express 4.21 and 5.
:::

`mariner-fe/express` puts server-rendered Mariner islands in an Express app's pages, in the app's own process: no render service to run beside it and no HTTP call per page. A view writes the islands with `mariner.island(…)`, and a middleware renders every `ssr` island of the page the view made with [`createMarinerRenderer`](../api/server#createmarinerrenderer), as [Mariner in front of the site](./proxy) renders a page: each app's HTML inside its island, the apps' CSS and cargo in `<head>`, each island pinned to the release that rendered it. The browser [hydrates](./islands#server-rendered-html-ssr) what it finds. When a render fails, the page goes out anyway and that island mounts in the browser, as it would without server rendering.

```js
import express from 'express'
import { mariner } from 'mariner-fe/express'

const app = express()
app.set('view engine', 'ejs')
app.use(mariner({ dist: 'dist', rootBase: 'cdn', serve: true }))

app.get('/shop/:category', (req, res) => res.render('shop', { category: req.params.category }))
app.listen(3000)
```

```ejs
<head>
  <%- mariner.runtime() %>
</head>
<body>
  <%- mariner.island('catalog', { category }, { id: 'catalog-1', fallback: '<p>Loading…</p>' }) %>
</body>
```

```html
<head>
  <script type="module" async src="/cdn/mariner-island.js"></script>
  <link rel="stylesheet" href="/cdn/catalog/style-Vb2kq0sT.css" data-mariner-css="catalog" />
  <script type="application/json" data-mariner="cargo" data-app="catalog">
    {…}
  </script>
</head>
<body>
  <mariner-island
    ssr
    name="catalog"
    props='{"category":"boots"}'
    id="catalog-1"
    src="/cdn/catalog/navigator-Hk3xQ9aB.js"
  >
    <ul class="products">
      …
    </ul>
  </mariner-island>
</body>
```

## What you need

- Node 22.19 or later, Express 4.21 or 5. Express is an optional peer of `mariner-fe`: the middleware never imports it.
- Apps built with [`ssr: true`](./server-rendering#ssr-true-and-the-server-build), the build's dist dir where the Express app can read it.
- The build served to the browser: by the same app (`serve: true`), or from elsewhere (`sail serve`, a CDN) with `origin` naming it.

## The middleware

`app.use(mariner(options))`, before your routes. For each request it:

- gives the views `mariner` (`res.locals.mariner`): `island`, `cargo` and `runtime`, below;
- renders the `ssr` islands of the page the app sends with `res.send`, which `res.render` calls: a `200` HTML response (a string, or bytes said to be `text/html` in UTF-8) holding `<mariner-island`, not compressed, to any method but `HEAD`. Anything else goes out as it is: JSON, files (`res.sendFile`), redirects, errors, and pages written with `res.write`/`res.end`.

The page's own headers count: its `Cache-Control` goes out as the strictest of it and the render's (`no-store` when an app's cargo runs per request), its `Content-Security-Policy` nonce goes on everything the render adds, and `Vary` gets `Cookie` when the answer can be stored. The seed cookie of a canary goes after the app's own cookies.

| Option                                                                                                                                                              |                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dist`, `rootBase`, `origin`, `overrides`, `overrideSecret`, `canary`, `releaseTtl`, `timeout`, `cache`, `threads`, `onCargoRun`, `files`, `cargo`, `serverModules` | [`createMarinerRenderer`'s options](../api/server#createmarinerrenderer): the build to render from, the origin the browser loads it from (none: root-relative URLs), the releases, the render timeout (default 3000 ms), the [render cache](./server-rendering#caching-per-microfrontend), render threads |
| `renderer`                                                                                                                                                          | A renderer of your own (`createMarinerRenderer`'s), in place of one made from the options: one for several middlewares                                                                                                                                                                                    |
| `mode`                                                                                                                                                              | `buffered` (default), `in-order` or `any-order`: [below](#streamed-pages)                                                                                                                                                                                                                                 |
| `base`                                                                                                                                                              | The pages' Helm base (`/shop`) for [apps with routes](./server-rendering#helm-on-the-server)                                                                                                                                                                                                              |
| `islandRedirects`                                                                                                                                                   | An island that redirects while it renders makes the page a `302` there ([below](#an-island-s-redirect)). Off by default                                                                                                                                                                                   |
| `islandActions`                                                                                                                                                     | A form an app's React Router rendered, sent before the app runs in the browser, runs its route's action ([below](#forms)). Off by default                                                                                                                                                                 |
| `serve`                                                                                                                                                             | Answer every request under `/{rootBase}/` with the build (navigators, CSS, per-request cargo, the island runtime, releases and canaries: [`createMarinerHandler`](../api/server)), so the islands' URLs are the page's own origin. Needs `rootBase`. Off by default                                       |

The middleware has `renderer` (the one it renders with) and `close()` (forgets what the renderer it made imported and kept).

## The view helpers

Print them unescaped (`<%-` in EJS): they return HTML.

**`mariner.island(name, props, options)`** writes `<mariner-island ssr name="…" props="…">fallback</mariner-island>`: `ssr` first, the props JSON in the attribute, HTML-escaped (U+2028 and U+2029 as JSON's escapes), the fallback as given (HTML your view made: escape any text in it). Options: `fallback`, `id`, `loading` (`eager`, `visible`, `idle`), `timeout`, `src`, `ssr: false` for a client-only island (an app built without `ssr`, or one this page should mount in the browser), and `attributes` (more attributes: `true` writes the name alone, `false` and `null` nothing).

**`mariner.cargo(app, data, { nonce })`** writes the app's [cargo for this page view](./server-rendering#cargo-from-the-backend) as the `data-mariner="cargo"` script: the render takes it in place of a run of the app's `cargo.mjs`, and the browser reads the same script. Put it in `<head>`, before the islands (a streamed page renders an island as it passes it). One per app; the render adds none of its own for that app.

**`mariner.runtime({ nonce })`** writes the island runtime's script, `<script type="module" async src="{origin}/{rootBase}/mariner-island.js">`. `async`, so a streamed page's islands begin as they arrive.

Without `nonce`, `cargo` and `runtime` take the page's: the nonce of the response's `Content-Security-Policy` when it is set before the view renders (helmet sets it in its middleware), else `res.locals.cspNonce` (helmet's recipe for a nonce).

`islandTag(name, props, options)` and `cargoScript(app, data, nonce?)` are the same helpers outside a request, exported from `mariner-fe/express`. They write exactly what the [packages for other backends](./server-rendering#a-whole-page-the-page-endpoint) write.

### In other view engines

Each engine prints the helpers its own way; the middleware renders whatever HTML the view made.

::: v-pre
| Engine                | An island                                                                                                                                |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| EJS                   | `<%- mariner.island('catalog', { category }) %>`                                                                                         |
| Pug                   | `!= mariner.island('catalog', { category })`                                                                                             |
| Nunjucks              | `{{ mariner.island('catalog', { category: category }) \| safe }}`                                                                        |
| Eta                   | `<%~ it.mariner.island('catalog', { category: it.category }) %>`                                                                         |
| Handlebars            | a helper: `hbs.registerHelper('island', (name, props) => new hbs.SafeString(islandTag(name, props)))`, then `{{island "catalog" props}}` |
| JSX, template strings | `islandTag('catalog', { category })`, as raw HTML                                                                                        |
:::

## Streamed pages

`mode: 'in-order'` or `'any-order'` (or a route's own `res.set('Mariner-Stream', 'in-order')`) sends a `GET` page before its islands are rendered, as [Mariner in front](./proxy#pages-streamed-in-order) does: the page goes out as far as the first island at once.

- **In order**: each island is held until its app rendered it, then written in place; what follows it waits.
- **In any order**: every island goes out at once with its fallback, and each app's result goes out before `</body>` as it ends; the browser swaps it in.

A streamed page is `no-store, private`, sends `X-Accel-Buffering: no` and a seed cookie to a new visitor. `true` and `false` are `any-order` and `buffered`, as Laravel's. Other methods than `GET` are buffered. A compression middleware in front holds the parts until it flushes: put streamed routes outside it.

## Apps with routes

`base` (or a route's `Mariner-Base` header, which is never sent on) is the page base the apps' routes match under, as the [proxy's](./proxy). The page's URL is the request's (`req.protocol`, the `Host` header, `req.originalUrl`: set Express's `trust proxy` behind a proxy).

### An island's redirect

An app may redirect while it renders on the server: a loader's `redirect()`, a guard. By default the page goes out with that island left to the browser, where its app navigates. With `islandRedirects: true` the page is a `302` to where the island went ([what it carries](./server-rendering#an-island-s-redirect)), with your response's cookies. A route decides for its own page with `res.set('Mariner-Island-Redirects', '1')` (or `'0'`), which is never sent on. Buffered pages only: a streamed page's status has left by then.

### Forms

With `islandActions: true`, a form an app rendered with React Router's `<Form method="post">` works before the app runs in the browser, and without JavaScript: the route that answers the `POST` with its page has the islands rendered with the action's data, its cookies set after yours, and its `redirect()` answered as a `303` ([Forms and actions](./server-rendering#forms-and-actions)).

```js
app.use(mariner({ dist: './dist', rootBase: 'cdn', islandActions: true }))
// The same page for both: the action runs for a POST, after your own checks
app.all('/contact', csrf, (req, res) => res.render('contact'))
```

A body parser may run first. The middleware takes the form from the request when nothing read it, else from `req.rawBody`, a text or raw `req.body`, or the fields `express.urlencoded()` parsed (strings and lists of them). A multipart form that `multer` read leaves nothing to give the action: the page renders as for a `GET`, with a warning; keep the parser off that route. A route whose form is its own says `res.set('Mariner-Island-Actions', '0')`.

## Mariner in front

Behind [`sail serve --proxy`](./proxy) (a request with `Mariner-Proxy: 1`), the middleware renders nothing: the page goes out with its `ssr` islands, `Mariner-Base` from `base`, `Mariner-Stream` from `mode`, `Mariner-Island-Redirects` from `islandRedirects` and `Mariner-Island-Actions` from `islandActions` (unless the route set them), and Mariner renders it.

## Failures

The page never fails for an island. An island whose app throws, times out or is not built with `ssr` keeps its fallback, loses `ssr` and mounts in the browser; the middleware logs one line per page view naming those islands (`[mariner] express /shop/boots: islands left to the browser: catalog (…)`). When nothing can render (the build cannot be read), every island goes out without `ssr`.

## What is forwarded

The render gets the visitor's request: the URL and every header (in process, nothing leaves it). The release choice reads the cookies (`mariner_seed`, and with `overrides` `mariner_release` and the `Mariner-Release` header).

## In development

The middleware renders the build's server modules. In development, put [`sail dev --proxy`](./proxy#in-development-sail-dev-proxy) in front of the Express app instead: it renders the islands from the apps' sources, with HMR, and the middleware renders nothing behind it (`Mariner-Proxy`).
