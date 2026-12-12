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

`<meta property="csp-nonce" nonce="…">` is Vite's convention (`html.cspNonce`): Vite's own runtime code reads it too (the `<link rel="modulepreload">` tags of a build's dynamic imports, the styles of `sail dev`). A browser hides a nonce attribute from scripts once the page has a policy, so Mariner reads the `nonce` property, which keeps it.

## Where Mariner Finds the Nonce

Every script of Mariner's that adds something to the page looks in this order, and takes the first nonce it finds:

1. **`<meta property="csp-nonce" nonce="…">`**: Vite's convention, the one place every reader agrees on
2. **`window.__MARINER__.nonce`**: set by the page, before Mariner's scripts run
3. **Its own `<script>` element**: `document.currentScript` for a classic script (`importmap.js`); for a module (`mariner-island.js`, the preview panel) the `<script>` whose `src` is the module's own URL
4. **The first `<script nonce>` on the page**

### Without the Meta Tag

A page that cannot add the meta tag (a CMS that owns `<head>`, a nonce added by a proxy to script tags only) still works: the classic `importmap.js` has its own tag's nonce, and the runtime finds the first nonced script. When Mariner's scripts are loaded from a page module, they have no element of their own (no `document.currentScript`, no `src` to match), so say which nonce to use rather than leave it to the first nonced script:

```html
<script nonce="{random}">
  window.__MARINER__ = { nonce: '{random}' }
</script>
<script src="https://mfe.example.com/importmap.js" nonce="{random}"></script>
<script type="module" nonce="{random}">
  await import('https://mfe.example.com/mariner-island.js')
</script>
```

`importmap.js` keeps the object (it adds `releases`, `island`, … to it). In `sail dev`, Vite's own client reads the nonce of the apps' styles from the meta tag only: when the page has none, `sail dev`'s `importmap.js` adds `<meta property="csp-nonce">` with the nonce it found, before any app loads. A build needs no such tag: the apps' CSS reads the nonce in the same order as above.

## What Carries the Nonce

| What                                                                                                                                                                 | Where it comes from                                   |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| The `<script type="importmap">` that `importmap.js` inserts: a linked build's (names only), an [`--import-map`](./import-maps) build's, `sail serve`'s, `sail dev`'s | The import map script                                 |
| React Fast Refresh's preamble (an inline module script) that `sail dev`'s `importmap.js` adds                                                                        | `sail dev`                                            |
| The `<style>` each built app adds for its CSS                                                                                                                        | The navigator's code (every build)                    |
| The `<link rel="modulepreload">` an island adds for a `runtime` app's `cargo-data.js`                                                                                | `mariner-island.js`                                   |
| The scripts a [preview page](./preview) adds to a `mariner.host.html` with the meta tag, and the panel's `<style>`                                                   | `sail dev`, `sail serve --preview`                    |
| The `<style>` in the [overlay](./dev-server#the-dev-overlay)'s shadow root (its module loads with `import()` from `importmap.js`, which the nonce trusts)            | `importmap.js` (`sail dev`, a build with `--overlay`) |

Nothing else is inline: the island runtime, the navigators and their chunks are modules loaded by URL. Images and fonts the apps load are not scripts or styles: a policy that restricts `img-src` or `font-src` (or sets `default-src`) lists the origin the apps are served from.

## Islands

```html
<meta property="csp-nonce" nonce="{random}" />
<script type="module" src="https://mfe.example.com/mariner-island.js" nonce="{random}"></script>

<mariner-island name="app1"><p>Loading…</p></mariner-island>
```

The runtime is trusted by its nonce, and the navigators it imports by `'strict-dynamic'`. An app's CSS goes in with the nonce from the meta tag.

## Trusted Types

A page can also require [Trusted Types](https://developer.mozilla.org/docs/Web/API/Trusted_Types_API) for scripts, so that no string reaches a script sink (`innerHTML`, a script's text, a script's `src`) without a policy:

```http
Content-Security-Policy: script-src 'nonce-{random}' 'strict-dynamic'; style-src 'nonce-{random}'; object-src 'none'; base-uri 'none'; require-trusted-types-for 'script'; trusted-types mariner
```

Mariner's scripts write script text in two places, the import map every `importmap.js` inserts and the module of React's refresh runtimes that `sail dev`'s adds, and both go through one policy named **`mariner`**, which passes the text on as it is (Mariner wrote it). Each `importmap.js` creates it once; allow it with `trusted-types mariner`. Two `importmap.js` on one page (say a build's and another build's) create it twice: add `'allow-duplicates'`. When the browser refuses the policy, the script warns (`Mariner: no Trusted Types policy "mariner"`) and sets the text anyway: the browser then blocks the map, unless the page's own default policy takes it.

Nothing else of Mariner's reaches a sink:

| Script                                                                         | Under Trusted Types                                                                                  |
| ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| `importmap.js` (names-only, `--import-map`, `sail serve`'s, `sail dev`'s)      | The map's text through the `mariner` policy                                                          |
| `sail dev`'s React refresh module                                              | Its text through the `mariner` policy                                                                |
| `mariner-island.js`                                                            | No sink: elements built with the DOM, navigators imported with `import()`, props read, never written |
| The [overlay](./dev-server#the-dev-overlay) and the [preview panel](./preview) | No sink: built with the DOM (no HTML strings); the overlay's module loads with `import()`            |
| The apps' CSS (`<style>`)                                                      | Not a script sink                                                                                    |

The apps are another matter: a framework that writes HTML strings needs a policy of its own. **Vue** creates one named `vue` (for the static parts of templates it inserts as HTML), so a page with a Vue app allows `trusted-types mariner vue`. React and Preact write no HTML unless an app uses `dangerouslySetInnerHTML`; their [`MarinerIsland`](./islands#islands-inside-an-app) writes its fallback as text in the browser. A plain JavaScript app that mounts with `innerHTML` ([`islandHtml`](./islands#plain-javascript-islandhtml)'s string too) needs a policy of its own.

A page that changes the text of a props script ([`props-from`](./islands#from-a-script-elsewhere-props-from)) under Trusted Types changes its text node (`script.firstChild.data = json`) or uses a policy of its own: a script's `textContent` takes only a `TrustedScript`.

## Without `'strict-dynamic'`

A policy that lists hosts instead (`script-src 'nonce-…' https://mfe.example.com`) works too: allow the origin the apps are served from, for the modules, and keep the nonce for the inline scripts (`importmap.js`'s map, the host page's own module). `style-src` needs the nonce either way.

## Development

`sail dev` works under the same policy, Trusted Types included: its `importmap.js` inserts the map and React's refresh preamble with the nonce (through the `mariner` policy), Vite adds the apps' styles with it (from the meta tag, which `importmap.js` adds when the page has none), and so does the [dev overlay](./dev-server#the-dev-overlay) (the `<style>` in its shadow root). The browser also connects to each app's HMR WebSocket (`ws://localhost:10001` and up), and the overlay fetches cargo from the dev server: a policy with `connect-src` (or `default-src`) must allow them.

## What the Apps Must Do

A strict `style-src` refuses `style="…"` attributes parsed from HTML (the `style-src-attr` directive): HTML set with `innerHTML`, Vue's `v-html` or React's `dangerouslySetInnerHTML`, and the static parts of a Vue template that the compiler turns into one HTML string. Styles set through the DOM (`element.style.color = …`, Vue's `:style`, React's `style` prop) are not affected.

An app that adds scripts or styles of its own reads the nonce the same way:

```ts
import type { MarinerPage } from 'mariner-fe/navigator'

const meta = document.querySelector<HTMLMetaElement>('meta[property="csp-nonce"]')
const page = (window as { __MARINER__?: MarinerPage }).__MARINER__
const nonce = meta?.nonce || page?.nonce
const style = document.createElement('style')
if (nonce) style.nonce = nonce
```

## es-module-shims

A page that runs [es-module-shims](./import-maps#es-module-shims) gives its tag the nonce too. In shim mode `importmap.js` inserts an `importmap-shim` with the nonce, and es-module-shims takes the nonce for the scripts it adds from `esmsInitOptions.nonce` or the first `script[nonce]` on the page.

The [E2E tests](https://github.com/Xenossolitarius/mariner/blob/main/packages/mariner/e2e/csp.e2e.ts) run a linked build, an `--import-map` build, islands and `sail dev` under this policy, with no violation, and again without the meta tag and with `require-trusted-types-for 'script'` (the island runtime imported from a page module, `window.__MARINER__.nonce`, the dev overlay); so do the tests of the preview pages (`preview.e2e.ts`, under Trusted Types), the dev overlay (`dev-overlay.e2e.ts`) and of es-module-shims in shim mode (`es-module-shims.e2e.ts`), in Chromium.
