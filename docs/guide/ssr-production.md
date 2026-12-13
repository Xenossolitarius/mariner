# Running a Render Server

For real traffic, `sail serve` needs three things from you: use every CPU core, tell a load balancer when to send traffic, and keep one app that hangs from stopping the rest. This page is for a Mariner server that renders, with `--render` ([your backend calls it](./render-service)) or `--proxy` ([it stands in front of your site](./proxy)).

<Diagram label="A load balancer sends requests to one machine, where sail serve with --workers auto runs one Mariner process per CPU core. It asks the server whether it is ready first.">
  <Flow>
    <Box title="Load balancer" note="asks: ready?" />
    <Arrow label="requests" />
    <div class="m-group mariner" style="flex-grow: 7">
      <p class="title">sail serve --workers 3</p>
      <div class="m-row">
        <Box kind="mariner" title="Worker" note="core 1" />
        <Box kind="mariner" title="Worker" note="core 2" />
        <Box kind="mariner" title="Worker" note="core 3" />
      </div>
    </div>
  </Flow>
</Diagram>

```bash
SAIL_RENDER_SECRET=… sail serve --rootBase mfe --render --workers auto
```

::: warning Experimental
Server rendering is experimental: what is here may change in a minor release.
:::

## Every Core: `--workers`

Rendering is JavaScript, and one process runs it on one core. While an app renders, that process answers nothing else, so a slow render holds up the requests behind it. `--workers <n>` runs `n` processes on the same port, and `auto` one per core ([Workers](/api/cli/serve#workers)).

The calls of one page view may reach different workers. That is fine: they carry what belongs together, so they render as one call would.

In a server of your own, run `createMarinerRenderer` in each process of a `node:cluster`, or your framework's cluster mode. With Nitro, use its `node-cluster` preset ([Presets](./nitro#presets)).

## Health and Readiness

`sail serve` answers two URLs for a load balancer or an orchestrator:

| URL                           | Answers                                                                                                                                                            | Use it for                       |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------- |
| `/{rootBase}/_mariner/health` | `200` `{"status":"ok"}` whenever the process answers                                                                                                               | Liveness: is this process stuck? |
| `/{rootBase}/_mariner/ready`  | `200` `{"status":"ready"}` once the server has loaded the apps and is not stopping. Before and after that `503`, `{"status":"warming"}` or `{"status":"stopping"}` | Readiness: send it traffic now?  |

Point the probes at these two, never at a page of your site. They do no work: nothing renders, no cargo runs, nothing is imported.

They take `GET` or `HEAD`, with no secret, and answer `Cache-Control: no-store` with no CORS headers. A `503` has `Retry-After: 1`.

## In Kubernetes

```yaml
spec:
  terminationGracePeriodSeconds: 30
  containers:
    - name: mariner
      image: registry.example.com/mariner:1.4.2
      command: ['npx', 'sail', 'serve', '--rootBase', 'mfe', '--render', '--workers', 'auto', '--hostname', '0.0.0.0']
      env:
        - name: SAIL_RENDER_SECRET
          valueFrom: { secretKeyRef: { name: mariner, key: render-secret } }
      ports:
        - containerPort: 3000
      # The start: with --workers the port refuses connections until a worker has warmed
      startupProbe:
        httpGet: { path: /mfe/_mariner/health, port: 3000 }
        periodSeconds: 1
        failureThreshold: 60
      livenessProbe:
        httpGet: { path: /mfe/_mariner/health, port: 3000 }
        periodSeconds: 10
        failureThreshold: 3
      readinessProbe:
        httpGet: { path: /mfe/_mariner/ready, port: 3000 }
        periodSeconds: 2
        failureThreshold: 1
      lifecycle:
        # Kubernetes removes the pod from the Service as it sends SIGTERM, not before: the pause lets the
        # load balancers stop sending new connections first (exec: { command: ['sleep', '5'] } before 1.30)
        preStop:
          sleep: { seconds: 5 }
```

`terminationGracePeriodSeconds` must cover the pause and the 10 seconds the requests in flight may take. Why the pause: [Stopping](#stopping).

## Render Threads

An app that never finishes rendering, because of a loop that does not stop, holds its whole process. With **render threads** the apps render beside the process's own thread, and one that hangs is stopped and replaced:

```bash
sail serve --rootBase mfe --render --render-threads 2
```

The apps of one page also render in parallel then. Use them when an app may hang, or when a page has several slow apps. They cost memory, and for small, fast apps they cost more than they give ([what they cost](#render-threads-in-detail)).

With `--workers`, each worker has its threads. Render threads are experimental.

## Over a Unix Socket

When your backend runs on the same machine as Mariner, or in the same Kubernetes pod, it can call it through a file instead of a port:

```bash
SAIL_RENDER_SECRET=… sail serve --render --rootBase mfe --socket /run/mariner/mariner.sock --port 3000
```

```ini
# the backend's environment
MARINER_RENDER_URL=http://localhost/mfe/_mariner/render
MARINER_RENDER_SOCKET=/run/mariner/mariner.sock
MARINER_RENDER_SECRET=…
```

Nothing outside the machine can then reach the endpoint through it, and who may call it is a matter of file permissions. Choose a socket for that, not for speed: it is as fast as a port, not faster.

Keep `--port` beside it when the browser loads the apps from this server: a browser cannot use the socket. The details, and a pod with both containers: [The Unix Socket in Detail](#the-unix-socket-in-detail).

## Advanced

### Warming

A render's first request for an app imports its server module and its `cargo.mjs`, and their top-level code runs then. So the first page views after a start would be slower. Before `/ready` says ready, the server does that work, through the caches the requests use:

| `--warm`            | Before it is ready                                                                     |
| ------------------- | -------------------------------------------------------------------------------------- |
| `modules` (default) | It imports every server module and every `cargo.mjs` the live and canary releases name |
| `render`            | It also renders each `ssr` app once with empty props, which runs each app's cargo once |
| `none`              | Nothing: it is ready at once                                                           |

Use `render` when the first render of an app does work of its own (a cache it fills, a large module graph to evaluate lazily). Make sure the app renders with no props.

A module that fails to import is logged and left cold. `/ready` still says ready once warming finished, since the other apps render, and that app's islands fall back as they would anyway. The ready output names the failure and gives the time (`warm: modules in 34 ms: 3 cargo modules, 6 server modules`).

With [`--workers`](/api/cli/serve#workers) no worker listens before it warmed, and neither does a replacement, so no connection reaches a cold process.

### Stopping

On `SIGTERM` (or `SIGINT`) `/ready` answers `stopping` at once. Then the requests being answered finish (10 s at most), and the process exits with code 0.

The `preStop` pause matters more than the `stopping` state. Kubernetes takes a terminating pod out of the Service's endpoints at the same time as it runs the pod's stop, and the load balancers learn it a moment later. Without the pause a new connection can still reach a process that has stopped accepting them.

### Why the Probes Check Nothing Else

`/health` does not check the dist directory, a backend or the site behind [`--proxy`](./proxy). An orchestrator restarts a process whose liveness check fails. If that check followed the site, a site outage would restart every Mariner process at once. Each would come back cold, nothing would serve the build's files or the fallbacks meanwhile, and the restarts would not fix the site.

Keep a failing dependency out of readiness too: the render service already answers with fallbacks, and the proxy with a `502`.

The [Nitro module](./nitro#health-and-readiness) answers the same URLs.

### How Many Workers

The bench (`packages/mariner/bench/`, its README) measures how many pages per second each worker count renders within 100 ms. Each worker has its own render service, cargo and server module caches, and its own [kept renders](./ssr-caching). The `context` carries the release choice, the cargo and the state between the calls of a page view.

### Render Threads in Detail

They are [worker threads](https://nodejs.org/api/worker_threads.html) of the process. Its own thread answers everything else: files, cargo modules, the probes, and the proxy's pages, whose renders go to the threads.

**Where:**

- `sail serve --render-threads <n>` (`SAIL_RENDER_THREADS`), with `--render`, `--proxy` or `--preview`
- `createMarinerRenderer({ threads })`
- `createMarinerHandler({ renderThreads })`

The dir must be on disk (`dist`), since each thread reads it and imports its modules itself. `files` and `origin` are refused with threads. They are not in the Nitro module (serverless and edge runtimes have no threads of their own), nor in `sail dev`.

**A render that never ends is stopped.** A thread that has not answered a second after the call's timeout is terminated, and another starts in its place (`[mariner] Render thread 1 did not answer in time: stopped and replaced`).

- The call's islands on it come back without HTML (`render timed out`), and their apps start in the browser.
- So do the other calls that thread was rendering (`the render thread was replaced`). The next calls go to the new thread.
- A thread that exits is replaced the same way.
- Threads that cannot start (three tries) leave the rendering to the process's thread, with a warning.

**A call is split by app.** Apps that import nothing from each other go to threads apart and render in parallel. An app stays with the apps it imports ([`ssr.imports`](./ssr-apps#an-app-importing-another)). An app goes back to the thread it last rendered on, where its modules are imported, unless that thread is busier than another.

The answers are merged as one call's: the islands in order, the head parts in first-island order (byte for byte what one thread gives), one `context`, the strictest `Cache-Control` and the cookies once. One canary seed is drawn for a visitor without one, so every app of the page view is on the same side. Streamed calls too: the early head comes once every group gave its own, then each app's line as it finishes.

**Each thread is a whole render service** over the dir on disk: its own release state, cargo and server module caches, and its part of the render cache (`--render-cache`'s size divided among the threads; `cacheStats()` sums them). `onCargoRun` and the preview panel's cargo runs come from every thread. `--warm` warms every thread.

**What it costs** is a thread's memory (a V8 isolate, its own copy of each server module and cache: tens of MB), and the messages between threads. For the playground's `ssr` fleet, three small apps that take about 115 µs of CPU per call in one thread:

- each call took about 45 µs of the process's own thread, since the renders moved off it
- each call took 20 to 65 µs longer
- it took more CPU in all: about 255 µs per call with one thread, 395 with three

So threads pay off when an app may hang, or when a page's apps are slow enough to gain from rendering in parallel. A streamed page's first byte is early with or without threads (0.6–0.8 ms on the bench's heavy page with one thread, the same as without).

### The Unix Socket in Detail

`--socket <path>` is experimental. Its mode, a stale file and the path's length are in the [CLI reference](/api/cli/serve#unix-socket).

#### What Goes Over It

When `MARINER_RENDER_SOCKET` names the socket, every call of the backend's package connects to it, in every form: the render calls, the page endpoint's pipe and its JSON form, streamed or buffered.

- **The URL still gives the path**, and its host is only the `Host` header (no lookup). An `https` URL is sent as plain `http`, since the socket has no TLS. (The Rust crate, which has no TLS at all, refuses one either way.)
- **No HTTP proxy** from the environment (`HTTP_PROXY`, the JVM's or the system's) applies to a socket call.
- **Connections** to the socket stay open between calls, as over TCP, apart from the package's TCP ones.
- **A socket that is not there**, or that refuses, is a failed call like a closed port: the islands mount in the browser, with one warning naming the socket.

| Backend                                 | Setting                                                                                  |
| --------------------------------------- | ---------------------------------------------------------------------------------------- |
| [Laravel](./laravel#over-a-unix-socket) | `MARINER_RENDER_SOCKET` (`mariner.socket`): curl's `CURLOPT_UNIX_SOCKET_PATH`            |
| [Python](./python#over-a-unix-socket)   | `MARINER_RENDER_SOCKET` (`socket`), the WSGI and the ASGI client                         |
| [Go](./go#over-a-unix-socket)           | `MARINER_RENDER_SOCKET` (`Socket`)                                                       |
| [Java](./java#over-a-unix-socket)       | `MARINER_RENDER_SOCKET` (`mariner.render.socket`), with Jetty's client on the class path |
| [.NET](./dotnet#over-a-unix-socket)     | `MARINER_RENDER_SOCKET` (`Socket`)                                                       |
| [Ruby](./ruby#over-a-unix-socket)       | `MARINER_RENDER_SOCKET` (`socket`)                                                       |
| [Elixir](./elixir#over-a-unix-socket)   | `MARINER_RENDER_SOCKET` (`socket:`)                                                      |
| [Rust](./rust#over-a-unix-socket)       | `MARINER_RENDER_SOCKET` (`socket`), on Unix only                                         |
| [Next.js](./next#over-a-unix-socket)    | `MARINER_RENDER_SOCKET` (`socket`), Node's runtime only                                  |
| [Nuxt](./nuxt#over-a-unix-socket)       | `MARINER_RENDER_SOCKET` (`socket`), Node's presets only                                  |

#### Why a Socket

- There is no port to choose, publish or collide with. With `--socket` alone nothing outside the machine reaches the server at all, so no network policy has to keep the endpoint private.
- Who may call is the file's owner, group and mode, on top of the secret.
- A socket has no ports, so a backend that opens a connection per call (PHP before 8.5) cannot run out of them (`TIME_WAIT`).
- There is no name to look up, and no proxy setting of the environment can send the calls astray.

**Keep the secret** all the same. The file's mode keeps out the machine's other users. `SAIL_RENDER_SECRET` keeps out the other processes of those allowed in (a sidecar of the same group, a shell in the container), and the TCP port when there is one.

#### When the Browser Needs the Port

The browser loads the islands' `src`, the CSS and the cargo from the server the islands' URLs name: with no `--render-origin`, this one. Give it `--port` as well as `--socket`. It then answers the browser (and Kubernetes' `httpGet` probes, which cannot reach a socket) on TCP and the backend on the socket.

With `--render-origin` pointing at a host that serves the same dist dir, the socket alone does. That is a CDN in front of another `sail serve`, or a static host for a build without per-request cargo. The probes then become `exec` probes with `curl --unix-socket`, when the image has curl.

#### Two Containers in One Pod

They share the socket through an `emptyDir` volume:

```yaml
spec:
  securityContext:
    # Every container's processes get this group, the volume is owned by it and setgid: the socket file Mariner
    # makes there is in this group, and its default mode 660 lets the backend connect and nobody else
    fsGroup: 2000
  volumes:
    - name: mariner-socket
      emptyDir: {}
  containers:
    - name: mariner
      image: registry.example.com/mariner:1.4.2
      command: ['npx', 'sail', 'serve']
      args:
        - --rootBase=mfe
        - --render
        - --socket=/run/mariner/mariner.sock
        - --port=3000
        - --hostname=0.0.0.0
      securityContext: { runAsUser: 1000 }
      env:
        - name: SAIL_RENDER_SECRET
          valueFrom: { secretKeyRef: { name: mariner, key: render-secret } }
      volumeMounts:
        - { name: mariner-socket, mountPath: /run/mariner }
      ports:
        - containerPort: 3000 # the browser's: the apps' modules, CSS and cargo
      readinessProbe:
        httpGet: { path: /mfe/_mariner/ready, port: 3000 }
        periodSeconds: 2
    - name: backend
      image: registry.example.com/shop:2.0.0
      securityContext: { runAsUser: 1001 }
      env:
        - name: MARINER_RENDER_URL
          value: http://localhost/mfe/_mariner/render
        - name: MARINER_RENDER_SOCKET
          value: /run/mariner/mariner.sock
        - name: MARINER_RENDER_SECRET
          valueFrom: { secretKeyRef: { name: mariner, key: render-secret } }
      volumeMounts:
        - { name: mariner-socket, mountPath: /run/mariner }
```

**Which container starts first.** The backend waits for the socket as for a port: until Mariner listens, its calls fail and the islands mount in the browser. To start Mariner first, make it a native sidecar (Kubernetes 1.29 and later): an `initContainers` entry with `restartPolicy: Always` and a `startupProbe` on `/mfe/_mariner/health`, which the backend's container waits for. Otherwise the first page views fall back.

#### Its Mode and Owner

- **Two users, one group** (above): keep the default `660`, and give both containers the group (`fsGroup`, or `runAsGroup`/`supplementalGroups`). Never `666`: any process in the pod could then call.
- **One user** for both containers (the same `runAsUser`): `--socket-mode 600`.
- **A directory of its own.** The socket's directory decides who may reach the file at all. Use a volume mounted only into the two containers, or on a VM a directory such as `/run/mariner` owned by Mariner's user and the backend's group (`750`). Not `/tmp`, where any user may create a socket of that name first and answer the backend's calls.
- **One server per path.** A second server on a path where one answers refuses to start, and a file that is not a socket is never removed. A socket a killed server left behind is replaced, with a line saying so. On exit the server removes its file, so a restarted container starts clean.

#### Its Buffers

macOS gives a Unix socket 8 KiB buffers each way, against TCP's 128 KiB. A large page or answer would cross it in many small writes and reads, at a cost in CPU that TCP does not have. So both ends raise them to at least 128 KiB where the system's are lower, and never lower them. Linux's defaults (about 208 KiB) are larger, and kept.

| End                        | Setting                                                                               |
| -------------------------- | ------------------------------------------------------------------------------------- |
| Mariner                    | `--socket-buffer` (`SAIL_SOCKET_BUFFER`; [Unix socket](/api/cli/serve#unix-socket))   |
| Each package's connections | `MARINER_RENDER_SOCKET_BUFFER`. Laravel's PHP cannot: its curl has no way to set them |

`off` keeps the system's. Mariner and the Node packages (Next, Nuxt) set them through Node 26's built-in `node:ffi`. On Node 22 or 24 they warn once and keep the system's.

#### What It Measured

Measured on macOS (an Apple M5, Node 26; `pnpm bench:pairs`, alternating windows, a light page and a heavy one, buffered and in order, behind Laravel and behind the Go package; 95% intervals). Linux was not measured.

**With the buffers raised** (the defaults) the socket costs what TCP costs. Mariner's CPU per page view, the first byte's time and the page's did not change beyond the noise. The backend's CPU was the same on the light page. On the heavy one it was lower for the Go process (8.5% buffered, 7.8% in order) and the same for Laravel's PHP.

**With the system's buffers** it costs more. Raising them took off:

- the Go process's CPU per view: 19% on the light page buffered (in order no clear change), and 24 to 34% on the heavy one
- PHP's, with Mariner's end alone: 3% (buffered) and 6% (in order) on the heavy page
