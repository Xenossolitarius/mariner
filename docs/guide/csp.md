# Content Security Policy

A Content Security Policy (CSP) is a header that tells the browser which scripts and styles a page may run. If your page sends a strict one, Mariner's apps work under it, with nothing to allow but the page's own **nonce**: a random value your server makes for each response.

<Diagram label="Your server makes a new nonce for each page. It writes it in the header and in the page. Mariner reads it there, and the styles of the apps carry it.">
  <Flow>
    <Box title="Your server" note="a new nonce per page" />
    <Arrow />
    <Box title="The page" note="a meta tag and the script tags" />
    <Arrow />
    <Box kind="mariner" title="Mariner" note="reads it" />
    <Arrow />
    <Box kind="catalog" title="The app's styles" note="carry it" />
  </Flow>
</Diagram>

You need this page only when your site has such a policy, or is about to get one.

## The Policy

Send this header with the page:

```http
Content-Security-Policy: script-src 'nonce-{random}' 'strict-dynamic'; style-src 'nonce-{random}'; object-src 'none'; base-uri 'none'
```

Your server makes a new random nonce for every response. It writes the same one in the page, on each script tag and in a meta tag that Mariner reads:

```html
<head>
  <meta property="csp-nonce" nonce="{random}" />
  <script src="https://mfe.example.com/importmap.js" nonce="{random}"></script>
  <script type="module" nonce="{random}">
    import { navigator } from 'navigator:catalog'
    navigator.mount('#catalog', { title: 'Hello' })
  </script>
</head>
```

- **`script-src 'nonce-…' 'strict-dynamic'`** lets the page's own `<script nonce>` tags run, and every module they load. So the apps, their chunks and the shared packages run, from any origin.
- **`style-src 'nonce-…'`** lets in the `<style>` elements the built apps add for their CSS, which carry the nonce.

Can your page have no meta tag? See [Without the Meta Tag](#without-the-meta-tag).

## Islands

The [`<mariner-island>`](./islands) script needs the nonce on its tag, and the tags themselves need nothing:

```html
<meta property="csp-nonce" nonce="{random}" />
<script type="module" src="https://mfe.example.com/mariner-island.js" nonce="{random}"></script>

<mariner-island name="catalog"><p>Loading…</p></mariner-island>
```

The script is trusted by its nonce, and the apps it loads by `'strict-dynamic'`. An app's CSS goes in with the nonce from the meta tag.

## What the Apps Must Do

One thing in your own code can break the policy: a `style="…"` attribute in HTML that is set as a string. A strict `style-src` refuses it (the `style-src-attr` directive).

- **Refused**: styles in HTML set with `innerHTML`, Vue's `v-html` or React's `dangerouslySetInnerHTML`, and in the static parts of a Vue template that the compiler turns into one HTML string
- **Fine**: styles set through the DOM, so `element.style.color = …`, Vue's `:style` and React's `style` prop

An app that adds a script or a style element of its own gives it the nonce, read the same way:

```ts
import type { MarinerPage } from 'mariner-fe/navigator'

const meta = document.querySelector<HTMLMetaElement>('meta[property="csp-nonce"]')
const page = (window as { __MARINER__?: MarinerPage }).__MARINER__
const nonce = meta?.nonce || page?.nonce
const style = document.createElement('style')
if (nonce) style.nonce = nonce
```

Images and fonts are not scripts or styles. A policy that restricts `img-src` or `font-src` (or sets `default-src`) must list the origin the apps are served from.

## Development

`sail dev` works under the same policy, [Trusted Types](#trusted-types) included. The map, React's refresh code, the apps' styles and the [dev overlay](./dev-server#the-dev-overlay) all carry the nonce.

The browser also connects to each app's HMR WebSocket (`ws://localhost:10001` and up), and the overlay fetches cargo from the dev server. A policy with `connect-src` (or `default-src`) must allow them.

## Advanced

### Where Mariner Finds the Nonce

Every script of Mariner's that adds something to the page looks in this order, and takes the first nonce it finds:

1. **`<meta property="csp-nonce" nonce="…">`**: the one place every reader agrees on
2. **`window.__MARINER__.nonce`**: set by the page, before Mariner's scripts run
3. **Its own `<script>` element**: `document.currentScript` for a classic script (`importmap.js`); for a module (`mariner-island.js`, the preview panel) the `<script>` whose `src` is the module's own URL
4. **The first `<script nonce>` on the page**

The meta tag is Vite's convention (`html.cspNonce`). Vite's own runtime code reads it too: for the `<link rel="modulepreload">` tags of a build's dynamic imports, and the styles of `sail dev`. A browser hides a nonce attribute from scripts once the page has a policy, so Mariner reads the `nonce` property, which keeps it.

#### Without the Meta Tag

A page that cannot add the meta tag (a CMS that owns `<head>`, a nonce added by a proxy to script tags only) still works: the classic `importmap.js` has its own tag's nonce, and the runtime finds the first nonced script.

When Mariner's scripts are loaded from a page module, they have no element of their own (no `document.currentScript`, no `src` to match). Then say which nonce to use, rather than leave it to the first nonced script:

```html
<script nonce="{random}">
  window.__MARINER__ = { nonce: '{random}' }
</script>
<script src="https://mfe.example.com/importmap.js" nonce="{random}"></script>
<script type="module" nonce="{random}">
  await import('https://mfe.example.com/mariner-island.js')
</script>
```

`importmap.js` keeps the object (it adds `releases`, `island`, … to it).

In `sail dev`, Vite's own client reads the nonce of the apps' styles from the meta tag only. When the page has none, `sail dev`'s `importmap.js` adds `<meta property="csp-nonce">` with the nonce it found, before any app loads. A build needs no such tag: the apps' CSS reads the nonce in the same order as above.

### What Carries the Nonce

| What                                                                                                                                                                 | Where it comes from                                   |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| The `<script type="importmap">` that `importmap.js` inserts: a linked build's (names only), an [`--import-map`](./import-maps) build's, `sail serve`'s, `sail dev`'s | The import map script                                 |
| React Fast Refresh's preamble (an inline module script) that `sail dev`'s `importmap.js` adds                                                                        | `sail dev`                                            |
| The `<style>` each built app adds for its CSS                                                                                                                        | The navigator's code (every build)                    |
| The `<link rel="modulepreload">` an island adds for a `runtime` app's `cargo-data.js`                                                                                | `mariner-island.js`                                   |
| The scripts a [preview page](./preview) adds to a `mariner.host.html` with the meta tag, and the panel's `<style>`                                                   | `sail dev`, `sail serve --preview`                    |
| The `<style>` in the [overlay](./dev-server#the-dev-overlay)'s shadow root (its module loads with `import()` from `importmap.js`, which the nonce trusts)            | `importmap.js` (`sail dev`, a build with `--overlay`) |

Nothing else is inline: the island runtime, the navigators and their chunks are modules loaded by URL.

### Trusted Types

A page can also require [Trusted Types](https://developer.mozilla.org/docs/Web/API/Trusted_Types_API) for scripts, so that no string reaches a script sink (`innerHTML`, a script's text, a script's `src`) without a policy:

```http
Content-Security-Policy: script-src 'nonce-{random}' 'strict-dynamic'; style-src 'nonce-{random}'; object-src 'none'; base-uri 'none'; require-trusted-types-for 'script'; trusted-types mariner
```

Mariner's scripts write script text in two places: the import map every `importmap.js` inserts, and the module of React's refresh runtimes that `sail dev`'s adds. Both go through one policy named **`mariner`**, which passes the text on as it is (Mariner wrote it). Allow it with `trusted-types mariner`.

- **Two `importmap.js` on one page** (say a build's and another build's) create the policy twice: add `'allow-duplicates'`.
- **When the browser refuses the policy**, the script warns (`Mariner: no Trusted Types policy "mariner"`) and sets the text anyway. The browser then blocks the map, unless the page's own default policy takes it.

Nothing else of Mariner's reaches a sink:

| Script                                                                         | Under Trusted Types                                                                                  |
| ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| `importmap.js` (names-only, `--import-map`, `sail serve`'s, `sail dev`'s)      | The map's text through the `mariner` policy                                                          |
| `sail dev`'s React refresh module                                              | Its text through the `mariner` policy                                                                |
| `mariner-island.js`                                                            | No sink: elements built with the DOM, navigators imported with `import()`, props read, never written |
| The [overlay](./dev-server#the-dev-overlay) and the [preview panel](./preview) | No sink: built with the DOM (no HTML strings); the overlay's module loads with `import()`            |
| The apps' CSS (`<style>`)                                                      | Not a script sink                                                                                    |

The apps are another matter: a framework that writes HTML strings needs a policy of its own.

- **Vue** creates one named `vue`, for the static parts of templates it inserts as HTML. A page with a Vue app allows `trusted-types mariner vue`.
- **React and Preact** write no HTML unless an app uses `dangerouslySetInnerHTML`. Their [`MarinerIsland`](./islands#islands-inside-an-app) writes its fallback as text in the browser.
- **A plain JavaScript app** that mounts with `innerHTML` ([`islandHtml`](./islands#plain-javascript-islandhtml)'s string too) needs a policy of its own.

A page that changes the text of a props script ([`props-from`](./islands#from-a-script-elsewhere-props-from)) under Trusted Types changes its text node (`script.firstChild.data = json`) or uses a policy of its own: a script's `textContent` takes only a `TrustedScript`.

### Without `'strict-dynamic'`

A policy that lists hosts instead (`script-src 'nonce-…' https://mfe.example.com`) works too: allow the origin the apps are served from, for the modules, and keep the nonce for the inline scripts (`importmap.js`'s map, the host page's own module). `style-src` needs the nonce either way.

### es-module-shims

A page that runs [es-module-shims](./import-maps#es-module-shims) gives its tag the nonce too. In shim mode `importmap.js` inserts an `importmap-shim` with the nonce. es-module-shims takes the nonce for the scripts it adds from `esmsInitOptions.nonce`, or from the first `script[nonce]` on the page.

### What Is Tested

The [E2E tests](https://github.com/Xenossolitarius/mariner/blob/main/packages/mariner/e2e/csp.e2e.ts) run these in Chromium under this policy, with no violation:

- A linked build, an `--import-map` build, islands and `sail dev`
- The same without the meta tag and with `require-trusted-types-for 'script'` (the island runtime imported from a page module, `window.__MARINER__.nonce`, the dev overlay)
- The preview pages, under Trusted Types (`preview.e2e.ts`), and the dev overlay (`dev-overlay.e2e.ts`)
- es-module-shims in shim mode (`es-module-shims.e2e.ts`)
