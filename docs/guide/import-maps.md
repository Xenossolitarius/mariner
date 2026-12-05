# Import Maps

Built microfrontends never need an import map. Host pages and apps import navigators and [shared dependencies](./shared-dependencies) by URL, and that keeps working with or without one. The import map `sail build` writes is an optional layer on top: add it to a page when you want what it gives.

## Without a Map

Every navigator is built as two files:

```
dist/app1/
  navigator.js            # pointer: export * from "./navigator-YLv4Hknz.js"
  navigator-YLv4Hknz.js   # the code, named after its content hash
```

A host page imports the stable URL:

```html
<script type="module">
  import { navigator } from 'https://mfe.example.com/app1/navigator.js'
  navigator.mount('#app1')
</script>
```

Apps import each other and shared packages the same way (`/shared/navigator.js`, `/_shared/vue@3/index.js`). The pointer is a one-line file, revalidated on every load (`Cache-Control: no-cache`). The hashed module never changes and is cached for good. Deploying a new build changes only the pointer, so pages pick up the new version on their next load, with no change to the host page.

## With the Map

`sail build` also writes the map into `dist/{rootBase}/`:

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
- **Pinned versions**: the map, not the pointers, decides which build the page runs. Serving an older map rolls the page back; serving a different map to some users is a canary
- **Integrity**: the browser refuses a module whose content does not match the map
- **Names**: host page code can import `navigator:app1` instead of a URL

### Adding It to a Page

Load `importmap.js` with a classic (not module) script, before any module script:

```html
<script src="/importmap.js"></script>
<script type="module">
  import { navigator } from 'navigator:app1'
  navigator.mount('#app1')
</script>
```

Or have your server read `importmap.json` and inline it, which saves a request:

```html
<script type="importmap">
  { "imports": { ... }, "integrity": { ... } }
</script>
```

If the page has an import map of its own, merge Mariner's entries into it on the server: older browsers accept only one import map per page, and it must come before the first module script.

### Mixing

A page can use names and URLs side by side: with the map, `import('navigator:shared')` and `import('/shared/navigator.js')` give the same module. Pages without the map keep working against the same deployment.

## Serving From Another Origin

By default the map's URLs are root-relative (`/app1/...`), so the map only works on pages served from the same origin as the files. When the files are on a CDN, give its origin:

```bash
sail build --all --public-url https://cdn.example.com
```

Every URL in the map becomes absolute (`https://cdn.example.com/app1/navigator.js`), and so do the asset URLs in the apps' CSS. `--public-url` is an origin only: put a path in `--rootBase`:

```bash
# Files served from https://cdn.example.com/mfe/app1/navigator.js
sail build --all --rootBase mfe --public-url https://cdn.example.com
```

## `sail map`

`sail build` writes the map for everything in `dist/{rootBase}/` once the build is done. When apps are built separately (one CI job per app, their outputs merged into one directory), write the map again from the merged directory:

```bash
sail map --dist dist --rootBase mfe --public-url https://cdn.example.com
```

`sail map` first indexes `_shared/` again from each package's `mariner-package.json` (merging overwrote `_shared/mariner-shared.json`), then composes the map from each app's `mariner-manifest.json` and the index. It fails (exit code 1) and writes nothing when an app imports a navigator or a shared package the directory does not have. It warns, and still writes the map, when an app's declared range does not accept the shared version (see [Version Checks](./shared-dependencies#version-checks)).

## Caching

Serve `importmap.json` and `importmap.js` with `no-cache`, like the pointers: they change with every deployment. [`sail serve`](./serve-mode#caching) does this. Every hashed file the map points to can be cached forever.

::: tip
SSR cargo is not in the map: `cargo-data.js` is data for one request, fetched by URL every time. See [Serve Mode](./serve-mode).
:::
