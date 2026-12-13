# Express

`mariner-fe/express` puts the apps you built with Mariner on your Express pages, with their HTML already in the page. Your view writes a tag where an app goes. Before the page goes out, a middleware renders the apps inside your own Node process and puts their HTML into it.

<Diagram label="The build gives you the apps’ files. Your Express server renders the page, with Mariner rendering the apps inside it. In the visitor’s browser the apps take over.">
  <WayStrip :way="4" />
</Diagram>

```js
// app.js
import express from 'express'
import { mariner } from 'mariner-fe/express'

const app = express()
app.set('view engine', 'ejs')
app.use(mariner({ dist: 'dist', rootBase: 'cdn', serve: true }))

app.get('/shop/:category', (req, res) => res.render('shop', { category: req.params.category }))
app.listen(3000)
```

```ejs
<%# views/shop.ejs %>
<head>
  <%- mariner.runtime() %>
</head>
<body>
  <%- mariner.island('catalog', { category }, { fallback: '<p>Loading…</p>' }) %>
</body>
```

There is no second server to run and no HTTP call per page. When an app fails to render, the page goes out anyway, and that app starts in the browser.

::: warning Experimental
`mariner-fe/express` is part of [server rendering](./server-rendering), which is experimental: its API and what it puts in a page may change in a minor release. It is tested with Express 5.3 and EJS 7, and declares Express 4.21 and 5.
:::

## What You Need

- Node 22.19 or later, Express 4.21 or 5.
- Apps built with [`ssr: true`](./ssr-apps#ssr-true-and-the-server-build).
- The build's folder where the Express app can read it.
- The build served to the browser: by the same app (`serve: true`), or from elsewhere (`sail serve`, a CDN) with `origin` naming it.

## The Middleware

Add it once, before your routes, and say where the build is:

::: code-group

```js [Express serves the build]
app.use(mariner({ dist: 'dist', rootBase: 'cdn', serve: true }))
```

```js [A CDN serves it]
app.use(mariner({ dist: 'dist', rootBase: 'cdn', origin: 'https://cdn.example.com' }))
```

:::

For each request it does two things:

- It gives your views `mariner`, with the [three helpers](#the-view-helpers) below.
- It renders the apps on the page you send with `res.render` or `res.send`.

Everything else goes out as it is: JSON, files, redirects and errors. [Which Pages Are Rendered](#which-pages-are-rendered) has the exact rule.

With `serve: true` the app answers every request under `/{rootBase}/` with the build, so the apps load from the page's own origin.

## The View Helpers

Print them unescaped (`<%-` in EJS): they return HTML.

**`mariner.runtime()`** writes the script that starts the apps in the browser. Put it in `<head>`, once per page.

**`mariner.island(name, props, options)`** writes the tag of an app:

```ejs
<%- mariner.island('catalog', { category }, { id: 'catalog-1', fallback: '<p>Loading…</p>' }) %>
```

| Option       |                                                                                                                              |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `fallback`   | What the island shows when its render failed, until its app starts. It is HTML your view made: escape any text in it         |
| `id`         | The island's `id`                                                                                                            |
| `loading`    | When the app's code loads: `eager`, `visible`, `idle`                                                                        |
| `timeout`    | Gives up on an app's code that takes longer (ms)                                                                             |
| `src`        | The URL of the app's code, in place of the usual one (a render names its own)                                                |
| `ssr`        | `false`: the app starts in the browser only, for an app built without `ssr` or one this page should not render on the server |
| `attributes` | More attributes: `true` writes the name alone, `false` and `null` nothing                                                    |

**`mariner.cargo(app, data)`** gives an app its data. Your route often has it already, and the app's `useCargo()` then returns it, in the render and in the browser:

```ejs
<head>
  <%- mariner.runtime() %>
  <%- mariner.cargo('account', { name: user.name, plan: user.plan }) %>
</head>
```

The app's own `cargo.ts` then does not run. Write it once per app, in `<head>`, before the islands. The app's [cargo mode](./cargo#cargo-modes) must be `page`, `runtime` or `inline`: an app with its data built in refuses it ([which mode does what](./ssr-cargo)).

### In Other View Engines

Each engine prints the helpers its own way. The middleware renders whatever HTML the view made.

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

`islandTag` is the same helper outside a request, exported from `mariner-fe/express` ([The Helpers in Detail](#the-helpers-in-detail)).

## Streamed Pages

By default the page waits for its slowest app. A streamed page goes out before its apps have rendered, and each app's HTML follows as its render finishes. There are two orders:

<StreamOrders />

Choose for every page, or for one route:

```js
app.use(mariner({ dist: 'dist', rootBase: 'cdn', serve: true, mode: 'any-order' }))

app.get('/guides/:slug', (req, res) => {
  res.set('Mariner-Stream', 'in-order') // 'buffered' for a page rendered whole
  res.render('guide', { slug: req.params.slug })
})
```

Only a `GET` page is streamed. A compression middleware in front holds the parts until it flushes: put streamed routes outside it. [How a Streamed Page Is Sent](#how-a-streamed-page-is-sent) has the rest.

## In Development

The middleware renders the build. While you work on the apps, put [`sail dev --proxy`](./proxy#in-development-sail-dev-proxy) in front of the Express app:

```bash
node app.js                                              # your app, on port 3000
sail dev --proxy http://localhost:3000 --rootBase cdn --port 4000
```

Open `http://localhost:4000`. `sail dev` renders the apps from their sources and updates them as you edit, and the middleware leaves the rendering to it.

In development the page also loads [the dev import map](./dev-server#the-dev-import-map), before the runtime. Leave `origin` out there, so both come from `sail dev`:

```ejs
<% if (process.env.NODE_ENV !== 'production') { %><script src="/cdn/importmap.js"></script><% } %>
<%- mariner.runtime() %>
```

## When Something Fails

The page never fails for an app. An app that throws, takes too long or is not built with `ssr` shows its fallback and starts in the browser. The middleware logs one line per page view naming those islands:

```txt
[mariner] express /shop/boots: islands left to the browser: catalog (…)
```

When nothing can render (the build cannot be read), every app on the page starts in the browser.

## Advanced

### All Options

| Option                                                                                                                                                              |                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `dist`, `rootBase`, `origin`, `overrides`, `overrideSecret`, `canary`, `releaseTtl`, `timeout`, `cache`, `threads`, `onCargoRun`, `files`, `cargo`, `serverModules` | [`createMarinerRenderer`'s options](../api/server/rendering#createmarinerrenderer): the build to render from, the origin the browser loads it from (none: root-relative URLs), the releases, the render timeout (default 3000 ms), the [render cache](./ssr-caching), render threads |
| `renderer`                                                                                                                                                          | A renderer of your own (`createMarinerRenderer`'s), in place of one made from the options: one for several middlewares                                                                                                                                                               |
| `mode`                                                                                                                                                              | `buffered` (default), `in-order` or `any-order` ([Streamed Pages](#streamed-pages))                                                                                                                                                                                                  |
| `base`                                                                                                                                                              | The pages' Helm base (`/shop`) for [apps with routes](#apps-with-routes)                                                                                                                                                                                                             |
| `islandRedirects`                                                                                                                                                   | An island that redirects while it renders makes the page a `302` there ([An Island's Redirect](#an-island-s-redirect)). Off by default                                                                                                                                               |
| `islandActions`                                                                                                                                                     | A form an app's React Router rendered, sent before the app runs in the browser, runs its route's action ([Forms](#forms)). Off by default                                                                                                                                            |
| `serve`                                                                                                                                                             | Answer every request under `/{rootBase}/` with the build (navigators, CSS, per-request cargo, the island runtime, releases and canaries: [`createMarinerHandler`](../api/server/)), so the islands' URLs are the page's own origin. Needs `rootBase`. Off by default                 |

The middleware has `renderer` (the one it renders with) and `close()` (forgets what the renderer it made imported and kept).

Express is an optional peer of `mariner-fe`: the middleware never imports it.

### What the Page Gets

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

It renders a page as [Mariner in front of the site](./proxy) does, with [`createMarinerRenderer`](../api/server/rendering#createmarinerrenderer): each app's HTML inside its island, the apps' CSS and cargo in `<head>`, each island pinned to the release that rendered it. The browser [hydrates](./islands#server-rendered-html-ssr) what it finds.

### Which Pages Are Rendered

The middleware renders the `ssr` islands of what the app sends with `res.send`, which `res.render` calls, when it is:

- a `200` HTML response (a string, or bytes said to be `text/html` in UTF-8)
- holding `<mariner-island`
- not compressed
- the answer to any method but `HEAD`

Anything else goes out as it is: JSON, files (`res.sendFile`), redirects, errors, and pages written with `res.write` or `res.end`.

### What Happens to Your Headers

- **`Cache-Control`** goes out as the strictest of the page's own and the render's (`no-store` when an app's cargo runs per request).
- **`Content-Security-Policy`**: its nonce goes on everything the render adds.
- **`Vary`** gets `Cookie` when the answer can be stored.
- **The seed cookie** of a [canary](./releases) goes after the app's own cookies.

### The Helpers in Detail

**`mariner.island`** writes `<mariner-island ssr name="…" props="…">fallback</mariner-island>`: `ssr` first, the props JSON in the attribute, HTML-escaped (U+2028 and U+2029 as JSON's escapes), the fallback as given.

**`mariner.cargo`** writes the `data-mariner="cargo"` script. The render takes its data in place of a run of the app's `cargo.mjs`, and the browser reads the same script. It comes before the islands because a streamed page renders an island as it passes it. The render adds no second script for that app.

**`mariner.runtime`** writes `<script type="module" async src="{origin}/{rootBase}/mariner-island.js">`. It is `async`, so a streamed page's islands begin as they arrive.

**The nonce.** `mariner.cargo(app, data, { nonce })` and `mariner.runtime({ nonce })` take one. Without it they use the page's: the nonce of the response's `Content-Security-Policy` when it is set before the view renders (helmet sets it in its middleware), else `res.locals.cspNonce` (helmet's recipe for a nonce).

**Outside a request**, `islandTag(name, props, options)` and `cargoScript(app, data, nonce?)` are the same helpers, exported from `mariner-fe/express`. They write exactly what the [packages for other backends](./backends) write.

### How a Streamed Page Is Sent

The page goes out as far as the first island at once, as [Mariner in front](./proxy#pages-streamed-in-order) sends it.

- **In order**: each island is held until its app rendered it, then written in place. What follows it waits.
- **In any order**: every island goes out at once with its fallback, and each app's result goes out before `</body>` as it ends. The browser swaps it in.

A streamed page is `no-store, private`. It sends `X-Accel-Buffering: no`, and a seed cookie to a new visitor. `true` and `false` are `any-order` and `buffered`, as Laravel's. Other methods than `GET` are buffered.

### Apps With Routes

`base` (or a route's `Mariner-Base` header, which is never sent on) is the page base the apps' [routes](./ssr-state-and-routes#helm-on-the-server) match under, as the [proxy's](./proxy):

```js
app.use(mariner({ dist: 'dist', rootBase: 'cdn', serve: true, base: '/shop' }))
```

The page's URL is the request's: `req.protocol`, the `Host` header and `req.originalUrl`. Set Express's `trust proxy` behind a proxy.

### An Island's Redirect

An app may redirect while it renders on the server: a loader's `redirect()`, a guard. By default the page goes out with that island left to the browser, where its app navigates.

With `islandRedirects: true` the page is a `302` to where the island went ([what it carries](./ssr-state-and-routes#an-island-s-redirect)), with your response's cookies. A route decides for its own page with `res.set('Mariner-Island-Redirects', '1')` (or `'0'`), which is never sent on.

Buffered pages only: a streamed page's status has left by then.

### Forms

With `islandActions: true`, a form an app rendered with React Router's `<Form method="post">` works before the app runs in the browser, and without JavaScript. The route that answers the `POST` with its page has the islands rendered with the action's data, its cookies set after yours, and its `redirect()` answered as a `303` ([Forms and actions](./ssr-state-and-routes#forms-and-actions)).

```js
app.use(mariner({ dist: './dist', rootBase: 'cdn', islandActions: true }))
// The same page for both: the action runs for a POST, after your own checks
app.all('/contact', csrf, (req, res) => res.render('contact'))
```

A body parser may run first. The middleware takes the form from the request when nothing read it, else from `req.rawBody`, a text or raw `req.body`, or the fields `express.urlencoded()` parsed (strings and lists of them).

A multipart form that `multer` read leaves nothing to give the action: the page renders as for a `GET`, with a warning. Keep the parser off that route. A route whose form is its own says `res.set('Mariner-Island-Actions', '0')`.

### Mariner in Front

Behind [`sail serve --proxy`](./proxy) or `sail dev --proxy` (a request with `Mariner-Proxy: 1`), the middleware renders nothing. The page goes out with its `ssr` islands, and Mariner renders it. The middleware sets these headers for it, unless the route did:

| Header                     | From              |
| -------------------------- | ----------------- |
| `Mariner-Base`             | `base`            |
| `Mariner-Stream`           | `mode`            |
| `Mariner-Island-Redirects` | `islandRedirects` |
| `Mariner-Island-Actions`   | `islandActions`   |

### What Is Forwarded

The render gets the visitor's request: the URL and every header (in process, nothing leaves it). The release choice reads the cookies (`mariner_seed`, and with `overrides` `mariner_release` and the `Mariner-Release` header).
