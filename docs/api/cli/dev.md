# sail dev

`sail dev` runs the dev server while you work on your apps: each app at its own URL, with hot updates, a preview page per app and fresh data on every page load.

```bash
sail dev                       # asks which apps
sail dev --all                 # every app
sail dev -n app1,app2 -p 3001  # two apps, on another port
```

Then open `http://localhost:3000/_preview/app1` to see an app alone ([Preview Pages](../../guide/preview)), or put it on a page of your own.

## Options

```bash
sail dev [options]
```

| Option and variable                        | What it does                                                                    | Default                   |
| ------------------------------------------ | ------------------------------------------------------------------------------- | ------------------------- |
| `-p, --port <port>`<br>`SAIL_PORT`         | The [port](#port-and-origin)                                                    | `3000`                    |
| `-h, --hostname <host>`<br>`SAIL_HOSTNAME` | The hostname to listen on. `0.0.0.0` for other devices                          | `localhost`               |
| `--origin <url>`<br>`SAIL_ORIGIN`          | [Where browsers reach the server](#port-and-origin), behind a proxy or a tunnel | the hostname and the port |
| `--https`                                  | Serve over [HTTPS](#https), with a certificate it makes itself                  | off                       |
| `-o, --open [url]`<br>`SAIL_OPEN`          | [Open a page](#open) in the browser when the server is ready                    | none                      |
| `-d, --debug`                              | [Log every request](#debug-mode)                                                | off                       |
| `--no-types`                               | Leave the generated [types](#types) alone when files change                     | types on                  |

It also takes the [common options](./#common-options): `--all`, `--navigator`, `--fleet`, `--mode`, `--rootBase` and `--yes`.

These are for [server rendering](#server-rendering) (experimental):

| Option and variable                              | What it does                                                                                           | Default                |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------ | ---------------------- |
| `--no-ssr`<br>`SAIL_SSR=0`                       | The preview pages render in the browser only                                                           | rendered on the server |
| `--prerender-base <path>`                        | The path of the pages that include a [prerendered file](#prerendered-files), such as `/shop`           | none                   |
| `--proxy <origin>`<br>`SAIL_PROXY`               | [Stand in front of your site](#in-front-of-your-site). It needs `--rootBase`                           | off                    |
| `--proxy-mode <mode>`<br>`SAIL_PROXY_MODE`       | With `--proxy`: how a page goes out when it does not say itself: `buffered`, `in-order` or `any-order` | `buffered`             |
| `--proxy-base <path>`<br>`SAIL_PROXY_BASE`       | With `--proxy`: the pages' base path for [Helm](../../guide/helm)                                      | none                   |
| `--island-redirects`                             | With `--proxy`: an island that redirects while it renders redirects the page (`302`)                   | off                    |
| `--island-actions`                               | With `--proxy`: a form sent before its app runs in the browser runs its route's action                 | off                    |
| `--socket <path>`<br>`SAIL_SOCKET`               | Answer the render and page endpoints on a [Unix socket](#on-a-unix-socket) too                         | none                   |
| `--socket-mode <mode>`<br>`SAIL_SOCKET_MODE`     | With `--socket`: the file's mode, octal                                                                | `660`                  |
| `--socket-buffer <size>`<br>`SAIL_SOCKET_BUFFER` | With `--socket`: its buffers are at least this large                                                   | `128k`                 |

## Ready Output and Shortcuts

When the server listens, `sail dev` prints its URL and a line per app: its mode (`isolated`, or the name of its shared fleet) and its navigator's URL. In a terminal that is a box with the shortcuts under it. Without one it is plain lines, and no keys are read:

```
Mariner Dev: http://localhost:3000
  app1      isolated       /app1/navigator.js
  tides     isolated  ssr  /tides/navigator.js
  _shared   vue@3
  _preview  /_preview
  _render   POST /_mariner/render
```

`_shared` lists the [shared packages](../../guide/shared-dependencies) built so far. `ssr` marks an app that renders on the server, and `_render` is the endpoint for a backend, there when such an app runs. `_proxy` names your site with `--proxy` (`_proxy    http://localhost:8000 outside /mfe/ (buffered)`), and `_socket` the path with `--socket`.

| Key | What it does                                                                                                                                                                                   |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `h` | Lists the shortcuts                                                                                                                                                                            |
| `o` | Opens the `--open` page, or the dev index page                                                                                                                                                 |
| `u` | Prints the apps and URLs again                                                                                                                                                                 |
| `r` | Restarts on the same port. It finds the apps again (new ones, removed ones), reads every `mariner.config` and the fleet config's fleets and defaults, and keeps the selection you started with |
| `t` | Generates the types of every TypeScript app running, into `.mariner/mariner.d.ts`. During a run, it waits for the next                                                                         |
| `l` | Turns the request log on or off                                                                                                                                                                |
| `c` | Clears the screen                                                                                                                                                                              |
| `q` | Quits, as <kbd>Ctrl</kbd>+<kbd>C</kbd> does                                                                                                                                                    |

After a restart, a line names each app that changed, such as `added tides (isolated, ssr) /tides/navigator.js` or `tides: renders on the server now (ssr: true): …`.

Every log line starts with the time and the app it is about: `14:02:11 [app1] hmr update /src/App.vue`. `[_shared]` is the build of the shared packages and `[mariner]` the dev server itself. See [The Dev Console](../../guide/dev-server#the-dev-console).

## Open

`--open` opens a page when the server is ready:

```bash
sail dev --all --open                         # the dev index page
sail dev --all --open /demo/                  # on the dev server
sail dev --all --open http://localhost:5500/  # your own page
```

`SAIL_OPEN` takes the same values, `1` for the index page and `0` for none. `BROWSER` names the program that opens it, and `BROWSER=none` opens nothing.

## Dev Index Page

`http://localhost:3000/` (with `--rootBase`, `/{rootBase}/`) is a small page that lists what runs. It has the apps with their mode, navigator URL, island tag and preview page, the two script tags a page needs, and the shared packages. It mounts no app.

## Port and Origin

A port in use is found before the servers start. In a terminal, `sail dev` offers the next free one. With `--yes` it takes it. Otherwise it fails, and names a free port to pass.

Apps import each other and the shared packages by full URL, such as `http://localhost:3000/app2/navigator.js`. The URLs start with `--hostname` and `--port`. With a hostname that means every interface (`0.0.0.0`, `::`) they start with the machine's network address (`http://192.168.1.20:3000`), so other devices can load the apps. `--origin` sets the start itself, for a proxy or a tunnel. It is an origin, without a path.

See [Port and Host Configuration](../../guide/dev-server#port-and-host-configuration).

## Types

While `sail dev` runs, the types of your TypeScript apps follow your code. A change to an app's navigator, or to a script its relative imports reach, writes that app's part of `.mariner/mariner.d.ts` again, 300 ms after the last change:

```
14:02:11 [app1] navigator.ts changed → .mariner/mariner.d.ts updated in 140 ms
```

One run goes at a time, and changes made during it go into the next. An app that fails keeps its last types in the file, and the line has the first line of the error. `--no-types` turns this off, and <kbd>t</kbd> still generates them all. See [Types Follow the Navigators](../../guide/dev-server#types-follow-the-navigators).

## Dev Overlay

On a page that loads `sail dev`'s `importmap.js`, press <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd> or add `?mariner-overlay` to the URL. An overlay lists the apps on the page, their islands, cargo, errors and times. See [The Dev Overlay](../../guide/dev-server#the-dev-overlay). A build has it only when made with [`sail build --overlay`](./build#options).

## HTTPS

`--https` makes a certificate and serves over HTTPS:

```bash
sail dev --https
```

The browser shows a security warning: accept it, or add the certificate to your trusted ones.

- The certificate is kept in `node_modules/.mariner/_pem.key`
- It is valid for `localhost`, `localhost.localdomain`, `lvh.me`, `*.lvh.me`, `127.0.0.1` and `::1` (RSA 2048, SHA-256)
- It is good for 30 days. `sail dev` makes a new one when two days or less are left

It is made with [`selfsigned`](https://github.com/jfromaniello/selfsigned).

## Debug Mode

`--debug` logs every request: the app (or fleet) that answered, the file, the status and the time. It helps when a URL goes to the wrong app.

```
[app1] GET /app1/navigator.js → /navigator.ts 200 18 ms
```

In a terminal, <kbd>l</kbd> turns the log on and off while the server runs.

## Advanced

### Server Rendering

Server rendering is experimental. An app with `ssr: true` renders on the server in the [preview pages](../../guide/preview#server-rendering). With `--no-ssr` it does not. One page can differ: `?ssr=1` renders it on the server, `?ssr=0` does not.

### The Render Endpoint

`sail dev` answers `POST /{rootBase}/_mariner/render`, with the same JSON as [`sail serve --render`](./serve#render-endpoint), so a backend works against the dev server. It also answers the [page endpoint](../server/endpoints#the-page-endpoint), `POST /{rootBase}/_mariner/page`. Both render the apps from their sources.

What differs from a build: each island's `src` is the app's dev `navigator.js`, there are no releases, answers are `no-store`, and no secret is asked for (`SAIL_RENDER_SECRET` is not read). `--no-ssr` does not turn them off. See [The Endpoint in `sail dev`](../../guide/render-service#the-endpoint-in-sail-dev).

### Prerendered Files

`sail dev` answers `GET /{rootBase}/{app}/prerendered/{name}.html` and `.json`, the files that [`sail build --prerender`](./build#prerendering) writes. It renders them from the app's source on each request. `--prerender-base` is the build's option of that name. See [Prerendering: In Development](../../guide/prerendering#in-development).

### In Front of Your Site

`--proxy` puts the dev server in front of your site, as [`sail serve --proxy`](./serve#proxy) does for a build:

```bash
sail dev --all --rootBase mfe --proxy http://localhost:8000
```

Every path outside `/{rootBase}/` goes to your site. The islands of its HTML pages that ask for server rendering are rendered on the way back, from the apps' sources, and Vite's hot updates work on those pages. A page says how it goes out with its `Mariner-Stream` header, else `--proxy-mode` does. There are no releases and no canary cookie.

A WebSocket to one of the site's paths goes on to the site ([WebSockets](../../guide/proxy#websockets)). Vite's own WebSockets stay on their ports. A site on a Unix socket is `--proxy unix:<path>`, as in `sail serve`.

Without `--rootBase` the command exits with code 1. The other proxy options change nothing without `--proxy`, and a warning says so. See [In Development: `sail dev --proxy`](../../guide/proxy#in-development-sail-dev-proxy).

### On a Unix Socket

`--socket <path>` also answers the render and page endpoints on a Unix domain socket, for a backend on the same machine that calls Mariner there ([Over a Unix Socket](../../guide/ssr-production#over-a-unix-socket)).

The dev server keeps its port, as the browser loads the apps from it. The socket answers only the two endpoints, and any other path is a `404`. The file is made, checked and removed as [`sail serve --socket`](./serve#unix-socket) does it.

### URL Pattern

An app's navigator is at the same place in development and in a build, whatever its fleet:

```
http://localhost:3000/app1/navigator.js
http://localhost:3000/mfe/app1/navigator.js     with --rootBase mfe
https://localhost:3000/app1/navigator.js        with --https
```

The dev server has these URLs of its own:

| URL                             | What it is                                                                                                                   |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `/{rootBase}/`                  | The dev index page                                                                                                           |
| `/{rootBase}/importmap.js`      | [The dev import map](../../guide/dev-server#the-dev-import-map): the running apps by name, and what React's hot updates need |
| `/{rootBase}/mariner-island.js` | The [island](../../guide/islands) runtime                                                                                    |
| `/{rootBase}/_preview/{app}`    | An app's [preview page](../../guide/preview). `/_preview/app1,app3` shows several and `/_preview/@all` every one             |
| `/{rootBase}/_preview`          | The same as `/_preview/@all`, or with `?apps=app1,app3` those apps. The address moves to the form above                      |
| `/{rootBase}/_preview/@{…}`     | The preview pages' own files: `@panel.js`, `@events`, `@cargo/{app}`, and `@host/{path}` (the folder of your host page)      |
| `/{rootBase}/_fleet/{fleet}/`   | The Vite server of a shared fleet                                                                                            |

[Special Paths](../../guide/dev-server#special-paths) has the rest of them. No app can take these URLs: an app's name has no dot and no `@`, and [`sail doctor`](./check#sail-doctor) fails an app named `_preview`, `_shared`, `_fleet`, `_releases` or `_mariner`.

### CORS

Pages of any origin may load from the dev server: every answer has CORS headers that allow all. An `OPTIONS` request gets `204 No Content`.

### How It Works

1. Finds the apps: every `mariner.config.ts` or `.js` in the workspace
2. Reads the [fleet config](./#the-fleet-config), if there is one
3. Selects the apps, from the options or your answers
4. Starts one Vite server per app, or one per shared fleet, in middleware mode
5. Listens with one `node:http` (or `node:https`) server, which sends each request to the right Vite server by its path
