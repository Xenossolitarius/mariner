# Import Maps

An **import map** gives names to URLs. With Mariner's on your page, your own scripts can import an app by its name and leave the address to the map. It is optional: built apps never need one, and neither does the [`<mariner-island>`](./islands) tag.

<Diagram label="Your page imports navigator:catalog. The import map, loaded from importmap.js, says which file that is: catalog/navigator.js on the server the apps are on.">
  <Flow>
    <Box title="Your script" note="imports navigator:catalog" />
    <Arrow />
    <Box kind="mariner" title="importmap.js" note="knows where it is" />
    <Arrow />
    <Box kind="catalog" title="catalog" note="its navigator.js" />
  </Flow>
</Diagram>

Every build writes one, `importmap.js`. Load it before any module script:

```html
<script src="https://mfe.example.com/importmap.js"></script>
<script type="module">
  import { navigator } from 'navigator:app1'
  navigator.mount('#app1')
</script>
```

## Adding It to a Page

`importmap.js` is a classic script, so write no `type="module"` on it, and put it before the first module script. Nothing else is needed: it adds the map to the page.

Names and URLs work side by side. With the map, `import('navigator:shared')` and `import('/shared/navigator.js')` give the same module, and pages without the map keep working against the same deployment.

::: tip If the page has an import map of its own
Older browsers accept only one import map per page, and it must come before the first module script. Merge Mariner's entries into yours on the server: an `--import-map` build has them as JSON, in `importmap.json`.
:::

## In Development

`sail dev` answers the same address, with the apps that are running. So your page keeps one tag, in development and against a build, with another host:

```html
<script src="http://localhost:3000/importmap.js"></script>
<script type="module">
  import { navigator } from 'navigator:app1'
  navigator.mount('#app1')
</script>
```

In development the tag does more: React apps need it for hot updates, and it makes the [overlay](./dev-server#the-dev-overlay) available. See [The Dev Import Map](./dev-server#the-dev-import-map).

## A Map of Every File: `--import-map`

By default a build needs no map: each app's code names the files it uses, by their hashed names ([the link step](./building#navigator-js-and-the-link-step)). The map above only adds the apps' names.

`sail build --import-map` builds the other way:

```bash
sail build --all --import-map
```

The apps then import stable addresses, and the map says which file each of them is right now. Pick it when you want one of these:

- **A new build of a shared package reaches every app** on the next page load, with nothing to link again.
- **The browser checks every file**: the map has a checksum for each module (its integrity), and a changed file is refused.
- **The map decides which build a page runs**, the shared packages included.

[Pointers](#pointers) and [With the Map](#with-the-map) show what it writes. Without the map on the page the apps still work, with one request more per address.

## Serving From Another Origin

The map of an `--import-map` build has URLs without a host (`/app1/...`), so it works only on pages served from the same origin as the files. When the files are on a CDN, say where:

```bash
sail build --all --import-map --public-url https://cdn.example.com
```

Every URL in the map becomes absolute (`https://cdn.example.com/app1/navigator.js`), and so do the asset URLs in the apps' CSS. `--public-url` is an origin only. Put a path in `--rootBase`:

```bash
# Files served from https://cdn.example.com/mfe/app1/navigator.js
sail build --all --import-map --rootBase mfe --public-url https://cdn.example.com
```

A default build's map needs none of this: it takes its URLs from the script's own address.

## Advanced

### Pointers

With `--import-map`, every navigator is built as two files:

```
dist/app1/
  navigator.js            # pointer: export * from "./navigator-YLv4Hknz.js"
  navigator-YLv4Hknz.js   # the code, named after its content hash
```

A host page imports the stable URL, as with a linked build:

```html
<script type="module">
  import { navigator } from 'https://mfe.example.com/app1/navigator.js'
  navigator.mount('#app1')
</script>
```

Apps import each other and shared packages by their pointers too: `/shared/navigator.js`, and `/_shared/vue@3/index.js`, which re-exports `index-muxI2Ppv.js`.

A pointer is a one-line file, revalidated on every load (`Cache-Control: no-cache`). The hashed module never changes and is cached for good. So deploying a new build changes only pointers: pages pick up the new version on their next load, with no change to the host page, and a new build of a shared package reaches every app the same way. Without the map, a page pays one request per pointer on its way.

### With the Map

`sail build --import-map` also writes the map into `dist/{rootBase}/`:

- `importmap.json`: the map itself
- `importmap.js`: a script that adds the map to the page it runs in

The map points every stable URL straight at its hashed module, adds a `navigator:<name>` name for each app, and gives the integrity of every module:

```json
{
  "imports": {
    "/_shared/vue@3/index.js": "/_shared/vue@3/index-muxI2Ppv.js",
    "/app1/navigator.js": "/app1/navigator-YLv4Hknz.js",
    "navigator:app1": "/app1/navigator-YLv4Hknz.js"
  },
  "integrity": {
    "/_shared/vue@3/index-muxI2Ppv.js": "sha384-…",
    "/app1/navigator-YLv4Hknz.js": "sha384-…"
  }
}
```

A page with the map gets:

- **One request less per module**: no pointer is fetched, imports go straight to the hashed files
- **Pinned versions**: the map, not the pointers, decides which build the page runs. [`sail serve`](./releases#how-a-choice-is-applied) answers the map per request: a [canary or an override](./releases) is a different map for some browsers, and `sail rollback` changes the map everyone gets
- **Integrity**: the browser refuses a module whose content does not match the map
- **Names**: `navigator:app1` instead of a URL, and `mariner-fe/lighthouse`, [Lighthouse](./lighthouse#on-the-host-page)'s core (`"mariner-fe/lighthouse": "/_shared/mariner-fe@4/lighthouse-[hash].js"`, with its integrity), when an app of the dir uses it

Your server can read `importmap.json` and inline it, which saves a request:

```html
<script type="importmap">
  { "imports": { ... }, "integrity": { ... } }
</script>
```

### The Names-Only Map of a Linked Build

A linked build (the default) writes `importmap.js` as a **names-only** map, and no `importmap.json`. It has:

- `navigator:<app>` for each app, pointing at its `navigator.js`
- `mariner-fe/lighthouse`, pointing at the pinned `_shared/mariner-fe@4/lighthouse-[hash].js` when an app uses [Lighthouse](./lighthouse#on-the-host-page)
- No pointers and no integrity, since the linked code names its hashed modules itself

Its URLs are built from the script's own `src`, so it works on a page of any origin. `sail dev`'s map is of the same kind: names only, as dev URLs have no hashes to map and no integrity.

Both kinds of `importmap.js` have these in common:

- Built with `--overrides`, they also carry each app's [releases](./releases), for `?mariner=app1@pr-123` overrides on the host page (off by default).
- `sail serve` answers them per request, with the releases a canary or an override chose.
- They insert the map with the page's [CSP nonce](./csp), through the [Trusted Types](./csp#trusted-types) policy `mariner`.
- They note the beacons the apps define (their literal `initial` values and action names, as `window.__MARINER__.lighthouse`), so a beacon read [before its app has loaded](./lighthouse#before-the-definition) has its value. A build reads them from the manifests, `sail dev` from the running apps' sources.

`sail dev`'s also maps `mariner-fe/lighthouse` to the dev server's development build of the core (`/_shared/mariner-fe@4/lighthouse.js`), so a host page module imports the page's store by name. When a React app runs, it adds React Fast Refresh's preamble.

The kinds are told apart by the first line, `// mariner-import-map: names-only`. `sail link` and `sail build` replace a full map left in a linked dir with the names-only one (the build warns). `sail map` refuses a linked dir. `sail doctor` flags a full map in a linked dir, and a names-only map that no longer names every app.

#### What the Map Tells the Page

Every `importmap.js` (a build's, `sail serve`'s, `sail dev`'s) keeps what it knows on `window.__MARINER__` (the `MarinerPage` type of `mariner-fe/navigator`), adding to an object the page may have put there first:

| Field      | What                                                                                                                                                                                                             |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `releases` | The release each app runs (a build's map: the live ones; `sail serve`'s: the request's), which the adapters and islands put in their errors and measures                                                         |
| `cargo`    | Each app's [cargo mode](./cargo#cargo-modes), for the island's preload of a `runtime` app's `cargo-data.js` (a build's map)                                                                                      |
| `island`   | The [island runtime](./islands#the-stable-name-or-the-hashed-one): `{ url, integrity, version }`, the content-hashed `mariner-island-[hash].js` next to the map (`sail dev`: its readable runtime, no integrity) |
| `nonce`    | Not set by Mariner: the page's own, read by Mariner's scripts when the page has no `<meta property="csp-nonce">` ([CSP](./csp#where-mariner-finds-the-nonce))                                                    |
| `dev`      | What the [overlay](./dev-server#the-dev-overlay) records: `sail dev`'s map, and a build's with `--overlay`                                                                                                       |

A build with [`--overlay`](./building#the-overlay-on-a-build) has a map that opens the overlay (its second or third line is `// mariner-overlay: on`). Without it, the map has no overlay at all.

### `sail map`

`sail build --import-map` writes the map for everything in `dist/{rootBase}/` once the build is done. When apps are built separately (one CI job per app, each with `--import-map`, their outputs merged into one directory), write the map again from the merged directory:

```bash
sail map --dist dist --rootBase mfe --public-url https://cdn.example.com
```

1. It indexes `_shared/` again from each package's `mariner-package.json` (merging overwrote `_shared/mariner-shared.json`), and the [release](./releases) index from the records in `_releases/`.
2. It composes the map from each app's `mariner-manifest.json` and the index.
3. It leaves the directory with the [`<mariner-island>`](./islands) runtime, as a build does: the newest of the ones the merged builds brought and the running `mariner-fe`'s ([Versions](./islands#versions)), with its record, which the map names.

It fails (exit code 1) and writes nothing when an app imports a navigator or a shared package the directory does not have. It warns, and still writes the map, when an app's declared range does not accept the shared version (see [Version Checks](./shared-dependencies#version-checks)).

`--overlay`/`--no-overlay` turn the [overlay](./building#the-overlay-on-a-build) on or off. Without either, the map keeps what it had, as with `--overrides`.

`sail map` refuses a linked directory (one `sail build` wrote without `--import-map`): its code imports the hashed modules itself, so a full map would change nothing it loads. Build with `--import-map` for the map, or link a merged linked directory with [`sail link`](./building#sail-link), which writes its names-only `importmap.js` again.

### Caching

Serve `importmap.json` and `importmap.js` with `no-cache`, like the pointers: they change with every deployment. [`sail serve`](./serve-mode#caching) does this, with `Vary: Origin, Cookie, Mariner-Release` (its answer depends on a canary's side and on overrides). Every hashed file the map points to can be cached forever.

[Cargo](./cargo#cargo-modes) data is not in the map:

- `cargo-data.js` (`runtime` cargo) is data for one request, fetched by URL every time. A build's map tells the page each app's cargo mode (`window.__MARINER__.cargo`), which `<mariner-island>` reads to preload it.
- An app with `inline` cargo keeps its code at `navigator.js` (no pointer, no hashed entry). The map names `navigator.js` for `navigator:{app}`, with no integrity, as `sail serve` fills its data in per request.

### es-module-shims

[es-module-shims](https://github.com/guybedford/es-module-shims) brings import maps (and the map's `integrity`) to browsers that lack them. Whether a page needs it depends on what it takes from the map:

- **A linked build needs nothing.** Its `navigator.js` and every module it imports are plain URLs, and [islands](./islands) import `navigator.js` by URL too. Only host page code that imports `navigator:app1` needs the names-only map, and with it a browser that reads import maps.
- **An `--import-map` build works without the map**, by its pointers. The map adds names, pinned versions and integrity, and only where the browser reads it.

It runs in one of two modes, decided when it starts.

#### Polyfill Mode

The default: add it after `importmap.js`, as its README advises, `async`:

```html
<script src="https://mfe.example.com/importmap.js"></script>
<script async src="https://ga.jspm.io/npm:es-module-shims@2.8.4/dist/es-module-shims.js"></script>
<script type="module">
  import { navigator } from 'navigator:app1'
  navigator.mount('#app1')
</script>
```

The page keeps its `<script type="importmap">` and its `type="module"` scripts. A browser that supports import maps runs them itself and es-module-shims does nothing; one without them gets the map from es-module-shims. es-module-shims does not detect whether a browser checks the map's `integrity`. On a browser that reads import maps but not their `integrity` key (Safari before 18, for one), the modules load **unchecked**: the README's words are that integrity "can only be validated when in shim mode or when the polyfill is definitely engaging".

#### Shim Mode

For integrity on every browser, or for a page that already uses es-module-shims this way, set its options before `importmap.js`:

```html
<script>
  window.esmsInitOptions = { shimMode: true }
</script>
<script src="https://mfe.example.com/importmap.js"></script>
<script async src="https://ga.jspm.io/npm:es-module-shims@2.8.4/dist/es-module-shims.js"></script>
<script type="module-shim">
  import { navigator } from 'navigator:app1'
  navigator.mount('#app1')
</script>
```

In shim mode es-module-shims reads only `importmap-shim` scripts and loads only `module-shim` scripts and `importShim()` calls. Every `importmap.js` (a build's, the names-only one and `sail dev`'s) inserts its map as an `importmap-shim` when `esmsInitOptions.shimMode` is set, or when the page already has a `module-shim` or `importmap-shim` script; on any other page it inserts a plain `importmap`. It never inserts an `importmap-shim` on its own initiative: one on the page would switch es-module-shims into shim mode.

What shim mode changes:

- **Integrity**: es-module-shims fetches every module the map lists with the map's `integrity`, so the browser refuses one whose bytes changed, also where native import maps do not check it.
- **Only shimmed code sees the map.** The browser has no native map: a `type="module"` script that imports `navigator:app1` fails, and [islands](./islands), which import natively, load `navigator.js` by URL (through the pointers of an `--import-map` build), without the map's integrity.

The E2E tests run es-module-shims 2.8.4 in Chromium in both modes: shim mode against an `--import-map` build (names and a tampered module refused) and against the names-only map of a linked build, and polyfill mode keeping the native map. They show what Mariner's scripts do. They do not show which browsers need the shim.

#### With a Content Security Policy

An import map is inline code, so under a strict policy it needs the page's nonce. `importmap.js` gives the map it inserts the nonce of `<meta property="csp-nonce">` (see [CSP](./csp)), as an `importmap` or an `importmap-shim`. es-module-shims loads the modules it rewrites from `blob:` URLs, and gives the scripts it inserts the nonce of `esmsInitOptions.nonce`, or else of the first `script[nonce]` on the page; its README names `blob:` in `script-src` as the other way. Give the es-module-shims tag the nonce too, like every other tag.

The E2E tests run shim mode under `script-src 'nonce-…' 'strict-dynamic'; style-src 'nonce-…'` in Chromium with no violation. They do not run es-module-shims under [Trusted Types](./csp#trusted-types), where `importmap.js` inserts its map through the `mariner` policy.

#### Safari and Integrity

Safari checks an import map's `integrity` since Safari 18. With the [`Integrity-Policy`](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Integrity-Policy) header (Safari 26), the two do not work together: [WebKit bug 326340](https://bugs.webkit.org/show_bug.cgi?id=326340), "importmap integrity key is broken in Safari", reports that a page sending `Integrity-Policy: blocked-destinations=(script)` refuses modules the map gives an integrity for. Checked on 2026-12-06, the bug is still NEW (confirmed in Safari Technology Preview 253), and no Safari or Technology Preview release notes name a fix.

The opt-in browsers run of the E2E suite (`pnpm test:e2e:browsers`) reproduces it with Playwright's WebKit (27.2): under the header, a module whose integrity only the map gives is refused, as in Safari, while Chromium and Firefox load it. Playwright's WebKit is a build of WebKit, not Safari, so treat this as a sign, not a test of Safari itself.

Until the bug is fixed:

- The map's `integrity` without the header works in Safari 18 and later: a changed module is refused, as in other browsers (the opt-in run checks it in WebKit too).
- Do not send `Integrity-Policy` for scripts to Safari. Elsewhere it fits only an `--import-map` build with its map on the page: the header refuses every script without an integrity, so `importmap.js` (and every other tag) needs `integrity` and `crossorigin` attributes, and the modules get theirs from the map. A linked build's modules have no integrity anywhere, so under the header every browser refuses them.
