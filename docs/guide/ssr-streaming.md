# Streamed Pages

A page with server-rendered apps normally goes out when its slowest app has rendered. A **streamed** page starts at once: the visitor gets its beginning right away, and each app's HTML follows as it is ready. Use it when an app on the page is slow, because its data takes time.

There are two orders, and the choice is about what happens while the slow app renders:

<StreamOrders />

In a backend with a [package](./backends), it is one setting:

```bash
MARINER_STREAM=in-order   # or any-order
```

::: warning Experimental
Server rendering is experimental: what is here may change in a minor release.
:::

## Which Order

|                         | In order                                                                | In any order                                                                |
| ----------------------- | ----------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| A slow app              | Holds everything after its island. The islands before it work meanwhile | Holds only its own islands                                                  |
| The layout              | As your template is: no fallback shows for an app that rendered         | Fixed up front, and it shifts as each result replaces its fallback          |
| No JavaScript, crawlers | The HTML, in its place                                                  | The fallbacks: the HTML waits in `<template>`s until the runtime puts it in |
| Best for                | Content pages with fast apps near the top, and search engines           | Dashboards, pages of independent parts, a slow app far down the page        |

In both, the browser loads each app's CSS and code while the server still renders ([the early head](#the-early-head)).

## Turn It On

| Your page comes from                      | For every page                               | For one page                                                                  |
| ----------------------------------------- | -------------------------------------------- | ----------------------------------------------------------------------------- |
| [A backend with a package](./backends)    | `MARINER_STREAM=in-order` or `any-order`     | In Laravel, the route parameter [`mariner:in-order`](./laravel#streamed-mode) |
| [Express](./express)                      | `mariner({ …, mode: 'in-order' })`           | `res.set('Mariner-Stream', 'in-order')`                                       |
| [Mariner in front of your site](./proxy)  | `sail serve --proxy … --proxy-mode in-order` | The response header `Mariner-Stream: in-order`                                |
| [Next.js](./next)                         |                                              | `<Suspense>` around an island: Next streams the page itself                   |
| [Your own code](#writing-a-page-in-order) |                                              | A streamed call, and you write the page                                       |

## What Changes on a Streamed Page

- **Load Mariner's runtime with `async`.** A module script without it runs only once the whole page has arrived, so no app would start before the last result:

  ```html
  <script type="module" async src="/mfe/mariner-island.js"></script>
  ```

- **The status is always `200`.** It has left before the apps render. So an app that redirects does it in the browser, whatever a whole page would do ([An Island's Redirect](./ssr-state-and-routes#an-island-s-redirect)).
- **Nothing between Mariner and the browser may keep the page.** It is sent as `Cache-Control: no-store, private`, since only the renders tell whether it is this visitor's own. Behind [`sail serve --proxy`](./proxy#whole-pages-kept) Mariner can keep the finished page itself, for the next visitor.
- **Every new visitor gets a cookie**, whether a [canary](./releases#canary) runs or not: `mariner_seed`, a random value kept for 30 days that keeps a visitor on one side of a canary. It is a functional cookie.
- **Nothing on the way may collect the page first.** nginx passes it on because of its `X-Accel-Buffering: no` header. A compressing middleware holds the parts until it flushes.

A strict [CSP](./csp) with Trusted Types needs nothing more: a result has no inline script, and its tags carry the page's nonce. Only [React's HTML in parts](#react-s-html-in-parts) has scripts of its own.

An app that fails or takes too long keeps its fallback and starts in the browser, as on any page.

## Advanced

You need the rest of this page to write a streamed page from a backend of your own, or to know what Mariner does.

### What It Costs

**The first byte leaves before any render.** Mariner sends a streamed call's first part (the NDJSON start line, the page up to its first island) a turn of its event loop before the islands render. On the bench's heavy page (an island of about 30 ms of CPU) it leaves after 0.7–0.9 ms instead of about 30 ms, and on the light page 31–38% sooner. Mariner's CPU and the page's total time are unchanged.

**Your backend pays for it with CPU.** The first part arrives on its own, so the backend reads, writes and flushes it apart from the rest. The Go package measured +0.13–0.16 ms per streamed light page (+40–48%) and +6–7% on the heavy page. A buffered page costs the backend least. A streamed one trades backend CPU for an early first byte.

### What Both Orders Send

The headers go out before any render:

- `Cache-Control: no-store, private`. Whether a loader, a canary or per-request cargo makes the page the visitor's is known only after rendering.
- For a visitor without a `mariner_seed` cookie, a seed the backend draws. Its cookie is set with the page, and the seed is sent as every call's `seed`.

A result is `<template>`s and the `<mariner-swap>` marker.

### The Early Head

A streamed call's [first line](#the-streamed-call-ndjson) is `{ "type": "start", "head": "…" }`, and it comes before any island renders. Its `head` has, per app in first-island order:

- its stylesheet: `<link rel="stylesheet" data-mariner-css>`, the chosen release's CSS file
- its islands' module: `<link rel="modulepreload">` of exactly the island's pinned `src`

Both carry the call's nonce. There is nothing for an app that cannot render (unknown, no `ssr`, no server module) or that an earlier call of the page view gave. It needs only each app's release and a look at its files: no cargo run and no render. That is a millisecond when warm, and about 20 ms for the first call of a process.

What to do with it:

1. Flush the top of your `<head>`.
2. Wait a little for the start line, for a bounded time, say 1 s.
3. Write it before `</head>`, then go on. One that comes later goes where the stream is.

The app lines then leave their stylesheets out. So the browser loads each app's CSS and code while the server renders. A stylesheet in `<head>` is render-blocking: no unstyled HTML shows. In any order, the swap also waits for a stylesheet that comes late.

With one call per microfrontend, write each call's start line. `sail dev`'s endpoint gives one too, once the apps' navigators are imported: their CSS modules (marked dev) and `navigator.js`.

### Writing a Page in Any Order

**The page first.** Each `ssr` island goes out as `<mariner-island stream>` with an `id` (the call's island `id`) and its fallback.

**Then each result, before `</body>`, as it arrives.** Write the `markup` of each line of one call streamed as [NDJSON](#the-streamed-call-ndjson), or `streamedMarkup({ app, islands, head })` (from `mariner-fe/server`) of each call per microfrontend. A result is a `<template data-mariner-result="{app}">`, with the app's head part and its islands' HTML, followed by `<mariner-swap>`.

**What the browser does** with each result as the parser reaches it ([Islands](./islands#streamed-results-stream)):

1. It moves the head part into `<head>`: the cargo, the Lighthouse and Pinia state, a stylesheet a buffered call gave.
2. It hands the Lighthouse state to the page's runtime (`restore`). So state that arrives after other apps started still reaches the bindings, Helm and React Router.
3. It waits for a stylesheet it moved.
4. It puts each island's HTML in and hydrates it at once.

An island whose result never comes (its call failed or timed out) mounts over its fallback when the document ends.

### Writing a Page in Order

At each island of the template, wait for its app's line, then write `inOrderMarkup(part, { id, props, fallback, head })` (from `mariner-fe/server`; `part` is the app line):

```html
<!-- the app's head part, before its first island only (head: false for the others) -->
<template data-mariner-result="catalog">…cargo, Lighthouse state…</template><mariner-swap hidden></mariner-swap>
<!-- the island in its place: the result's attributes and its server HTML -->
<mariner-island
  id="catalog-1"
  name="catalog"
  props='{"id":"compass"}'
  src="https://cdn.example.com/catalog/navigator-3fa94c1e.js"
  ssr
  >…HTML…</mariner-island
>
<!-- a bare marker: the island is complete, it begins (hydrates) before the document ends -->
<mariner-swap hidden></mariner-swap>
```

The browser shows the HTML as it arrives, styled once the stylesheet in the head has loaded. The island runtime is the same: it moves the head part into `<head>` and hands the state to `restore`. The marker after an island begins it as soon as its HTML is complete, then leaves the page. The markers are `hidden`: in a grid or flex container of islands they take no cell, before the runtime runs, after it, or without JavaScript.

An island whose render failed or timed out gets its fallback and no `ssr`, and mounts at its marker. One the call never answered (the call failed) is the same, with no attributes.

### React's HTML in Parts

On a page written in order, a React island does not have to wait for its slowest Suspense boundary. Send the call with `inOrder: true`. A React app (`mariner-fe/navigator/react/server`) then renders with `renderToReadableStream` and answers its shell at once, each Suspense boundary still loading as its fallback.

The island, with the shell, and its marker go out, so it hydrates. Then each boundary's HTML follows as it resolves, as React streams it: a hidden `<div>` with the content and a `<script>` (with the call's `nonce`) that moves it into the island. What follows the island waits for its last part.

- **Where:** pages in order only: [`sail serve --proxy`](./proxy#pages-streamed-in-order) and `sail dev --proxy` in order, the [Laravel package](./laravel#streamed-mode)'s in-order mode, and any backend that streams a call ([NDJSON](#the-streamed-call-ndjson)) and writes the `rest` lines. A buffered page, a page in any order and a call without `inOrder` get the whole HTML, Suspense resolved.
- **What comes:** the app's island has `rest: true`. Then `{ "type": "rest", "app", "id", "html" }` lines come in order, and a last one with `"last": true`. It has an `error` when a part failed after the shell: what came stays, and React's own client rendering finishes the boundary. The end line comes after the last.
- **The timeout** is the call's. A part still loading then is aborted, and React's script asks the browser to render that boundary itself.
- **Not for** an app that keeps its renders (`ssr: { cache }`): it renders whole, so its kept HTML is whole. Vue and plain navigators render whole too.
- **CSP:** React's scripts carry the nonce the call gives (the proxy takes it from the page's `Content-Security-Policy`). They are inline scripts in the HTML, which Trusted Types leaves alone.

The [Laravel](./laravel#streamed-mode) package's streamed mode does both orders, with the early head, from Blade (`mariner:stream` or `mariner:in-order`).

### The Streamed Call: NDJSON

The [render endpoint](./render-service) streams one call. Ask with `Accept: application/x-ndjson`, and it answers a line of JSON at a time: the start line, a line per app of the call as each one finishes, then an end line. The page needs no call per microfrontend and no merging. Every island needs its `id` (else `400`).

```bash
curl -N -X POST http://mariner.internal:3000/cdn/_mariner/render \
  -H "Authorization: Bearer $SAIL_RENDER_SECRET" -H 'Content-Type: application/json' -H 'Accept: application/x-ndjson' \
  -d '{ "islands": [{ "app": "catalog", "id": "catalog-1" }, { "app": "orders", "id": "orders-1" }], "seed": "k2Vx…", "request": { … } }'
```

```json
{"type":"start","head":"<link rel=\"stylesheet\" href=\"…/catalog/style-9b1c.css\" data-mariner-css=\"catalog\">\n<link rel=\"modulepreload\" href=\"…/catalog/navigator-3fa94c1e.js\">\n…"}
{"type":"app","app":"orders","islands":[…],"head":"…","markup":"<template data-mariner-result=\"orders\">…</template><mariner-swap hidden></mariner-swap>"}
{"type":"app","app":"catalog","islands":[…],"head":"…","markup":"…"}
{"type":"end","context":"eyJ2Ijox…","cacheControl":"no-store","cookies":[]}
```

**The start line** is always first, its `head` possibly empty ([the early head](#the-early-head)).

**An app line** is the app's `islands` and `head` (without the stylesheets: the start line has them), as a call for that app alone gives them, and `markup`, their `streamedMarkup`. Every app of the call has one, in the order they finish. An app that fails or that the dir does not have comes with its islands' `error` and no HTML, and the island keeps its fallback.

**With `inOrder: true`** (a page written in order), an island whose HTML comes in parts has `rest: true`, and its `rest` lines follow its app's line ([React's HTML in parts](#react-s-html-in-parts)). The end line comes after them.

**The timeout** ends the renders still running. Their apps' lines come then, the islands without `ssr` or HTML, and the end line follows.

**The end line** is the call's `context` (for a later call of the page view), `cacheControl` and `cookies`. The headers went with the first byte, so send the seed as the call's `seed` and the page as `no-store, private`.

**The response's headers** are `application/x-ndjson; charset=utf-8`, `Cache-Control: no-store` and `X-Accel-Buffering: no`, so a proxy passes each line on.

**When something goes wrong:** before the first line, a problem is the endpoint's usual JSON answer with its status (`400`, `401`, `413`). A failure after it ends the body with no end line. Treat a stream without one as failed, and leave the islands it did not answer to the browser. A backend that goes away (the connection closed) aborts the call's renders.

In process, `renderIslandsStream(input, { signal? })` on `createMarinerRenderer` gives the same parts as an async iterator ([Server API](/api/server/rendering#renderislandsstream)). Leaving the loop early ends the renders. `sail dev`'s endpoint streams as well, each app starting as soon as its own cargo and navigator are ready.
