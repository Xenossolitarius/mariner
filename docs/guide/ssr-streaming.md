# Streamed Pages

::: warning Experimental
Server rendering is experimental: what is here may change in a minor release.
:::

You rarely write what is here yourself. [Next.js](./next), [Express](./express), [the backend packages](./backends) and [Mariner in front of your site](./proxy) stream a page when you turn it on. This page says what the two orders do, and what they cost, and then how to stream from a backend of your own.

A backend may send the page before its islands have rendered and add each microfrontend's HTML as its render finishes: the first byte waits for no island, and a slow or failed microfrontend delays nothing it does not have to (a buffered page waits for its slowest island, up to the render timeout). Two ways, from the same call:

- **In any order**: the whole page at once, each `ssr` island as `<mariner-island id stream>` with its fallback, then each microfrontend's result before `</body>` as it arrives. The browser swaps each into its island and hydrates it
- **In order**: the page written top to bottom, each island in its place once its microfrontend's result came (the page held meanwhile), its HTML as the parser meets it

|                         | In any order                                                                     | In order                                                                                        |
| ----------------------- | -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| A slow microfrontend    | holds only its own islands                                                       | holds everything after its island (the islands before it hydrate meanwhile)                     |
| No JavaScript, crawlers | the fallbacks (the HTML is in `<template>`s until the runtime swaps it in)       | the HTML, in place                                                                              |
| CSS                     | the [early head](#the-early-head); the swap also waits for a late stylesheet     | the early head: the HTML shows as it arrives, styled once the stylesheet in the head has loaded |
| The page's structure    | fixed up front: the layout shifts as each result replaces its fallback           | as the template is; no fallback shows for a rendered island                                     |
| Best for                | dashboards and pages of independent widgets, a slow microfrontend below the fold | content pages, the islands near the top fast, SEO                                               |

## What both orders share

- **Headers before any render**: `Cache-Control: no-store, private` (whether a loader, a canary or per-request cargo makes the page the visitor's is known only after rendering), and for a visitor without a `mariner_seed` cookie a seed the backend draws: its cookie set with the page, the seed sent as every call's `seed`. Every new visitor gets the cookie, whether a canary runs or not: a functional cookie (random, 30 days)
- **Load the island runtime with `async`**: a module script without it runs only once the whole document has arrived, so nothing would start before the last result
- **Status 200 always**: a redirect while rendering leaves the island to the browser, whatever a buffered page would do ([An island's redirect](./ssr-state-and-routes#an-island-s-redirect)): the status has left before the islands render
- **No inline script**: a result is `<template>`s and the `<mariner-swap>` marker, so a strict CSP with Trusted Types needs nothing more (the tags carry the page's nonce)
- **The first byte before any render**: Mariner sends a streamed call's first part (the NDJSON start line, the page up to its first island) a turn of its event loop before the islands render. On the bench's heavy page (an island of about 30 ms of CPU) it leaves after 0.7–0.9 ms instead of about 30 ms, and on the light page 31–38% sooner. Mariner's CPU and the page's total time are unchanged
- **The cost**: no cache between Mariner and the browser may keep a streamed page (behind [`sail serve --proxy`](./proxy#whole-pages-kept) Mariner can keep the finished page itself, for the next visitor), and it costs the backend more CPU. The first part arrives on its own, so the backend reads, writes and flushes it apart from the rest: the Go package measured +0.13–0.16 ms per streamed light page (+40–48%) and +6–7% on the heavy page. A buffered page costs the backend least; a streamed one trades backend CPU for an early first byte

## The early head

A streamed call's [first line](#the-streamed-call-ndjson) (`{ "type": "start", "head": "…" }`, before any island renders) has, per app in first-island order, its stylesheet (`<link rel="stylesheet" data-mariner-css>`, the chosen release's CSS file) and its islands' module (`<link rel="modulepreload">` of exactly the island's pinned `src`), with the call's nonce; nothing for an app that cannot render (unknown, no `ssr`, no server module) or that an earlier call of the page view gave. It needs only each app's release and a look at its files: no cargo run, no render (a millisecond warm, about 20 ms for the first call of a process). Flush the top of your `<head>`, wait a little for it (bounded, say 1 s), write it before `</head>`, then go on; one that comes later goes where the stream is. The app lines then leave their stylesheets out. So the browser loads each microfrontend's CSS and code while the server renders, and a stylesheet in `<head>` is render-blocking: no unstyled HTML. With one call per microfrontend, write each call's start line. `sail dev`'s endpoint gives one too, once the apps' navigators are imported: their CSS modules (marked dev) and `navigator.js`.

## Writing a page in any order

- **The page first.** Each `ssr` island goes out as `<mariner-island stream>` with an `id` (the call's island `id`) and its fallback
- **Then each result, before `</body>`, as it arrives**: the `markup` of each line of one call streamed as [NDJSON](#the-streamed-call-ndjson), or `streamedMarkup({ app, islands, head })` (from `mariner-fe/server`) of each call per microfrontend. A result is a `<template data-mariner-result="{app}">` (the app's head part and its islands' HTML) followed by `<mariner-swap>`
- **What the browser does** with each result as the parser reaches it ([Islands](./islands#streamed-results-stream)): it moves the head part (the cargo, the Lighthouse and Pinia state, a stylesheet a buffered call gave) into `<head>`, hands the Lighthouse state to the page's runtime (`restore`: state arriving after other apps started still reaches the bindings, Helm and React Router), waits for a stylesheet it moved, then puts each island's HTML in and hydrates it at once. An island whose result never comes (its call failed or timed out) mounts over its fallback when the document ends

## Writing a page in order

At each island of the template, wait for its microfrontend's line, then write `inOrderMarkup(part, { id, props, fallback, head })` (from `mariner-fe/server`; `part` the app line):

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

An island whose render failed or timed out gets its fallback and no `ssr`, and mounts at its marker; one the call never answered (the call failed) the same with no attributes. The island runtime is the same: it moves the head part into `<head>` and hands the state to `restore`, and the marker after an island begins it as soon as its HTML is complete, then leaves the page. The markers are `hidden`: in a grid or flex container of islands they take no cell, before the runtime runs, after it, or without JavaScript.

### React's HTML in parts

On a page written in order, a React island needs no longer wait for its slowest Suspense boundary. Send the call with `inOrder: true`: a React app (`mariner-fe/navigator/react/server`) then renders with `renderToReadableStream` and answers its shell at once, each Suspense boundary still loading as its fallback. The island (with the shell) and its marker go out, so it hydrates; then each boundary's HTML follows as it resolves, as React streams it: a hidden `<div>` with the content and a `<script>` (with the call's `nonce`) that moves it into the island. What follows the island waits for its last part.

- **Where:** pages in order only: [`sail serve --proxy`](./proxy#pages-streamed-in-order) and `sail dev --proxy` in order, the [Laravel package](./laravel#streamed-mode)'s in-order mode, and any backend that streams a call ([NDJSON](#the-streamed-call-ndjson)) and writes the `rest` lines. A buffered page, a page in any order and a call without `inOrder` get the whole HTML, Suspense resolved, as before
- **What comes:** the app's island has `rest: true`, then `{ "type": "rest", "app", "id", "html" }` lines in order, and a last one with `"last": true` (and `error` when a part failed after the shell: what came stays, React's own client rendering finishes the boundary). The end line comes after the last
- **The timeout** is the call's: a part still loading then is aborted, and React's script asks the browser to render that boundary itself
- **Not for** an app that keeps its renders (`ssr: { cache }`): it renders whole, so its kept HTML is whole. Vue and plain navigators render whole too
- **CSP:** React's scripts carry the nonce the call gives (the proxy takes it from the page's `Content-Security-Policy`); they are inline scripts in the HTML, which Trusted Types leaves alone

The [Laravel](./laravel#streamed-mode) package's streamed mode does both orders, with the early head, from Blade (`mariner:stream` or `mariner:in-order`).

## The streamed call: NDJSON

The endpoint streams one call: ask with `Accept: application/x-ndjson` and it answers the start line, a line of JSON per microfrontend of the call as each one finishes, then an end line. The page needs no call per microfrontend and no merging. Every island needs its `id` (else `400`).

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

- **The start line** is always first, its `head` possibly empty ([the early head](#the-early-head))
- **With `inOrder: true`** (a page written in order), an island whose HTML comes in parts has `rest: true`, and its `rest` lines follow its app's line ([React's HTML in parts](#react-s-html-in-parts)); the end line comes after them
- **An app line** (`application/x-ndjson; charset=utf-8`, `Cache-Control: no-store`, `X-Accel-Buffering: no` so a proxy passes each line on) is the app's `islands` and `head` (without the stylesheets: the start line has them), as a call for that app alone gives them, and `markup`, their `streamedMarkup`. Every app of the call has one, in the order they finish: an app that fails or that the dir does not have comes with its islands' `error` and no HTML, and the island keeps its fallback
- **The timeout** ends the renders still running: their apps' lines come then, the islands without `ssr` or HTML, and the end line follows
- **The end line** is the call's `context` (for a later call of the page view), `cacheControl` and `cookies`. The headers went with the first byte, so send the seed as the call's `seed` and the page `no-store, private` as above
- **Before the first line**, a problem is the endpoint's usual JSON answer with its status (`400`, `401`, `413`). A failure after it ends the body with no end line: treat a stream without one as failed, and leave the islands it did not answer to the browser
- **A backend that goes away** (the connection closed) aborts the call's renders

In process, `renderIslandsStream(input, { signal? })` on `createMarinerRenderer` gives the same parts as an async iterator ([Server API](/api/server#renderislandsstream)); leaving the loop early ends the renders. `sail dev`'s endpoint streams as well, each app starting as soon as its own cargo and navigator are ready.
