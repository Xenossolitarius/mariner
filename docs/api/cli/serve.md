# sail serve

`sail serve` is a production server for what `sail build` wrote. Use it when an app's data must be fresh on every page load, when some visitors should get another release, or when Mariner renders your apps on the server. For files alone, any static host does.

```bash
sail build --all --cargo runtime
sail serve                           # dist/ on port 3000
sail serve -p 4200 --dist ./output   # another port and directory
sail serve --preview                 # with a preview page per app
```

Without a build it exits with code 1, and says to build first or to pass `--dist`. [Serve Mode](../../guide/serve-mode) is the guide.

## Options

```bash
sail serve [options]
```

| Option and variable                        | What it does                                                                                                                                                  | Default     |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| `-p, --port <port>`<br>`SAIL_PORT`         | The port. One in use is handled [as in `sail dev`](./dev#port-and-origin)                                                                                     | `3000`      |
| `-h, --hostname <host>`<br>`SAIL_HOSTNAME` | The hostname to listen on                                                                                                                                     | `localhost` |
| `--preview`                                | Serve the apps' [preview pages](#preview-pages) too                                                                                                           | off         |
| `--overrides`                              | Let testers pick a release, by a header, a cookie or `?mariner=` ([overrides](../../guide/releases#overrides)). With `SAIL_OVERRIDE_SECRET`, only signed ones | off         |
| `--release-index`                          | Answer `/{rootBase}/_mariner/releases`, the list of releases that `sail check --against <url>` reads                                                          | off         |
| `--workers <n>`<br>`SAIL_WORKERS`          | How many [processes](#workers) answer the port. `auto` is one per core                                                                                        | `1`         |

It also takes the [common options](./#common-options) `--rootBase`, `--dist` and `--yes`.

For [server rendering](../../guide/server-rendering) (experimental):

| Option and variable                              | What it does                                                                                              | Default           |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------- | ----------------- |
| `--render`                                       | Answer a backend that asks for its apps' HTML: the [render endpoint](#render-endpoint)                    | off               |
| `--render-origin <url>`<br>`SAIL_RENDER_ORIGIN`  | Where the browser loads the apps from, when it is not the page's origin                                   | the page's origin |
| `--render-timeout <ms>`<br>`SAIL_RENDER_TIMEOUT` | How long a call may take. An island that is not ready by then keeps its fallback                          | `3000`            |
| `--render-cache <size>`<br>`SAIL_RENDER_CACHE`   | The [cache of renders](#the-render-cache) in each process: `64m`, `512k`, `1g`, bytes, or `off`           | `64m`             |
| `--cache-store <spec>`<br>`SAIL_CACHE_STORE`     | A [store the processes share](#a-store-the-processes-share): `redis://host:port` or `fs:<dir>`            | none              |
| `--render-threads <n>`<br>`SAIL_RENDER_THREADS`  | Render in `n` [worker threads](#render-threads) of each process                                           | none              |
| `--warm <level>`<br>`SAIL_WARM`                  | What is loaded before the server says it is [ready](#health-and-readiness): `none`, `modules` or `render` | `modules`         |

For Mariner [in front of your site](#proxy) (experimental):

| Option and variable                          | What it does                                                                                                                                                                                                              | Default    |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| `--proxy <origin>`<br>`SAIL_PROXY`           | Your site: its origin, or `unix:<path>` for its socket. It needs `--rootBase`                                                                                                                                             | off        |
| `--proxy-mode <mode>`<br>`SAIL_PROXY_MODE`   | How a page goes out when its `Mariner-Stream` header does not say: `buffered`, `in-order` or `any-order`                                                                                                                  | `buffered` |
| `--proxy-base <path>`<br>`SAIL_PROXY_BASE`   | The pages' base path for [Helm](../../guide/helm) (`/shop`), when their `Mariner-Base` header does not say                                                                                                                | none       |
| `--proxy-cache <size>`<br>`SAIL_PROXY_CACHE` | The cache of [whole pages](#pages-kept-whole) in each process, sized as `--render-cache`                                                                                                                                  | `64m`      |
| `--island-redirects`                         | An island that redirects while it renders makes its page a `302` ([guide](../../guide/ssr-state-and-routes#an-island-s-redirect)). Buffered pages only, and a page's `Mariner-Island-Redirects` header decides for itself | off        |
| `--island-actions`                           | A form sent before its app runs in the browser runs its route's action here ([guide](../../guide/ssr-state-and-routes#forms-and-actions)). A page's `Mariner-Island-Actions: 0` header says no                            | off        |

For a backend on the same machine (experimental):

| Option and variable                              | What it does                                                                              | Default |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------- | ------- |
| `--socket <path>`<br>`SAIL_SOCKET`               | Listen on a [Unix socket](#unix-socket). Only there, unless you give a port too           | none    |
| `--socket-mode <mode>`<br>`SAIL_SOCKET_MODE`     | The socket file's mode, octal as `chmod` takes it                                         | `660`   |
| `--socket-buffer <size>`<br>`SAIL_SOCKET_BUFFER` | The socket's [buffers](#socket-buffers) are at least this large. `off` keeps the system's | `128k`  |

An option that needs another one changes nothing without it, and `sail serve` warns. `--render-timeout` is for `--render` and `--proxy`. `--render-cache`, `--cache-store` and `--render-threads` are for `--render`, `--proxy` and `--preview`. It also warns about `SAIL_RENDER_SECRET` without `--render` and `SAIL_OVERRIDE_SECRET` without `--overrides`.

## Preview Pages

`--preview` serves the [preview pages](../../guide/preview) that `sail dev` has, for the built apps: `/{rootBase}/_preview/app1`, `/_preview/app1,app3` for several and `/_preview/@all` for all. It uses your `mariner.host.html` when there is one. It is off by default, as this is a production server.

The panel shows the last run of a `runtime` or `inline` app's cargo. For a `build` app it says the data is in the code, and for a `page` app that the page brings it (its preview gives `null`).

An app built with `ssr: true` (experimental) is rendered on the server there, without `--render`. `?ssr=0` renders it in the browser only. An app named `_preview` keeps its URLs, and then there are no preview pages. See [Against a Build](../../guide/preview#against-a-build).

## Render Endpoint

With `--render` (experimental), your backend sends the islands of its page to `POST /{rootBase}/_mariner/render`, and gets their HTML back:

```bash
SAIL_RENDER_SECRET=… sail serve --render \
  --render-origin https://cdn.example.com --render-timeout 2000
```

With `SAIL_RENDER_SECRET` set, a call without `Authorization: Bearer <secret>` is a `401`. Without it, anyone who reaches the server can call the endpoint, and `sail serve` warns. Keep it then where only your backend reaches it.

The [page endpoint](../server/endpoints#the-page-endpoint), `POST /{rootBase}/_mariner/page`, is on too and takes the same secret. A backend posts a whole page there, and gets it back with its islands rendered.

`--render-origin` is where the browser loads the code, the CSS and the images of the apps from. Without it those URLs start at the page's own root.

What to send and what comes back is in the [API](../server/endpoints#the-render-endpoint), and what a backend does with it in the [guide](../../guide/render-service).

## Proxy

With `--proxy` (experimental), Mariner stands in front of your site. Your backend writes the island tags and knows nothing else of Mariner:

```bash
sail serve --rootBase mfe --proxy http://localhost:8000 \
  --proxy-mode in-order --proxy-base /shop
```

Paths under `/{rootBase}/` are the build's. Every other request goes to your site. When an HTML page comes back, its `<mariner-island … ssr>` islands are rendered before it goes on to the visitor. Everything else passes as it is, WebSockets too. [Mariner in Front of the Site](../../guide/proxy) has the rest: [what passes through](../../guide/proxy#what-passes-through), the three modes and their headers.

- **Without `--rootBase`** it exits with code 1, as the root would be the whole site
- **A site on a Unix socket** is `--proxy unix:/run/site/site.sock`. A relative path starts at the working directory. A path too long for the platform, or Windows, exits with code 1. See [A Site on a Unix Socket](../../guide/proxy#a-site-on-a-unix-socket)
- **With `--render` too**, both use one render service, and `--render-origin` is for both

## Workers

A Node.js process runs JavaScript on one core. While it renders a page, every other request waits. `--workers` starts several processes on the same port, each the whole server:

```bash
sail serve --rootBase mfe --proxy http://localhost:8000 --workers auto
```

`auto` is one per core the process may use (`os.availableParallelism()`). Where something else already runs one process per container, such as Kubernetes, leave it at `1` and run more containers. The guided setup does not ask about it.

[How the workers work](#how-the-workers-work) has the restarts, the memory and the stop. [Every Core](../../guide/ssr-production#every-core-workers) says how many to run.

## Health and Readiness

Two URLs for a load balancer or an orchestrator (experimental), always on:

| URL                           | Answers                                                                                                                                                                             |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/{rootBase}/_mariner/health` | `200` `{"status":"ok"}` whenever the process answers. It does not look at the dist directory, nor at the site behind `--proxy`                                                      |
| `/{rootBase}/_mariner/ready`  | `200` `{"status":"ready"}` when the server may get visitors. Else `503` with `Retry-After: 1`, and `{"status":"warming"}` while it starts or `{"status":"stopping"}` while it stops |

They take `GET` and `HEAD`. Any other method is a `405` with `Allow: GET, HEAD`. Answers are `Cache-Control: no-store`, with no CORS headers, and need no secret.

**Warming** is what the server does before it is ready, so that the first visitors do not wait for it:

| `--warm`  | What it does                                                                                                            |
| --------- | ----------------------------------------------------------------------------------------------------------------------- |
| `modules` | Imports every server module and every `cargo.mjs` of the live and canary releases. Their top-level code runs then, once |
| `render`  | The same, then renders each `ssr` app once with empty props, which also runs its cargo once                             |
| `none`    | Nothing. Each module is imported by the first request that needs it                                                     |

With nothing to load, the server is ready at once. A module that fails is logged and left cold, and the server is ready all the same. [Health and Readiness](../../guide/ssr-production#health-and-readiness) has a Kubernetes example.

## Unix Socket

`--socket` (experimental) listens on a Unix domain socket, for a backend on the same machine or in the same Kubernetes pod:

```bash
export SAIL_RENDER_SECRET=…

# Only on the socket: no TCP port is open
sail serve --render --rootBase mfe --socket /run/mariner/mariner.sock

# On both
sail serve --render --rootBase mfe --port 3000 \
  --socket /run/mariner/mariner.sock
```

Everything `sail serve` answers is answered on either. Whoever may write the socket's file may connect: by default its owner and its group (`--socket-mode`). Put the backend in the server's group, or run it as the same user, and keep the socket in a directory only they reach. Use `SAIL_RENDER_SECRET` there too: it keeps out the other processes of those users.

Why you would, and what it saves, is in [Over a Unix Socket](../../guide/ssr-production#over-a-unix-socket). The path's limits, stale files and buffers are [below](#the-socket-file).

## Advanced

### Ready Output

When the server listens, it prints its URL and a line for each part that is on:

| Line           | Example                                                                                                                                                       |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `render:`      | `render: POST http://localhost:3000/_mariner/render (experimental; Authorization: Bearer SAIL_RENDER_SECRET)`                                                 |
| `proxy:`       | `proxy: http://localhost:8000 answers every path outside /mfe/, its pages' ssr islands rendered here (buffered; experimental)`                                |
| `cache store:` | `cache store: redis://cache.internal:6379/ (the kept renders and pages, shared between processes behind each one's own; experimental)`. Never with a password |
| `workers:`     | `workers: 4 processes answer the port (node:cluster), each the whole server with its own caches`                                                              |
| `health:`      | `health: GET http://localhost:3000/_mariner/health (the process answers) · GET http://localhost:3000/_mariner/ready (warm, not stopping; experimental)`       |
| `warm:`        | `warm: modules in 34 ms: 3 cargo modules, 6 server modules`, or `warm: shop's module failed, left cold: …`. With workers, the slowest one's time              |

With `--preview` the preview pages' URL is there too. With a socket and no port, it has the socket's path and mode, and the probes as `curl` asks them: `health: curl --unix-socket /run/mariner/mariner.sock http://localhost/mfe/_mariner/health (and /_mariner/ready; experimental)`. Over a socket any host does, as it is only the `Host` header.

### The Render Cache

An app built with [`ssr: { cache }`](../../guide/ssr-caching) says how long each island's HTML may be used again. `sail serve` keeps those renders in each process:

- `--render-cache 256m` sets the size
- `--render-cache off` keeps none. The app still sees only the part of the request its policy names

A size is bytes from `1024`, or a number with `k`, `m` or `g`.

### A Store the Processes Share

Each process has a cache of its own, so one may render what another has already. `--cache-store` puts a store behind them all: a process that lacks a render asks the store before it renders. With `--proxy`, whole pages go there too.

```bash
npm install unstorage ioredis
SAIL_RENDER_SECRET=… sail serve --render --workers 4 \
  --cache-store redis://cache.internal:6379
```

- **The value** is `redis://host:port` or `rediss://…`, with a user, a password and a database as its path if you need them. Or it is `fs:<dir>`, or a plain path, for processes on one machine. A relative path starts at the working directory
- **What to install**, next to mariner-fe: `unstorage` (`^1.17.0 || ^2.0.0-beta.0`), and `ioredis` for Redis. Without them `sail serve` exits with code 1 and prints the install command
- **Connections**: each process has its own, and so has each render thread
- **When the store does not answer**, pages render as without one. A read waits 50 ms at most. After five failures in a row the store is left alone for 10 s. Each problem is logged once
- **Turned off caches stay off**: with `--render-cache off` the store has no renders, with `--proxy-cache off` no pages. With nothing left to keep, `--cache-store` changes nothing and a warning says so

[`sail doctor`](./check#sail-doctor) checks the value. See [A Store Shared Between Processes](../../guide/ssr-caching#a-store-shared-between-processes).

### Render Threads

A timeout stops waiting for a render. It does not stop the render itself: one stuck in a loop holds the process, and every request behind it waits. `--render-threads` renders in threads of their own, so the process goes on answering files, data and probes:

```bash
SAIL_RENDER_SECRET=… sail serve --render \
  --render-threads 2 --render-timeout 2000
```

A thread that has not answered one second after the timeout is stopped and replaced: `[mariner] Render thread 1 did not answer in time: stopped and replaced`. The islands it was rendering keep their fallbacks, those of other calls too.

The threads share the size of `--render-cache`, and with `--workers` each process has its own threads. [Render Threads](../../guide/ssr-production#render-threads) says how a call is split and what a thread costs.

### Pages Kept Whole

With `--proxy`, a page is kept whole when your site lets shared caches keep it (`public` or `s-maxage`) and all its apps keep their renders (`ssr: { cache }`). It is then answered without asking the site, for the shortest of their times. A streamed page is kept once its first visitor has it all. `--proxy-cache 256m` sets the size, and `--proxy-cache off` keeps none. See [Whole Pages Kept](../../guide/proxy#whole-pages-kept).

### How the Workers Work

- **The start**: the process you run checks the options and takes the port, then starts the workers. It prints the ready output once, when all of them listen. Each worker [warms](#health-and-readiness) first, so the port refuses connections until the first one is ready
- **Connections** go to the workers in turn ([`node:cluster`](https://nodejs.org/api/cluster.html)). One that is kept open stays with its worker
- **Each worker has everything of its own**: the dist directory's manifests, the modules, the caches. Memory grows with their number. A rollback or a canary reaches all of them within a second, and they answer a request alike
- **A worker that exits is replaced**: `worker 41227 exited (SIGKILL): another starts in 100 ms`, then `worker 41260 answers in its place (warmed in 40 ms first)`. The others answer meanwhile. What it was answering is lost, and so is a connection handed to it in that instant
- **The wait doubles** with each other exit within 30 s, up to 5 s. A sixth exit within 30 s stops the server with exit code 1. Run it without `--workers` then, to see one process fail
- **Nothing is left behind**: a worker whose main process is gone exits too
- **On Bun**, `--workers` with `--socket` exits with code 1

In a server of your own with [`mariner-fe/server`](../server/), run that server under `node:cluster` the same way. The [Nitro module](../../guide/nitro) has Nitro's `node-cluster` preset.

### Stopping

<kbd>Ctrl</kbd>+<kbd>C</kbd> or `SIGTERM` stops the server gracefully, with workers or without:

1. `/_mariner/ready` answers `503` `stopping` at once, so a load balancer takes the server out
2. No new connection is accepted, and the requests in progress finish
3. After 10 s at most, what is still open is closed. The exit code is 0

A second <kbd>Ctrl</kbd>+<kbd>C</kbd> exits at once.

### The Socket File

- **The path** is absolute, or starts at the working directory. It has at most 103 bytes on macOS and 107 on Linux: a longer one exits with code 1. Windows has no such sockets, and exits with code 1 too
- **The mode** is there from the start, so the file is never open to everyone first (the umask is set while it is made)
- **A socket nobody answers on** was left behind by a server that was killed. It is removed, with a line that says so
- **A server that answers on it, or a file that is no socket**, stops the start with exit code 1. The file stays as it was
- **When the server stops**, the file goes, if it is still the one it made
- **With `--workers`**, the workers share the socket as they share the port

A port opens beside the socket when you give one: the option, `SAIL_PORT` or the fleet config. `--hostname` without one has nothing to bind, and a warning says so.

### Socket Buffers

A Unix socket on macOS has buffers of 8 KiB each way, so a large page crosses in many small writes. `--socket-buffer` raises them to at least its size, and never lowers them. Linux gives about 208 KiB, and that stays. (Where its `net.core.wmem_default` is lower than the size, each connection is raised as it is accepted.)

It sets them through `node:ffi`, which Node 26 has built in. On Node 22 and 24, under the permission model without `--allow-ffi`, or when a call fails, one warning says so and the server runs on with the system's buffers. `off` does the same without the warning. Node's own warning that `node:ffi` is experimental is not printed. A size is written as for `--render-cache`.

### How It Works

`sail serve` is Mariner's handler ([`mariner-fe/server`](../server/)) behind a `node:http` server. It serves every directory of `{dist}/{rootBase}` that has a `navigator.js`. At most once a second it reads the manifests, the releases and the canaries again, so a deploy needs no restart.

What each request under `/{rootBase}/` gets:

| Request                                                          | Answer                                                                                                                                                                                 |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/{app}/cargo-data.js` (`runtime` cargo)                         | Runs the cargo and answers `export default {...}`, with `Cache-Control: no-store`. When the cargo fails, `export default null`                                                         |
| `/{app}/navigator.js` of an `inline` app                         | Runs the cargo and answers the code with the data in place of `/*mariner:cargo*/null` on its first line (`null` when it fails), `no-store` and without an `ETag`. `HEAD` runs no cargo |
| A file with a hash in its name                                   | The file, with `Cache-Control: public, max-age=31536000, immutable`                                                                                                                    |
| Any other file                                                   | The file, with `no-cache` and an `ETag` (`304` when the browser has it)                                                                                                                |
| `/_mariner/choice`                                               | The release chosen for each app, as JSON, for island pages without the import map                                                                                                      |
| `/_mariner/route?url=/shop/42`                                   | Which apps have a page at a URL, for a backend ([the route lookup](../server/endpoints#the-route-lookup))                                                                              |
| `/_mariner/override?app1=pr-123&return=<page>`                   | With `--overrides`: sets a cookie with the tester's choice                                                                                                                             |
| `_releases/`, `cargo.mjs` (and the `cargo.js` of an older build) | `404`: server code is never served, however the path is written                                                                                                                        |

**Which release** an app runs is chosen per request: the one an override names, else a canary by the visitor's `mariner_seed` cookie, else the live one. `importmap.js`, `importmap.json`, `navigator.js` and `cargo-data.js` follow that choice, so they say `Vary: Origin, Cookie, Mariner-Release`. With `SAIL_OVERRIDE_SECRET`, only signed overrides count and the import map has no list of releases. See [Releases](../../guide/releases#overrides).

**A `cargo.mjs`** is imported once per version of the file (`cargo.mjs?v={tag}`) and kept, so memory grows per version and not per request.

**CORS**: a request with an `Origin` gets it back, with `Access-Control-Allow-Credentials: true`. One without gets `*`.

[Serve Mode](../../guide/serve-mode#how-it-works) explains the parts.

### Independent Deployment

You can build and deploy one app while the server runs:

```bash
sail build --navigator app1 --cargo runtime
```

Deploy `dist/app1/`, `dist/_shared/`, `dist/_releases/` and the files the link step wrote again (with `--import-map`: the import map). The next requests get the new code and the new cargo, without a restart. Newly deployed hashed files are `immutable` within a second. See [Independent Deployment](../../guide/serve-mode#independent-deployment).
