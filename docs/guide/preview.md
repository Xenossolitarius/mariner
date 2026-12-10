# Preview Pages

`sail dev` answers a page for every app it runs: the app as an [island](./islands), on a page of its own, with a panel to change its props, add and remove instances, read its cargo and see what failed. No host page to write, and nothing written to disk: the pages are made per request.

```
http://localhost:3000/_preview/app1        one app
http://localhost:3000/_preview/app1,app3   several apps, in that order
http://localhost:3000/_preview/@all        every app with a navigator to mount
```

`/_preview` and `/_preview?apps=app1,app3` open the same pages (the address moves to `/_preview/@all` and `/_preview/app1,app3`).

The [dev index page](./dev-server#dev-index-page) links each app's preview, and all of them together. The [ready box](./dev-server#the-dev-console) lists the path (`_preview   /_preview/{app}`).

## The Page

A preview page is what a host page with islands is, plus the panel. At the top of its `<head>`, in this order:

```html
<script src="/importmap.js"></script>
<script type="module" src="/_preview/@panel.js"></script>
<script type="module" src="/mariner-island.js"></script>
```

1. The [dev import map](./dev-server#the-dev-import-map) (`navigator:` names, and React Fast Refresh's preamble when a React app runs): a classic script, before any module
2. The panel: before the island runtime, so it hears an island that fails as it starts
3. The [island runtime](./islands#the-runtime)

Then each app is a `<mariner-island name="app1">` with a "Loading app1…" fallback, as a backend template would write it. Without a [host template](#the-host-template), the islands are in a `<main>` of an otherwise empty page; the page's only CSS is for its own elements, so an app's CSS shows as it is.

The page of every app (`/_preview/@all`) leaves out the apps whose navigator module exports no `navigator` (a library of shared code, such as the playground's `shared`): there is nothing to mount. Each still has its page by name. A name no app has is a 404 that links the apps there are.

## The Panel

The panel sits in a corner of the page, in a shadow root: the page's CSS does not reach it, and its CSS does not reach the apps. `–` collapses it (for the browser tab's session).

For each app on the page:

| Control          | What it does                                                                                                                                                                            |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Props            | A JSON editor per instance. **Apply props** sets the island's `props`: the app's `update(props)` runs, and the app keeps its state. Text that is not a JSON object is said, not applied |
| Unmount, Remount | Takes the island out of the page (the app's `unmount` runs) and puts it back where it was (a fresh mount)                                                                               |
| Add instance     | Another island of the app after the last one, with its props: a second instance, with its own state                                                                                     |
| Cargo            | The app's last [cargo](./cargo) run: when it ran, how long it took, the data or the error. Read without running the cargo again; **Refresh** reads it again                             |
| Times            | Per instance, under its props: the last `import`, `mount`, `update` and `unmount`, in milliseconds (`import 12.4 ms · mount 3.1 ms`), as the island and the adapters measured them      |

Each instance shows its state (`loading`, `mounted`, `unmounted`, or the phase that failed; with [server rendering](#server-rendering), `server-rendered in 4 ms`, then `hydrated · server 4 ms`).

The times are the [performance measures](./navigators#performance-measures) (`mariner:{app}:{phase}`) whose detail names the instance's island by its `id`: the island measures the navigator's import, the adapters (`mariner-fe/navigator/vue`, `/react`) the mount, each update and the unmount. A navigator written by hand measures nothing, so only its `import` shows. Each phase shows its last measure: after **Apply props** the `update`, after **Unmount** the `unmount`, after **Remount** a new `mount`. The errors list collects every `mariner-island:error` on the page and the page's uncaught errors and rejections, with a count in the panel's header; **Clear** empties it. The links at the bottom open the other apps' previews.

On a page of your own (a host page loading `sail dev`'s `importmap.js`) the [dev overlay](./dev-server#the-dev-overlay) shows the same about the apps on it, read-only, with the performance measures.

In `sail dev` the cargo runs on every page load, so the panel shows the run of this load. `sail serve --preview` shows the last run of a `runtime` or `inline` app's cargo (with its [mode](./cargo#cargo-modes)), or says a `build` app's cargo is in its `navigator.js` since the build.

## The Host Template

A preview on a blank page shows an app alone. To see it on the real site (its header, its fonts, its global CSS), and to see CSS leak between the site and the apps, put a `mariner.host.html` in the directory `sail` runs from (next to `fleet.config.json`):

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Shop</title>
    <link rel="stylesheet" href="host/site.css" />
    <script type="module" src="host/menu.js"></script>
  </head>
  <body>
    <header class="site-header">…</header>
    <main>
      <!-- mariner -->
    </main>
    <footer>…</footer>
  </body>
</html>
```

| What                                  | Where it goes                                                      |
| ------------------------------------- | ------------------------------------------------------------------ |
| `importmap.js`, panel, island runtime | Right after `<head>`, before the template's own scripts and styles |
| The islands                           | In place of `<!-- mariner -->`                                     |
| The panel                             | Before `</body>`                                                   |

A template without the placeholder works too: the islands go at the end of `<body>`, and the dev console warns once (per version of the file) that the placeholder is missing. `sail doctor` says whether there is a template and whether it has one.

The template's relative URLs (`src`, `href` and `poster` of tags that load something) point into its folder: `host/site.css` is served at `/_preview/@host/host/site.css`. What a stylesheet loads by a relative `url()` (images, fonts) resolves there too. Absolute and root-relative URLs, links (`<a href>`), inline scripts and styles are left as they are.

The folder is the workspace, so only some of it is served: styles, images, fonts and media, and any other file (a script, a JSON file) only when the template names it. Never a dot file or folder (`.env`, `.git`), `node_modules`, source code, or a path out of the folder.

The template is read on every request. When it changes, or a file it loaded changes, every open preview reloads (an `EventSource` at `/_preview/@events`).

One template for the workspace, not one per app: a page shows several apps at once, and `sail serve --preview` reads only the build, never an app's config.

## Routes

Each preview page is a [page base](./helm#the-page-base) for [Helm](./helm), the page router: its apps' routes match the path below the page's own. `/_preview/catalog,orders/catalog/compass` shows the catalog's page at `/catalog/compass`; a link to `orders:order` goes to `/_preview/catalog,orders/orders/1`, where the orders island renders it, and a reload keeps it. So a preview can open at any page of its apps, and the browser's back and forward move between them. The panel sets the base (`window.__MARINER__.helm.base`) before the island runtime starts.

## Against a Build

`sail serve --preview` serves the same pages for a build:

```bash
sail build --all
sail serve --preview
# http://localhost:3000/_preview/@all
```

The islands load the built navigators, with the same template (`mariner.host.html` in the directory `sail serve` runs from) and the same panel. The page loads the build's `importmap.js` first (a linked build's names-only map, or an [`--import-map`](./import-maps) build's), and shows the same times as in `sail dev`. Built React apps need no preamble.

`--preview` is off by default: `sail serve` is a production server, and its preview pages and the template's folder are for you, not for the site's visitors. An app named `_preview` keeps its URLs: then `sail serve` serves no previews (and `sail doctor` fails the name).

## URLs

Everything is under `/{rootBase}/_preview` (`/mfe/_preview/app1` with `--rootBase mfe`):

| URL                       | What                                                             |
| ------------------------- | ---------------------------------------------------------------- |
| `/_preview/{app}`         | One app                                                          |
| `/_preview/{app},{app}`   | These apps, in that order                                        |
| `/_preview/@all`          | Every app with a navigator to mount                              |
| `/_preview/{apps}/{path}` | The same page, its apps' routes at `/{path}` ([Routes](#routes)) |
| `/_preview`               | Every app, or `?apps=app1,app3`: moved to the forms above        |
| `/_preview/@panel.js`     | The panel's module                                               |
| `/_preview/@events`       | Server-sent events: `reload` when the host template changes      |
| `/_preview/@host/{path}`  | A file of the host template's folder                             |
| `/_preview/@cargo/{app}`  | The app's last cargo run, as JSON                                |

The preview's own URLs start with `@`, and a page of several apps names them with `,`: no app name has either. `_preview` is a name Mariner keeps, as it keeps `_shared` and `_fleet`: in `sail dev` an app named `_preview` keeps its URLs and hides the previews, and `sail doctor` fails an app named after any of them.

## Server Rendering

In `sail dev` and `sail serve --preview`, the islands of apps with [`ssr: true`](./server-rendering) (experimental) are rendered on the server: the page arrives with each island holding the app's HTML (`<mariner-island ssr>`), its CSS linked and its cargo embedded in the head, and the island hydrates it. Other apps mount in the browser as before. In `sail dev` the CSS links are the CSS modules on the apps' Vite servers (marked `data-mariner-dev`), removed once the app mounted so CSS HMR stays Vite's; a build's CSS file links (`sail serve --preview`) stay.

| On the page           | What                                                                                                                                                                                                                                                                         |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `?ssr=0`, `?ssr=1`    | Off or on for this page, whatever `sail dev` was started with (`--no-ssr`, `SAIL_SSR=0`: off; always on in `sail serve --preview`)                                                                                                                                           |
| `?instances=2`        | Two islands of each app (up to 8), rendered in one page view with one cargo run per app                                                                                                                                                                                      |
| The panel's toggle    | Reloads the page with server rendering the other way                                                                                                                                                                                                                         |
| Each instance's state | `server-rendered in 4 ms`, then `hydrated · server 4 ms`, or `mounted` (in the browser); a kept render ([`ssr: { cache }`](./server-rendering#caching-per-microfrontend), `sail serve --preview`) `server-rendered in 1 ms (kept)`                                           |
| Times                 | `hydrate` in place of `mount` for server HTML                                                                                                                                                                                                                                |
| Errors                | A server render's failure (the island fell back to rendering in the browser), and each hydration mismatch, labelled `hydration mismatch`; in `sail dev`, an app with `ssr: { cache }` whose island rendered other HTML or state for the same inputs, labelled `server cache` |

A render that fails or takes longer than 5 seconds leaves the island's "Loading…" fallback, so the app mounts in the browser; the error list says why. See [Server Rendering: In the dev preview pages](./server-rendering#in-the-dev-preview-pages) for how the render runs.

`sail serve --preview` renders a build's previews with the build's server modules (`{app}/server-[hash].mjs`), through the [render service](./server-rendering#the-render-service-over-http) that `sail serve --render` answers over HTTP; `--preview` needs no `--render`. A preview page is a page view as a backend's would be: the page's request (its cookies, the `Mariner-Release` header with `--overrides`) chooses each app's release, each island's `src` is that release's module (an `inline` app's with `?mariner_cargo=page`, so the browser runs no second cargo), and a canary's seed drawn for the page comes back as its `Set-Cookie`. The head links each app's CSS file and embeds its cargo; the panel shows the cargo run the render made. A render takes at most 3 seconds (`--render-timeout` with `--render`), and `--render-origin` with `--render` puts the islands' URLs on that origin.
