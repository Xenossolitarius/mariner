# Content Security Policy

A page with a strict Content Security Policy runs only the scripts and styles it allows. Mariner's apps run under one built on a nonce, with nothing else to allow: everything Mariner puts on a page carries the page's nonce.

## The Policy

```http
Content-Security-Policy: script-src 'nonce-{random}' 'strict-dynamic'; style-src 'nonce-{random}'; object-src 'none'; base-uri 'none'
```

- `script-src 'nonce-…' 'strict-dynamic'`: the page's own `<script nonce>` tags run (`importmap.js`, `mariner-island.js`, the page's own module), and so does every module they load, since `'strict-dynamic'` trusts what a trusted script loads: the navigators, their chunks and the `_shared` packages, from any origin
- `style-src 'nonce-…'`: the `<style>` elements the built apps add for their CSS carry the nonce

The page's server makes a new random nonce for every response, sends it in the header, and writes it in two places: on each script tag, and in a meta tag Mariner reads it from:

```html
<head>
  <meta property="csp-nonce" nonce="{random}" />
  <script src="https://mfe.example.com/importmap.js" nonce="{random}"></script>
  <script type="module" nonce="{random}">
    import { navigator } from 'navigator:app1'
    navigator.mount('#app1', { title: 'Hello' })
  </script>
</head>
```

`<meta property="csp-nonce" nonce="…">` is Vite's convention (`html.cspNonce`): Vite's own runtime code reads it too (the `<link rel="modulepreload">` tags of a build's dynamic imports, the styles of `sail dev`). A browser hides a nonce attribute from scripts once the page has a policy, so Mariner reads the meta tag's `nonce` property; without the meta tag, the nonce of the script running (`document.currentScript`, the classic `importmap.js`), else of the first script with one.

## What Carries the Nonce

| What                                                                                                                                                                 | Where it comes from                |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| The `<script type="importmap">` that `importmap.js` inserts: a linked build's (names only), an [`--import-map`](./import-maps) build's, `sail serve`'s, `sail dev`'s | The import map script              |
| React Fast Refresh's preamble (an inline module script) that `sail dev`'s `importmap.js` adds                                                                        | `sail dev`                         |
| The `<style>` each built app adds for its CSS                                                                                                                        | The navigator's code (every build) |
| The scripts a [preview page](./preview) adds to a `mariner.host.html` with the meta tag, and the panel's `<style>`                                                   | `sail dev`, `sail serve --preview` |
| The [dev overlay](./dev-server#the-dev-overlay): the script tag that loads it and the `<style>` in its shadow root                                                   | `sail dev`'s `importmap.js`        |

Nothing else is inline: the island runtime, the navigators and their chunks are modules loaded by URL. Images and fonts the apps load are not scripts or styles: a policy that restricts `img-src` or `font-src` (or sets `default-src`) lists the origin the apps are served from.

## Islands

```html
<meta property="csp-nonce" nonce="{random}" />
<script type="module" src="https://mfe.example.com/mariner-island.js" nonce="{random}"></script>

<mariner-island name="app1"><p>Loading…</p></mariner-island>
```

The runtime is trusted by its nonce, and the navigators it imports by `'strict-dynamic'`. An app's CSS goes in with the nonce from the meta tag.

## Without `'strict-dynamic'`

A policy that lists hosts instead (`script-src 'nonce-…' https://mfe.example.com`) works too: allow the origin the apps are served from, for the modules, and keep the nonce for the inline scripts (`importmap.js`'s map, the host page's own module). `style-src` needs the nonce either way.

## Development

`sail dev` works under the same policy: its `importmap.js` inserts the map and React's refresh preamble with the nonce, and Vite adds the apps' styles with it, and so does the [dev overlay](./dev-server#the-dev-overlay) (its script tag and the `<style>` in its shadow root). The browser also connects to each app's HMR WebSocket (`ws://localhost:10001` and up), and the overlay fetches cargo from the dev server: a policy with `connect-src` (or `default-src`) must allow them.

## What the Apps Must Do

A strict `style-src` refuses `style="…"` attributes parsed from HTML (the `style-src-attr` directive): HTML set with `innerHTML`, Vue's `v-html` or React's `dangerouslySetInnerHTML`, and the static parts of a Vue template that the compiler turns into one HTML string. Styles set through the DOM (`element.style.color = …`, Vue's `:style`, React's `style` prop) are not affected.

An app that adds scripts or styles of its own reads the nonce the same way:

```ts
const meta = document.querySelector<HTMLMetaElement>('meta[property="csp-nonce"]')
const style = document.createElement('style')
if (meta?.nonce) style.nonce = meta.nonce
```

## es-module-shims

A page that runs [es-module-shims](./import-maps#es-module-shims) gives its tag the nonce too. In shim mode `importmap.js` inserts an `importmap-shim` with the nonce, and es-module-shims takes the nonce for the scripts it adds from `esmsInitOptions.nonce` or the first `script[nonce]` on the page.

The [E2E tests](https://github.com/Xenossolitarius/mariner/blob/main/packages/mariner/e2e/csp.e2e.ts) run a linked build, an `--import-map` build, islands and `sail dev` under this policy, with no violation, and so do the tests of the dev overlay (`dev-overlay.e2e.ts`) and of es-module-shims in shim mode (`es-module-shims.e2e.ts`), in Chromium.
