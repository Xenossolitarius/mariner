# Preview Pages

While `sail dev` runs, every app has a page of its own. Open it to work on the app alone, without your site around it. A panel beside the app changes its props and shows what goes wrong.

<Diagram label="The preview page of the catalog at localhost:3000/_preview/catalog. It holds the running catalog app and, beside it, Mariner’s panel with props, instances, times and errors.">
  <PageSketch url="localhost:3000/_preview/catalog">
    <div class="m-row">
      <Box kind="catalog" title="catalog" note="your app, running" />
      <Box kind="mariner" title="The panel" note="props, instances, times, errors" />
    </div>
  </PageSketch>
</Diagram>

There is nothing to write and no file to keep. The apps you name in the URL are on the page:

```
http://localhost:3000/_preview/catalog          one app
http://localhost:3000/_preview/catalog,orders   both, in that order
http://localhost:3000/_preview/@all             every app
```

The [dev index page](./dev-server#dev-index-page), `http://localhost:3000/`, links them all.

## The Panel

The panel sits in a corner of the page. `–` collapses it. For each app on the page it has:

| Control          | What it does                                                                                                                                                                      |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Props            | The props as JSON, for each instance. **Apply props** gives them to the app, which keeps its state. Text that is not a JSON object is refused, with a message                     |
| Unmount, Remount | Takes the app off the page, and puts it back where it was, as a fresh start                                                                                                       |
| Add instance     | One more of the same app after the last one, with the same props and a state of its own                                                                                           |
| Cargo            | What the app's [cargo](./cargo) (its data from the server) returned last: the data or the error, when it ran and how long it took. **Refresh** reads it again, without running it |
| Times            | How long the app's last `import`, `mount`, `update` and `unmount` took, for each instance: `import 12.4 ms · mount 3.1 ms`                                                        |

Each instance also says where it is: `loading`, `mounted`, `unmounted`, or the step that failed.

The **errors** list has every island that failed and every uncaught error on the page. The panel's header counts them, and **Clear** empties the list. The links at the bottom open the other apps' previews.

On a page of your own, the [dev overlay](./dev-server#the-dev-overlay) shows the same about the apps there, without the controls.

## The Host Template

A blank page shows the app alone. To see it inside your real site, with its header, fonts and global CSS, put a `mariner.host.html` in the folder you run `sail` from, next to the fleet config:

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

The apps go where `<!-- mariner -->` is, in every preview. This also shows you when the site's CSS changes an app, or an app's CSS the site.

Save the template, or a file it loads, and every open preview follows. What it may load from its folder, and the rest of the fine print: [Template Details](#template-details).

## Routes

The apps' routes work below the preview's own URL. `/_preview/catalog,orders/catalog/compass` shows the catalog at its `/catalog/compass`, and a link to an order goes to `/_preview/catalog,orders/orders/1`, where the orders app renders it. You can open a preview at any page of its apps, reload it, and use the browser's back and forward.

This is for apps that use [Helm](./helm), Mariner's router for the whole page. The preview page is its [page base](./helm#the-page-base).

## Against a Build

`sail serve --preview` serves the same pages for a build, with the same template and panel:

```bash
sail build --all
sail serve --preview
# http://localhost:3000/_preview/@all
```

The flag is off by default. `sail serve` is a production server, and the previews, with the template's folder, are for you and not for the site's visitors.

## Advanced

### Template Details

| What                                  | Where it goes                                                      |
| ------------------------------------- | ------------------------------------------------------------------ |
| `importmap.js`, panel, island runtime | Right after `<head>`, before the template's own scripts and styles |
| The islands                           | In place of `<!-- mariner -->`                                     |
| The panel                             | Before `</body>`                                                   |

**Without the placeholder** the islands go at the end of `<body>`, and the dev console warns once per version of the file. `sail doctor` says whether there is a template and whether it has the placeholder.

**Relative URLs** in the template (`src`, `href` and `poster` of tags that load something) point into its folder: `host/site.css` is served at `/_preview/@host/host/site.css`. What a stylesheet loads by a relative `url()`, such as an image or a font, is found there too. Absolute and root-relative URLs, links (`<a href>`), inline scripts and inline styles are left as they are.

**What is served from that folder.** It is your workspace, so only some of it:

- styles, images, fonts and media
- any other file, such as a script or a JSON file, only when the template names it
- never a dot file or folder (`.env`, `.git`), `node_modules`, source code, or a path out of the folder

**Reloading.** The template is read on every request. When it or a file it loaded changes, the open previews hear it from an `EventSource` at `/_preview/@events` and reload.

There is one template for the workspace, not one per app. A page shows several apps at once, and `sail serve --preview` reads only the build, never an app's config.

### How the Page Is Made

A preview is what your own page with islands would be, plus the panel. Mariner makes it on each request and writes nothing to disk. At the top of its `<head>`, in this order:

```html
<script src="/importmap.js"></script>
<script type="module" src="/_preview/@panel.js"></script>
<script type="module" src="/mariner-island.js"></script>
```

1. The [dev import map](./dev-server#the-dev-import-map), a classic script, so it runs before any module. It has the `navigator:` names, and React Fast Refresh's preamble when a React app runs.
2. The panel, before the island runtime, so it hears an island that fails as it starts. It also sets Helm's page base (`window.__MARINER__.helm.base`) before any app loads.
3. The [island runtime](./islands#the-runtime).

Then each app is a `<mariner-island name="app1">` with a "Loading app1…" fallback, as your backend's template would write it. Without a [host template](#the-host-template) the islands are in the `<main>` of an otherwise empty page, whose only CSS is for its own elements, so an app's CSS shows as it is.

The panel is in a shadow root: the page's CSS does not reach it, and its CSS does not reach the apps. It stays collapsed for the browser tab's session.

`/_preview/@all` leaves out apps whose navigator module exports no `navigator`, such as a library of shared code: there is nothing to mount. Each still has its page by name. A name no app has is a 404 that links the apps there are.

On a build, the page loads the build's own `importmap.js` first: a linked build's map of names, or an [`--import-map` build's](./import-maps). Built React apps need no preamble.

### Times and Cargo

The times are [performance measures](./navigators#performance-measures) (`mariner:{app}:{phase}`) that name the instance's island by its `id`. The island measures the import of the navigator, and the framework's adapter (such as `mariner-fe/navigator/vue`) the mount, each update and the unmount. A navigator you wrote by hand measures nothing, so only its `import` shows. Each phase shows its last measure: after **Apply props** the `update`, after **Unmount** the `unmount`, after **Remount** a new `mount`.

In `sail dev` the cargo runs on every page load, so the panel shows this load's run. `sail serve --preview` shows the last run of an app whose [cargo mode](./cargo#cargo-modes) is `runtime` or `inline`. For `build` it says that the data is in the app's `navigator.js` since the build.

### Server Rendering

When an app has [`ssr: true`](./server-rendering) (experimental), its preview is rendered on the server, in `sail dev` and in `sail serve --preview`. The page arrives with the app's HTML in its island (`<mariner-island ssr>`), and with its CSS and its cargo in the head. The app then takes over that HTML in the browser (it **hydrates** it). Other apps start in the browser as before.

| On the page           | What it does                                                                                                                                          |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `?ssr=0`, `?ssr=1`    | Turns it off or on for this page, whatever `sail dev` was started with (`--no-ssr` or `SAIL_SSR=0` is off; it is always on in `sail serve --preview`) |
| `?instances=2`        | Two islands of each app (up to 8), rendered in one page view, with one cargo run per app                                                              |
| The panel's toggle    | Reloads the page with server rendering the other way                                                                                                  |
| Each instance's state | `server-rendered in 4 ms`, then `hydrated · server 4 ms`. Or `mounted`, when it started in the browser                                                |
| Times                 | `hydrate` in place of `mount`                                                                                                                         |
| Errors                | A render that failed on the server, and each difference between the server's HTML and the browser's, labeled `hydration mismatch`                     |

A render that fails, or takes longer than 5 seconds, leaves the "Loading…" fallback. The app then starts in the browser, and the error list says why. See [In the dev preview pages](./ssr-apps#in-the-dev-preview-pages) for how the render runs.

**Apps that [keep their renders](./ssr-caching)** (`ssr: { cache }`) have two more notes. In `sail dev`, an app whose island rendered other HTML or state for the same inputs is in the errors, labeled `server cache`. In `sail serve --preview`, a render that was kept says so: `server-rendered in 1 ms (kept)`.

**The CSS links** are, in `sail dev`, the CSS modules on the apps' Vite servers (marked `data-mariner-dev`). They are removed once the app has mounted, so hot updates of the CSS stay Vite's. A build's CSS file links stay.

**On a build**, `sail serve --preview` renders with the build's server modules (`{app}/server-[hash].mjs`), through the [render service](./render-service) that `sail serve --render` offers over HTTP. `--preview` does not need `--render`. A preview is a page view as a backend's would be:

- The page's request chooses each app's [release](./releases): its cookies, and the `Mariner-Release` header with `--overrides`. The seed drawn for a canary comes back as the page's `Set-Cookie`.
- Each island's `src` is that release's module. An `inline` app's has `?mariner_cargo=page`, so the browser runs no second cargo.
- The head links each app's CSS file and holds its cargo, and the panel shows the run the render made.
- A render takes at most 3 seconds (`--render-timeout`, with `--render`). `--render-origin`, with `--render`, puts the islands' URLs on that origin.

### URLs

Everything is under `/{rootBase}/_preview` (`/mfe/_preview/app1` with `--rootBase mfe`):

| URL                       | What                                                                          |
| ------------------------- | ----------------------------------------------------------------------------- |
| `/_preview/{app}`         | One app                                                                       |
| `/_preview/{app},{app}`   | These apps, in that order                                                     |
| `/_preview/@all`          | Every app with a navigator to mount                                           |
| `/_preview/{apps}/{path}` | The same page, its apps' routes at `/{path}` ([Routes](#routes))              |
| `/_preview`               | Moves to `/_preview/@all`, or with `?apps=app1,app3` to `/_preview/app1,app3` |
| `/_preview/@panel.js`     | The panel's module                                                            |
| `/_preview/@events`       | Server-sent events: `reload` when the host template changes                   |
| `/_preview/@host/{path}`  | A file of the host template's folder                                          |
| `/_preview/@cargo/{app}`  | The app's last cargo run, as JSON                                             |

No app's name has an `@` or a `,`, so none can be mistaken for these. `_preview` itself is Mariner's, as `_shared` and `_fleet` are, and `sail doctor` fails an app with such a name. An app named `_preview` would keep its URLs and hide the previews, in `sail dev` and in `sail serve`.
