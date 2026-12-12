# Mariner bench

Every server-rendering mode measured with the built package and CLI, and compared with a committed baseline: what a page view costs in CPU, how many views a second each mode serves within a p99 of 100 ms (its knee) with 1 to 8 worker processes, the Nitro module, the Laravel package on nginx and PHP-FPM, the Go and Python packages in front of the page endpoint, how the server starts, the page in Chromium, `sail dev`, and the sizes of what pages download and servers load.

The bench is a list of **scenarios**: one mode, one page, one worker count or PHP setup each, each done within **2 minutes**. k6 sends all the HTTP load.

The numbers themselves: [RESULTS.md](RESULTS.md), the committed baseline as tables.

```bash
pnpm --filter mariner-fe build              # the bench measures the built package and CLI
pnpm bench                                  # the fast check, about 3 min (exit 1 on a regression)
pnpm bench mariner.render.light.w1          # scenarios by id, prefix or glob: whole
pnpm bench 'mariner.*.light.w1' laravel.front-buffered
pnpm bench --list                           # what a run would have, with estimated times (--full, ids)
pnpm bench:capacity                         # the full set (about 2 h); --quick: 1 and 4 workers, short (about 40 min)
pnpm bench:update                           # the full set, then the baseline written (ids: those scenarios only)
pnpm bench:results                          # the baseline as markdown: RESULTS.md (a file: its tables)
pnpm bench --profile mariner.proxy-any-order.light.w1   # one scenario's hot spots, see Profiling
pnpm bench:ab save                          # before a change: keep the build to compare with
pnpm bench:ab --label <name>                # after it (built): before against after, see A/B
pnpm bench:pairs backend.go.json.light backend.go.buffered.light   # one scenario against another, see Pairs
```

Flags:

- `--quick`: short warm-ups, windows and ramps (a smoke run; never `--update`).
- `--parts cpu,verify,ramp`: the parts of the load scenarios to run (default: `cpu,ramp`; the fast check `cpu`, and `verify` for three).
- `--skip <patterns>`: leave scenarios out (comma-separated ids, prefixes or globs).
- `--foreign-margin <cores>`: how much more than the background the machine may do beside a scenario (default 1), see [Other work on the machine](#other-work-on-the-machine).
- `--rounds n`: in-process rounds (default 3; 1 with `--quick`).
- `--no-fail`: report regressions without exit 1. `--clean`: build the workspace again. `--force`: `--update` writes the baseline even with contaminated, failed or timed-out scenarios (their metrics left as they were for the last two).
- `--profile <id>`, `--profile-interval <µs>`: see [Profiling](#profiling).

The run writes `bench/results/latest.json` (in the baseline's format, with each scenario's status and time, the verify's checks and the knees), the same as markdown in `bench/results/latest.md` (see [Results as markdown](#results-as-markdown)), and `bench/results/known.json` (the last knee each scenario found: the next ramp's guide). All three are gitignored.

**One run at a time.** Every run holds the bench's lock: the directory `$TMPDIR/mariner-bench.lock`, made with `mkdir` (atomic), with the run's pid in it (`lib/lock.ts`). A second run prints one line and waits; a lock whose pid is gone (or that never got one in 10 s) is taken over; the run removes it when it exits, on Ctrl+C and SIGTERM too. A load you run by hand should hold it as well (`acquireBenchLock()` from a script): two loads on one machine measure nothing.

**What it needs.** k6 on the PATH (`brew install k6`; without it the HTTP scenarios are skipped, with a note). Playwright's Chromium for the browser scenarios, as the E2E tests. For Laravel's: `php-fpm` and `nginx` (Homebrew's), `composer install` in `integrations/laravel`; skipped, with a note, without them. For the backends': `go` on the PATH, Python 3.10+ (`BENCH_PYTHON`, else `python3`), and `git` for the `json` clients; skipped, with a note, without them.

## Scenarios

| Scenarios                                                           | What they measure                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sizes`                                                             | What a page downloads: `mariner-island.js` as the build writes it (raw and gzip, against its 4 KiB gzip limit), the Lighthouse and Helm cores minified as a production build makes them, each app's `navigator.js`, the shared packages (shown). What a server loads: each app's server module, the package's `server` (at startup and all of it), `nitro/runtime`, `nitro/proxy`, `nitro/render`                                                                                                                                                                                                                                                                                     |
| `in-process`                                                        | The proxy's HTML scanner and page reader on 50 KB and 500 KB pages fed in 16 KiB chunks (MB/s); `createMarinerRenderer().renderIslands` over the bench build: each app alone, three islands, ten, with the backend's `cargo` and without, the heavy apps at two sizes; `renderIslandsStream`'s first part and end; the kept renders (caching per microfrontend) over a copy of the build whose apps keep them (`ssr.cache` in its manifests and release records): a call whose cargo changes per run (`three-kept`: every island a miss) and calls with the backend's cargo and the heavy apps (`three-cargo-kept`, `ten-cargo-kept`, `heavy-kept`: every island a hit), each checked |
| `startup.w1`, `startup.w4`                                          | Mariner's server starting (one process, 4 workers): when it listens, when `/bench/_mariner/ready` first says 200, when the light page first comes back rendered (from the spawn), the first requests' times against the same requests warm. See [Startup](#startup)                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `mariner.{mode}.{page}.w{n}`                                        | Mariner alone in front of the bench's site (`sail serve --render --proxy <site> --workers n`): eight modes, two pages, 1, 2, 4 and 8 workers (2 and 8 in the full set only). The CPU per view at the page's fixed rate, the knee. See [Modes](#modes), [CPU per view](#cpu-per-view), [The knee](#the-knee)                                                                                                                                                                                                                                                                                                                                                                           |
| `hol.w1`, `hol.w4`                                                  | Head-of-line blocking: the light page streamed in any order, 60 a second, alone, then beside heavy pages at half the heavy page's knee (one k6 run, four k6 scenarios): its first byte's p50 and p99                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `browser.light`, `browser.slow`                                     | Chromium (headless, a fresh context per load, the median of 6; requests to other origins aborted) on the site's pages through Mariner (one worker): FCP, LCP, the last island's `mariner-island:mount`. Client-only, buffered, in order, in any order; `slow`: the slow app first (600 ms of render)                                                                                                                                                                                                                                                                                                                                                                                  |
| `nitro.node.light`, `nitro.cluster4.light`                          | The Nitro module's proxy (its server build, the server modules bundled), the light page buffered: the node preset, then node-cluster with 4 workers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `dev`                                                               | `sail dev --proxy` over the workspace's sources: its first rendered page (once per run), then its render endpoint (three islands) and the light page through it, at 50 views/s each (at 10 a second a render takes twice as long: the machine idles between views)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `laravel.alone.{page}`                                              | Laravel's workbench on nginx + PHP-FPM with no render call (`?ssr=0`): what PHP serves                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `laravel.front-{buffered,calls-app,any-order,in-order}.{page}.w{n}` | Laravel in front: nginx → PHP-FPM → the `mariner` middleware → `sail serve --render --workers n` (1 and 4): one call per page, one per app, streamed in any order, in order                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `laravel.mariner-{buffered,in-order,any-order}.{page}.w{n}`         | Mariner in front of Laravel: `sail serve --proxy <nginx> --workers n` → nginx → PHP-FPM, Laravel in its proxy mode (no call; the islands left `ssr`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `laravel.pipe-{buffered,in-order,any-order}.{page}.w1`              | Laravel in front on the page endpoint's pipe (`MARINER_PAGE_FORM=pipe`, a PHP-FPM pool of its own): the `mariner` middleware posts the page to `sail serve --render --workers 1` and sends the answer as it arrives, buffered, in order, in any order; for `bench:pairs` against `laravel.front-*`                                                                                                                                                                                                                                                                                                                                                                                    |
| `laravel.socket-{buffered,in-order}.{page}.w1`                      | Laravel in front over Mariner's Unix socket: as `laravel.front-*`, PHP's curl calling `sail serve --render --socket` on `mariner-bench-laravel.sock` in `BENCH_SOCKET_DIR` (`MARINER_RENDER_SOCKET`; Mariner's socket buffers at `--socket-buffer`'s default; nginx stays on TCP toward k6); for `bench:pairs` against `laravel.front-*`                                                                                                                                                                                                                                                                                                                                              |
| `laravel.socket-os-{buffered,in-order}.{page}.w1`                   | The same with Mariner's socket keeping the system's buffers (a Mariner of its own, `--socket-buffer off`; PHP's curl cannot set them); for `bench:pairs` against `laravel.socket-*`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `backend.{go,python}.{json,buffered,in-order,any-order}.{page}`     | A backend package in front of the page endpoint (see [Backends](#backends)): the Go or Python backend writes the light or heavy page with its package's helper and middleware, which sends it to `sail serve --render` (one worker); `json` the endpoint's JSON form (the package before the pipe), the others the pipe in each stream mode. The CPU per view of every party (the backend's the main one), the first byte and the view at p50, p95 and p99, the backend's peak memory, the knee                                                                                                                                                                                       |
| `cached.{off,local,redis}.{page}.w4`                                | Caching per microfrontend under load (see [Cached renders](#cached-renders)): Mariner in front of the site with 4 workers over a copy of the build whose apps keep their renders 20 s, the page's props varied over 300 values (`/kept/three?v=n`, `/kept/heavy?v=n`): renders not kept, kept in each process, kept in each process and in Redis (a `redis-server` of the bench's own, its CPU a party). The CPU per view of every party, island renders per view, the view at p50 and p95; CPU window only                                                                                                                                                                           |
| `cached.cost`                                                       | In this process, over Redis: the light and heavy pages rendered, replayed from the process's cache, replayed from Redis (a renderer whose own cache holds nothing, over records another wrote), a miss with and without Redis (the lookup and the write on top of the render): p50, p95 and this process's CPU a call                                                                                                                                                                                                                                                                                                                                                                 |

`pnpm bench --list --full` lists every id with its estimate. A metric's id is its scenario's, then what: `mariner.render.light.w1.cpu.mariner`, `.knee`, `.fixed.p50`; `startup.w4.ready`; `browser.light.buffered.fcp`. The ratios (`ratios.…`) are computed from them.

### A scenario's parts and its budget

A load scenario (Mariner's, Nitro's, Laravel's) runs in parts (`lib/load-scenario.ts`):

1. **Servers**: started, or reused from the scenario before (a pool keyed by what they are: `mariner:w4`, `php`, `nitro:node`; the runner stops the others first). Starting takes 1 to 3 s; Nitro's and the PHP stack's builds are done before the first scenario, outside the budgets. Then every worker and the site (or nginx and PHP) answer a probe within 25 ms, three in a row.
2. **CPU** (`cpu`): a warm-up at the page's fixed rate (10 s; the fast check 5, `--quick` 3), then the CPU window at that rate (15 s; 10; 6), see [CPU per view](#cpu-per-view).
3. **Verify** (`verify`, the fast check's): a window at 0.7 of the baseline's knee on this machine (8 s; 6; 4), retried once after the server settled; a check that passes or not (kept in `results/latest.json`; a failed one fails the run as a regression does).
4. **Ramp** (`ramp`): one k6 ramp, at most 60 s (Laravel in front's before PHP 8.5: 40 s; `--quick`: 25 and 20), stopped a little past the knee; see [The knee](#the-knee).
5. **Cool-down**: the probes again, at most 10 s (an overload leaves a backlog).

The other scenarios run whole. Every scenario has a **budget of 2 minutes**: past it, its k6 run is stopped, the scenario is marked `timed out` (what it measured until then is kept: a metric is recorded only when its part completed), its servers are stopped, and the run goes on. A run with a scenario that failed or timed out exits 1, and `bench:update` does not write the baseline (unless `--force`).

### The fast check, the full set

`pnpm bench` is the fast check: `sizes`, `in-process`, the CPU per view of the light page's main modes at one process (`mariner.{client-warm,rendered-warm,render,proxy-buffered,proxy-in-order,proxy-any-order}.light.w1`, `cpu`; the cold modes' bytes are the sizes' business), the verify of three of them (`render`, `rendered-warm`, `proxy-buffered`), and `browser.light`. About 3 minutes on the M5.

`pnpm bench:capacity` is the full set, every scenario whole (CPU and ramp): 105 scenarios, about 2 hours (`--list --full` estimates each; the run prints the estimate before it starts). `pnpm bench:capacity --quick` leaves out Mariner's 2 and 8 workers and shortens every part: 73 scenarios, about 40 minutes. Scenarios by id (`pnpm bench <id>…`) run whole too, with the full durations.

Measured on the M5 (2026-12-09, a busy machine: 1.5 to 6 cores of other work), each scenario's time against its estimate:

| Scenarios                                  | `--quick` (the quick full set) | The full set's estimate |
| ------------------------------------------ | ------------------------------ | ----------------------- |
| `sizes`                                    | under 0.1 s                    | 2 s                     |
| `in-process`                               | 7 s (the fast check's: 22 s)   | 30 s                    |
| `startup.w1`, `startup.w4`                 | 7 s each                       | 12 s                    |
| `mariner.*` (32 in the quick set, 64 full) | 18–35 s, 27 s on average       | 75 s                    |
| `hol.w1`, `hol.w4`                         | 17 s each                      | 34 s                    |
| `browser.light`, `browser.slow`            | about 5 s, 11 s                | 15 s, 38 s              |
| `nitro.node.light`, `nitro.cluster4.light` | 35 s, 22 s                     | 75 s                    |
| `dev`                                      | 16 s                           | 55 s                    |
| `laravel.alone.*`                          | 34–36 s                        | 76 s                    |
| `laravel.front-*` (16)                     | 14–30 s                        | 63 s                    |
| `laravel.mariner-*` (12)                   | 24–35 s                        | 76 s                    |
| `laravel.pipe-*` (6)                       | added after that run           | 63 s                    |

The quick full set took 32 minutes (73 scenarios; estimated 40), none near its budget; the fast check 2 minutes of scenarios (its load scenarios 15 s each, its estimate 3 minutes). A ramp that stops at its knee ends well before its 60 s, so the full set should come in under its estimate of 2 hours too.

## What it runs

The bench's workspace is a dir in the system's temp dir (`mariner-bench`). It holds copies of the playground's `ssr` fleet (tides: Vue, runtime cargo; logbook: React, inline cargo; buoy: plain JavaScript, runtime cargo) and three bench-only apps:

- `drift`, the slow app: its render waits `props.delay` ms (600 on the slow pages), and so does its client-only mount's `ready`.
- `ledger` (Vue, a `.vue` table) and `roster` (React, a table of row components), the heavy apps: `rows` rows, each doing `work` rounds of 32-bit arithmetic, the per-row compute of a table that aggregates and formats its data. No cargo. The pages fix the sizes (`lib/pages.mjs`): `work` 5000, and 100 rows (`MEDIUM_ROWS`) or 500 (`HEAVY_ROWS`): about 5 ms or 25 ms of render per page on the M5. The sizes are constants on purpose: a render that got slower is what the bench should catch.

Each copy's `node_modules` links the playground app's packages, so its Vite caches are its own. The built CLI builds the workspace into `dist/bench` (`sail build -n tides,logbook,buoy,drift,ledger,roster --rootBase bench`), again only when the package's `dist/` or an app changed, or with `--clean`. The Nitro servers are built in `nitro/` (node preset) and `nitro-cluster/` (node-cluster) there; the PHP stack in `$TMPDIR/mariner-bench-php`. Nothing is installed into the workspace, and nothing in `playground/` is written.

Every server under test is a child process (production mode, except `sail dev`) on a port of its own, 4970 to 4999:

| Port | Server                                                                                                                        |
| ---- | ----------------------------------------------------------------------------------------------------------------------------- |
| 4970 | the bench's site (`servers/site.mjs`): static pages whose islands carry `ssr`, as Laravel's proxy mode leaves them            |
| 4973 | the Nitro module's proxy (node preset) in front of 4970                                                                       |
| 4974 | `sail dev --proxy http://localhost:4970` over the workspace (its render endpoint too)                                         |
| 4978 | `sail serve --render --proxy http://localhost:4970 --workers <n>` (secret `bench-secret`): Mariner's scenarios, the browser's |
| 4979 | the Nitro module's proxy, node-cluster preset (4 workers), in front of 4970                                                   |
| 4980 | the startup scenarios' `sail serve` (started again and again)                                                                 |
| 4990 | nginx, in front of PHP-FPM (a unix socket): Laravel's workbench                                                               |
| 4991 | `sail serve --render --proxy http://localhost:4990 --workers <n>`: Laravel's render service and Mariner in front of it        |
| 4981 | the Go backend (`servers/go/`, `net/http` with the Go package's middleware), in front of 4983                                 |
| 4982 | the Python backend (`servers/python/`, ASGI under uvicorn with the Python package's middleware), in front of 4983             |
| 4983 | `sail serve --render --workers 1` (secret `bench-secret`): the backends' page endpoint                                        |

The site's pages, from `lib/pages.mjs`: `/three` (one island of each app: the light page), `/ten`, `/slow` (drift first, then the three), `/heavy` (ledger and roster at 500 rows: the heavy page), `/medium` (100 rows), `/mixed`, each also as `/{page}/in-order` and `/{page}/any-order` (with `Mariner-Stream`); `/client` and `/client-slow` (the islands without `ssr`); `/data.json`. Each page carries about 6 KB of the site's own text. `BENCH_SITE_DELAY_MS=n` holds every answer of the site n ms (see [Noise](#noise)).

## The load: k6

One script, `k6/views.js` (plain JavaScript for k6 2.x), runs every load: the runner writes a plan (JSON: the views, k6's own scenarios, which view each runs, the ramp's buckets, a cap) and reads `handleSummary`'s JSON back (`lib/k6.ts`). One k6 process per run of a plan, `--quiet`, its VUs sized for the rate (a view in flight 500 ms at a fixed rate before any is dropped; a ramp's 250 ms at its top, at most 600 VUs, about 0.25 MB each); `dropped_iterations` (views k6 could not start: no VU free) is read per scenario and shown.

- **A view** is what the servers do for one page view: one request (a page, a render call) or several (the page and its scripts), sent together (`http.batch`, up to 64 per host) and timed from the first's start to the last's end (each request's `blocked` + `connecting` + `duration`). A streamed page's first byte (`http_req_waiting`) is recorded too.
- **A failure**: a request that errs (a reset, a timeout of 2 s), another status than expected (a revalidation's `304`), or a page or render call without every island's rendered HTML (`{app}-status`) or the page's end: a page whose islands fell back is a failure, however fast.
- **Arrival rate, open loop**: `constant-arrival-rate` for a fixed rate, `ramping-arrival-rate` for a ramp. A slow server still gets the next view on time (from a free VU), so a backlog shows in the times.
- **Several loads in one run** are k6 scenarios with `startTime`s: head-of-line blocking runs its probe and its heavy pages that way, one process.
- k6 resolves `localhost` to 127.0.0.1 while Node's servers listen on `::1` only (macOS): the plan dials the address that answers, the `Host` header kept as `localhost:{port}`.

**Checked against the old generators.** Before they were removed, three cells were measured both ways on the M5 (Node 26): the CPU per view at the same fixed rate agreed within 2–12% (render light 1.00/0.97 ms against k6's 1.03/1.11; proxy buffered light 1.47/1.52 against 1.49/1.34; render heavy 29.3/29.7 against 29.8/29.3); the capacities within 5–10% (render light 3,500 views/s against knees of 3,560, 3,392 and 3,680; proxy buffered light 1,750 against 1,840, 1,696 and 1,696; render heavy 39 against 39 and 39).

## Modes

For each, a view is what the servers do for one page view, on the light page (the three apps, about 0.3 ms of render) and the heavy one (ledger and roster at 500 rows, about 25 ms):

| Mode              | A view                                                                                                                                                                                                                                                                                     |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `client-cold`     | The islands mount in the browser, nothing rendered: the names-only `importmap.js`, `mariner-island.js`, each app's `navigator.js` (logbook's filled per request, `no-store`), every module they import (the shared packages, the chunks), each runtime app's `cargo-data.js` (tides, buoy) |
| `client-warm`     | The same with a warm cache: the immutable files not asked, the `no-cache` ones revalidated (`If-None-Match`, a `304`), the per-request ones again                                                                                                                                          |
| `rendered-cold`   | The render call a backend makes (`POST /bench/_mariner/render`), then what the page it wrote asks for: the pinned `navigator-[hash].js` of each island (logbook's with `?mariner_cargo=page`), the stylesheets, their modules. No cargo request: the page embeds it                        |
| `rendered-warm`   | The render call, then the same with a warm cache                                                                                                                                                                                                                                           |
| `render`          | The render call alone                                                                                                                                                                                                                                                                      |
| `proxy-buffered`  | The page through `sail serve --proxy` (`/three`, `/heavy`), then the page's warm requests                                                                                                                                                                                                  |
| `proxy-in-order`  | The same, streamed in order (`/three/in-order`); its first byte too                                                                                                                                                                                                                        |
| `proxy-any-order` | The same, streamed in any order (`/three/any-order`); its first byte too                                                                                                                                                                                                                   |

The browser's requests are found, not listed: the bench fetches each file once, reads the modules' imports with Rolldown's parser (`importSpecifiers`, as the link step does) and follows them under `/bench/`; each file's `Cache-Control` says whether a warm view asks for it (`immutable`: no; `no-store`, or no `ETag`: again; else revalidated).

## CPU per view

What a view costs in CPU is what ranks the modes and what catches a slower code path: it moves far less than a knee. At the page's **fixed rate** (`FIXED_RATE`: the light page 400 views/s, the heavy page 15; Laravel's scenarios `laravelRate`: 200 and 15, 50 for the light page before PHP 8.5, see [Laravel](#laravel)), after the warm-up, the bench reads `ps` for each party's process tree (Mariner's server and its workers; the site; PHP-FPM, nginx) before and after the window, and on macOS each process's counters (`lib/rusage.py`, see [A/B](#ab-measuring-a-change)), and divides by the views k6 completed in it:

- `{id}.cpu.mariner` (Nitro's `.cpu.nitro`): ms per view, gated (±25%) where the window held at least 200 ms of it (`ps` counts in 10 ms steps) and the views kept the SLO at that rate;
- `.cpu.site`, `.cpu.php`, `.cpu.nginx`: the other parties' (shown); `.cpu.total` (shown);
- `{id}.instructions.mariner` (and every other party's): millions of instructions per view (macOS only), gated for the main party (±15%, a floor of 0.05 M) where the window had at least 1,000 views (the light page's; fewer carry the server's idle work, its timers and the state reread once a second, over too few views: the heavy page's client-warm read 4.7 to 6.1 M in four runs) and they kept the SLO. The same work retires the same instructions whichever core ran it at whatever clock, so this moves far less than CPU time: between two runs of every mode on the M5, ±4% for the rendered, render and proxied modes where their CPU per view moved up to 26% (an A/A run's windows: ±0.7% on the render call), ±7% for the cold modes (every file sent: their I/O). A busy machine reads fewer, never more: behind, the server takes several requests a turn of the event loop (the cold modes read about half, 12 to 14 M against 24 to 28, with 4 to 8 cores of other work). So the baseline must come from a quiet machine, and a busy run reads as `faster`. It misses what makes the same instructions slower (cache misses, memory layout), which CPU per view still catches;
- `.connections`: the new connections a view made between the stack's servers (Laravel's scenarios: PHP's render calls to Mariner, Mariner's calls to nginx; shown), counted in Mariner's processes: `servers/connections.mjs`, preloaded like the profiler, counts the sockets each process accepted and opened (Node's `net.server.socket` and `net.client.socket` diagnostics channels) and writes them when the bench sends it SIGWINCH (`lib/connections.ts`). Not the system's lists: on macOS 27 `netstat` lists no socket at all to a process pnpm 12 started (an ad-hoc signed binary), and its counters (`netstat -s`) read 0; `lsof` sees only open sockets;
- `.rss`: the main party's resident memory after the window, MB (shown); `.peak`: its peak physical footprint over its life, MB (macOS's `lifetime_max_phys_footprint`, through `rusage.py`; the backends' scenarios, whose server starts fresh for each, so the peak is the scenario's; shown);
- `.fixed.p50` (gated, ±25%, a floor of 0.25 ms), `.fixed.p95` and `.fixed.p99` (shown): the views' times at that rate; `.fixed.ttfb.p50`/`.p95`/`.p99` for a streamed page and the backends' pages;
- `.bytes`: what a view sends the browser (one worker; shown).

**Read it at one rate only.** A view costs more when the server idles between views (timers, the event loop waking, GC with nothing to amortize it over): the same mode reads more ms per view at 15 views/s than at 400. So every mode compared on a page is read at that page's one rate, and a number from another rate is not comparable: each reading records its rate, and the comparison leaves out one whose baseline was read at another (`not compared`). The knee never gives CPU numbers.

The run ends with a table per page: each mode's CPU per view (Mariner + the site), Mariner's instructions per view, its p50 at the fixed rate and its knee at 1 and 4 workers (2 and 8 too when the run had them); then Laravel's setups the same way (PHP + nginx + Mariner). [RESULTS.md](RESULTS.md) has the baseline's.

## The knee

How many views a second a mode serves with 99% of them within 100 ms and at most 0.1% failed: its capacity. One k6 `ramping-arrival-rate` run per scenario, from a tenth of its ceiling to the ceiling (Laravel in front: see [Laravel](#laravel)), at most 60 s:

- the **ceiling**: twice the knee the scenario expects (the last one it found, `results/known.json`, else the baseline's, else a default from an earlier search), so a ramp reaches the knee about halfway; the heavy page's rendered modes at least 50, 100, 150 and 250 views/s at 1, 2, 4 and 8 workers (about 25 ms of render a view), and 1.5 times the knee. A ramp that found no knee makes a lower bound (`≥` in the tables), and the next run's ramp goes twice as high.
- the views are counted per second **by when they were sent** (a tag per bucket: the rate offered then), each bucket's views, failures and views over 100 ms;
- the **knee** is the first sliding window (at least 2 buckets and 100 views, at most 10 buckets: a slow ramp's windows are longer) with more than 1% of its views over 100 ms (its p99 over the SLO) or more than 0.1% failed (502s count), at the rate offered when the window began. `{id}.knee` (views/s, gated ±40% up to 4 workers), with the p50 and p99 of the window before it (`.knee.p50`, `.knee.p99`, shown);
- a knee in the ramp's **first window** says only that the knee is at or under where the ramp began: an upper bound (`≤` in the tables, not gated), and the next run's ramp expects half of it;
- the run **stops itself** a little past it: a bucket with half its views slow or failed (a threshold with `abortOnFail`, from the first bucket expected to hold 20 views), so an overload costs a second or two, not the rest of the ramp.

**How stable it is.** Two quick ramps right after each other on the M5 (25 s each) agree within a few percent: render light 3,392 and 3,680 views/s, proxy buffered light 1,696 and 1,696, render heavy 39 and 39. Runs hours apart on a busy machine (1.5 to 6 cores of other work, 24 GB of swap in use) move the light page's knees far more: render light 3,996 then 3,101, the Nitro module's 1,840 then 2,620, Mariner in front of Laravel 948 then 1,623; the heavy page's stay within 10% (35 to 40 at one process in every rendered mode and setup). A knee moves more than CPU per view (the machine's other work, GC, the kernel's queues), which is why its tolerance is ±40%, why the fast check verifies a knee at 0.7 of the baseline's instead of searching for it, and why the baseline must come from a quiet machine.

**What it does not say.** k6 and the site run on the same machine as the server under test: at 8 workers they compete for the cores (8 workers' knees are shown, not gated). The listen queue caps the knees past a few thousand requests a second per listener (see [The system's TCP limits](#the-systems-tcp-limits)).

## Laravel

Laravel as a production site runs it (`lib/php-stack.ts`): **nginx** in front of **PHP-FPM** (a static pool of 8 children, OPcache on with no timestamp checks, Composer's optimized autoloader: a class map, about a quarter of PHP's CPU per page less than without), the package's workbench in a Testbench skeleton built in `$TMPDIR/mariner-bench-php` (once per run, outside the budgets). The light page is the package's preview (tides, logbook and buoy with `@mariner`, buoy's cargo from `Mariner::cargo()`, promo client-only); the heavy page the bench's (ledger and roster). Every party's CPU is read: PHP-FPM's master and children, nginx's master and workers, Mariner's server and workers.

**Connections.** On PHP 8.5+ the package keeps its connections to Mariner between requests (`curl_share_init_persistent()`, one share per PHP-FPM child; `mariner.reuse_connections`, on by default): a page view opens none. The CPU window counts them (`.connections`: Laravel in front, the ones Mariner accepted from PHP; Mariner in front, the ones it opened to nginx): 0.000 a view in every window on the M5 (a kept connection is made again after 60 s, a few a minute for 8 children), against exactly 1 per render call without the share (1.000 buffered, 3.000 with a call per app). There the light page's fixed rate is 200 views/s (about a sixth of its knee, as Mariner alone's 400 is), the heavy page's 15, and the ramps are the other scenarios' (from a tenth of the ceiling to twice the knee expected, at most 60 s): knees of 1,757 (buffered), 1,375 (a call per app) and 1,737 (Mariner in front) views/s at one Mariner process, PHP-FPM's backlog the limit (nginx's `connect() … failed (61: Connection refused)`), no longer the ports.

`BENCH_PHP_REUSE=0` switches the share off (the package's `MARINER_REUSE_CONNECTIONS=false` in Laravel's environment): what reusing is worth, and the path below. Its PHP is recorded as `8.6.0, connections not reused`, so its numbers are never compared with a run that reused them.

**TIME_WAIT, before PHP 8.5 (or with `BENCH_PHP_REUSE=0`).** PHP's curl opens a connection per render call and closes it with the request: each holds a port in TIME_WAIT for 30 s (macOS: 2 × `net.inet.tcp.msl`), of 16,384 ephemeral ports. Past them a connect waits, PHP-FPM's children wait in it, its backlog fills and nginx answers 502 to every page. So there (by the PHP-FPM binary's version: `lib/php-stack.ts` `phpReusesConnections`), Laravel in front's scenarios:

- run their CPU window at a lower fixed rate (light 50 views/s, heavy 15: a light page with one call per app opens 3 connections a view);
- wait before the CPU window, only as needed, until its connections fit in the free ports (what the scenario before left in TIME_WAIT);
- cap the ramp at **12,000 new connections** (`CONNECTION_CAP`), waiting for ports only as needed (at most 30 s, within the budget), else fewer. Under the cap a light page's normal ramp would not reach its knee, so the ramp is made **steeper and shorter around the knee it expects**: from 0.6 to 1.6 times it, over as long as the cap allows (about 23 s for a call per page at 1,250 views/s; about 4 s with a call per app).

What the cap costs, from a quick run on the M5: with a call per page (buffered, in order, in any order) a ramp holds the light page up to 1,300–1,700 views/s, so a knee shows when it is at most about 40% above the one expected; above that the cap ends the ramp first and the knee is a lower bound (`≥ 1515` and `≥ 1550` at one worker in that run), which the next run's ramp starts from. A call per app opens three connections a view: 4,000 views, a ramp of 5 to 13 s, after up to 19 s waiting for the ports the scenario before left in TIME_WAIT, and its knee is a bound either way (`≥ 720` at one worker, `≤ 600` at four): read its CPU per view, not its knee. The heavy page needs a few hundred views: the cap costs it nothing.

A ramp goes by the larger of what the scenario expects and what its CPU window counted: a stack that opens 0.1 connections a view or more where none were expected (a libcurl without a shared connection cache) has its ramp capped the same way, with a `⚠ more than expected` line.

The free ports come from `netstat`'s list of sockets in TIME_WAIT (`lib/ports.ts`), where it gives one. On macOS 27 it lists nothing to a process pnpm 12 started (an ad-hoc signed binary; `node` run from a shell gets the list), so there the bench goes by its own notes: each churning window and ramp holds the connections it counted for TIME_WAIT's length. That counts only the bench's own: a run right after another one that churned (or after `composer test` against a server) may find fewer ports than it thinks.

Laravel's metrics (CPU, times, knees) are compared only with the same PHP version.

## Startup

`startup.w1` and `startup.w4` spawn `sail serve --render --proxy <site>` (one process, `--workers 4`) on port 4980, three times each (`--quick`: two), and take the medians:

- `.listen`: from the spawn until the port takes a connection (with `--workers`, each worker warms before it listens: the server modules imported);
- `.ready`: until `/bench/_mariner/ready` says 200 (it says 503 `{"status":"warming"}` before); a build without the probes answers 404, and the line says `ready unavailable`;
- `.page`: until the light page first comes back rendered;
- `.first`: that first page's time; `.first10.p50`/`.max`: the next ten (each on a new connection: with workers, each goes to the next one); `.warm.p50`: the same ten after 3 s of pages at 100 a second.

`listen`, `ready` and `page` are gated (kind `startup`, ±50%, a floor of 25 ms); the rest is shown.

## Other work on the machine

A knee or a CPU reading taken beside a build, a test run or a video is the machine's, not Mariner's. A developer's machine is never idle (an emulator, browsers, chat, the editor: 0.4 to 1.2 cores on the M5), so:

- when the run starts, the bench samples the processes outside its own tree for 3 s (`ps`'s CPU times, `lib/cpu.ts` `foreignLoad`; the kernel left out: it carries the bench's own loopback traffic): the **background**, in the header with the busiest processes and in the results' machine (`machine.foreign`, `machine.background`);
- before each scenario, 200 ms: over the background plus a **margin** (`--foreign-margin`, 1 core) the scenario waits, up to a minute, with one line naming the busiest (once a wait ran out, the next scenarios run at once until the machine is under the bound again);
- while each scenario runs: what the others used is kept (`foreign`), and past the bound the scenario is **contaminated**: its metrics are reported as `contaminated (other work)`, never as regressions, its check is not counted, and its knee is not kept for the next ramp. `bench:update` refuses to write a baseline with contaminated scenarios (exit 1) unless `--force`.

The header also says the memory: what is available (macOS: free, inactive, speculative and purgeable pages; Linux: `MemAvailable`) and the swap in use, with a warning under 1 GB available (a server that pages measures the disk). Both are in the results' machine (`machine.memory`).

## The system's TCP limits

Three settings of the system cap what a knee can show, whatever Mariner does:

- the listen queue: `kern.ipc.somaxconn` on macOS (128 by default, and every `listen()` gets at most that: Node asks for 511), `net.core.somaxconn` on Linux (4096). Connections that arrive while the event loop is busy wait in it; past it the kernel turns them away (a reset, `EPIPE`, a SYN retried a second later). With 128, past a few thousand requests a second per listener that is the limit measured;
- how long a closed connection holds its port: TIME_WAIT, 2 × `net.inet.tcp.msl` on macOS (15,000 ms by default: 30 s), 60 s on Linux;
- the ports clients get: `net.inet.ip.portrange.first`–`last` on macOS (49152–65535: 16,384), `net.ipv4.ip_local_port_range` on Linux. With 30 s each, about 550 connections a second can be opened and closed for as long as a run lasts: what caps Laravel in front before PHP 8.5.

The bench records them in the machine's fingerprint and prints them in its header, with a warning when the listen queue is under 1024. A baseline taken with other values is from another machine as far as knees go: they are not compared and not verified (CPU per view still is: the limits do not change what a view costs).

To measure past them on a Mac, raise them until the next reboot (the bench never changes a system setting):

```bash
sudo sysctl -w kern.ipc.somaxconn=4096 net.inet.tcp.msl=1000
```

Then take a baseline of its own: one taken with the defaults is not compared with it.

## Profiling

```bash
pnpm bench --profile mariner.proxy-any-order.light.w1
pnpm bench --profile laravel.mariner-buffered.light.w1 --profile-interval 200
```

It runs that one scenario's warm-up and CPU window at its page's fixed rate (never at the knee) with `lib/profile-agent.mjs` preloaded into every process of Mariner's server (`NODE_OPTIONS=--import …`; `node:cluster` passes it to the workers, no product code changes). After the warm-up the bench sends each process SIGUSR2: the agent starts `node:inspector`'s sampling CPU profiler (every 100 µs, `--profile-interval`), its sampling heap profiler (every 32 KiB allocated on average, `BENCH_PROFILE_HEAP_BYTES`; the objects already collected counted too: what makes the GC's work) and an event-loop delay histogram; at the window's end, SIGUSR2 again: each process writes `bench/results/profiles/{id}-{role}-{pid}.cpuprofile`, `.heapprofile` and `.loop.json`. A profiled run records no metric. Mariner's and Laravel's load scenarios can be profiled (Laravel's: Mariner's server, not PHP).

What it prints (`lib/profile.ts`, also in `{id}-summary.json`), per view where it says so (the window's views divide):

- **By package, self time**: the function on top of the stack, grouped (`mariner-fe`, each app's server module and cargo, `node internals`, a dependency, GC, V8). Most of a request is Node's own work (building a `Request`, writing headers, `stat`), which this leaves in one bucket.
- **By owner**: each sample charged to the nearest Mariner or app function on its stack: its own code and the Node and library code it called. `node internals, not under Mariner` is what no Mariner or app function asked for (the HTTP parser, the socket, timers); GC and V8 have no stack.
- **mariner-fe by owned time**: the functions to optimize, with their self time beside it (owned much more than self: the cost is in what it calls).
- **mariner-fe by total time**: everything under a function, the apps' renders included, each sample counted once per function (recursion too).
- **Allocations**: the bytes sampled per view, by owner and by function.
- **Everything by self time**, and each process's **event loop** (delay p50/p99/max, use).

VS Code opens the `.cpuprofile` and `.heapprofile` files (its flame and table views); so does [speedscope](https://www.speedscope.app) (the CPU) and Chrome's DevTools (both). Mariner's frames are in `dist/` as built (obuild keeps the names, no source maps): `dist/_chunks/node-adapter.mjs:357` is that line of the built file.

## A/B: measuring a change

The regression bench gates CPU per view at ±25%, and most optimizations are worth a few percent. `bench:ab` measures one: the build before the change against the build after it, in alternating CPU windows on the same machine, minutes apart, at one rate.

```bash
pnpm --filter mariner-fe build && pnpm bench:ab save    # before the change: keeps bin/, dist/ and package.json
# … the change, then
pnpm --filter mariner-fe build
pnpm bench:ab                                           # the optimization set
pnpm bench:ab mariner.render.light.w1 --profile         # one scenario, with its profiles compared
pnpm bench:ab --label sha256-web-crypto                 # kept in bench/history/: commit it with the change
pnpm bench:ab --history                                 # the labeled runs, oldest first
```

- **The copy** (`results/ab/before/`, gitignored): the package's `bin/`, `dist/` and `package.json` (its own scope, so its `mariner-fe/…` imports resolve in it; the dependencies come from the package's `node_modules`, up the tree). `pnpm-workspace.yaml` leaves `bench/results/` out of the workspace: a `package.json` under `packages/**` would otherwise become a project, and the next `pnpm` command would link the workspace's `mariner-fe` to it. `save` says when `src/` changed after the last build.
- **The windows**: each on a server started fresh with that build's CLI (the scenario's own code: `sail serve` on its port, Laravel's nginx and PHP-FPM kept, a backend scenario's backend the working tree's), warmed 4 s, then 6 s measured at the scenario's rate (its own when it has one, as Python's light page, else the page's: light 400 views/s, heavy 15; Laravel's setups at the same rates, well under their knees; `--rate`, `--window <s>` to try others). A scenario's pairs go before, after, then after, before, … (a drift over the run cancels out); a window whose views broke the SLO measured an overload, and its pair is left out.
- **The measure: instructions per view.** CPU time is a poor one for a few percent: macOS moves a process that is busy part of the time between its performance and efficiency cores and changes their clocks, so the same build's CPU per view moved ±8% from window to window in an A/A run on a busy M5. The instructions a process retires do not depend on the core or the clock: `lib/rusage.py` reads them (with the cycles, the CPU time and its share on the performance cores) for each process of Mariner's tree from macOS's `proc_pid_rusage` (RUSAGE_INFO_V6, one's own processes need no privileges: what `/usr/bin/time -l` prints), through `python3`'s `ctypes`, before and after each window. The A/B's verdict is Mariner's instructions per view; its CPU per view (the same counters, to the nanosecond) and the performance cores' share are shown beside it. A change that makes the same work faster without fewer instructions (memory layout, cache misses) shows in the CPU only: read both. Elsewhere (Linux, no `python3`) the measure is CPU time from `ps`. Below the verdict, every measure of the windows as `bench:pairs` gives it (each party's CPU and instructions, the stack's CPU, the first byte and the view at p50 and p95: `AbScenario.measures`), each with its interval: a change of latency, such as a streamed page's first byte, is read there.
- **The answer**: each pair's change, `after / before − 1`; their mean with a 95% interval over the pairs (Student's t): `faster` or `slower` when the whole interval is on one side of 0, else `no clear change`. 4 pairs (3 with `--profile`), `--pairs n`; each scenario within 2 minutes. Saved and after builds with the same files are an A/A run: the noise of the machine, worth one before believing a small change.
- **`--profile`**: then one profiled window of each build, compared per view by owned time and allocations (`lib/profile.ts` `diffProfiles`: a function found by its name and file, its line moved or not). One window each: where the change went, not the measure.
- **The scenarios it takes**: Mariner's load scenarios, Laravel's with Mariner's server and the backends' (`MARINER_LOAD`).
- **The optimization set** (no ids): `mariner.client-warm.light.w1`, `mariner.rendered-warm.light.w1`, `mariner.render.light.w1`, `mariner.proxy-buffered.light.w1`, `laravel.mariner-buffered.light.w1`, `mariner.rendered-warm.heavy.w1`: about 11 minutes.
- **What it compares**: Mariner's server. Both builds serve the same bench build (the workspace, built by the package's CLI): code the apps bundle (the adapters, Lighthouse, Helm) is not compared.
- **The record**: `results/ab/latest.json`; with `--label`, `bench/history/{date}-{label}.json` too (tracked): the optimizations one by one, each with its pairs, interval and profile comparison.

## Pairs: comparing two scenarios

`bench:ab` compares two builds of Mariner on one scenario; `bench:pairs` compares two scenarios of one setup that differ in one parameter, on one build: a backend package's client before and after a change of protocol, say.

```bash
pnpm bench:pairs backend.go.json.light backend.go.buffered.light --pairs 5 --label go-json-vs-buffered-light
pnpm bench:pairs backend.python.json.heavy backend.python.in-order.heavy
pnpm bench:pairs laravel.front-in-order.light.w1 laravel.pipe-in-order.light.w1   # Laravel's two forms
BENCH_SOCKET_DIR=/tmp/bs pnpm bench:pairs laravel.front-buffered.heavy.w1 laravel.socket-buffered.heavy.w1   # TCP against the socket
BENCH_SOCKET_DIR=/tmp/bs pnpm bench:pairs backend.go.in-order-socket-os.heavy backend.go.in-order-socket.heavy   # the socket's buffers
```

- **The windows**: the same as the A/B's (`lib/ab.ts` `abOrder`: before, after, after, before, …), at one rate (the scenario's, else the page's: light 400 views/s, heavy 15; `--rate`), warmed 4 s (`--warmup`), each long enough for about 1,000 views (6 to 15 s; `--window`). The servers both scenarios use stay up for the whole run (Mariner, warm, as a deployment's); the others start fresh for each window (the backend, so its peak memory is that window's; Laravel's two forms each have a PHP-FPM pool of their own, `php` and `php-pipe`). Every view's first byte is measured, a buffered page's too (`ScenarioContext.firstByte`), so both scenarios measure alike.
- **The measures**, per view: each party's CPU and instructions (macOS's counters, see [A/B](#ab-measuring-a-change)), the stack's CPU, the first byte's and the whole view's p50 and p95, the main party's peak memory (Laravel's scenarios: PHP's, every process of its pool, `LoadTarget.memory`, while Mariner stays up). Each measure's change is the mean of the pairs' `after / before − 1` with a 95% interval (Student's t over the pairs, `lib/pairs.ts`), `lower` or `higher` when the whole interval is on one side of 0, else `no clear change`. A window whose views broke the SLO is left out with its pair. 5 pairs (`--pairs`).
- **The record**: `results/pairs/latest.json`, with `--label` also `results/pairs/{date}-{label}.json` (gitignored); one line per window as it runs, then a table of the measures.

## Backends

The `backend.*` scenarios put a backend package of `integrations/` in front of the page endpoint (`lib/backends.ts`, `scenarios/backends.ts`): the backend writes the bench's light page (`/three`) or heavy page (`/heavy`) with its template engine and the package's island helper (each island `ssr`), its middleware posts it to `sail serve --render` (port 4983, one worker, the secret), and k6 reads the answer. One view is the page alone; the islands rendered, the page's end, else a failure.

- **Go** (port 4981): `servers/go/main.go`, `net/http` and `html/template` with the Go package's `Handler` and `marinerIsland`, built per client in the workspace (`backends/go/json-{revision}` and `backends/go/tree`: a `go.mod` with a `replace` to the package's source; again only when it changed).
- **Python** (port 4982): `servers/python/app.py`, an ASGI app with Jinja2 under uvicorn (one process, h11) wrapped in the Python package's `MarinerASGIMiddleware`, in a venv of the workspace (`backends/python/venv`: `uvicorn`, `Jinja2` and the package's `asgi` extra (aiohttp) pinned, the package on `PYTHONPATH`). One uvicorn process is one core: its light page's rate is 200 views/s. Its clients also name the ASGI path's client: `backend.python.{buffered,in-order,any-order}-threads.{page}` the call and each wait in worker threads (the package without its extra), `-aiohttp` the extra's (the default the others use).
- **The clients**: `json` is the package as of commit 78c191d, taken from git (`git archive`; `BENCH_JSON_REVISION` for another), posting the page endpoint's JSON form; `buffered`, `in-order` and `any-order` are the working tree's package on the pipe with that `MARINER_STREAM`. Go's `buffered-socket` and `in-order-socket` (`backend.go.*-socket.*`) are the same over Mariner's Unix socket: the render server also listens on `mariner-bench-render.sock` in `BENCH_SOCKET_DIR` (default the OS temp dir; `sun_path` allows about 100 bytes, so a short dir), and the package gets `MARINER_RENDER_SOCKET`; both ends raise the socket's buffers to 128 KiB where the system's are lower (their defaults). `buffered-socket-os` and `in-order-socket-os` keep the system's buffers at both ends (`MARINER_RENDER_SOCKET_BUFFER=off`, and a render server of their own with `--socket-buffer off`).
- The CPU window reads each party (the backend main, Mariner beside it), the backend's peak memory and the connections it opened to Mariner (Mariner's accepted: a kept connection opens none a view). In the full set (`pnpm bench:capacity`), not the fast check; no baseline yet: compare them with `bench:pairs`.

## Cached renders

The `cached.*` scenarios (`scenarios/cached.ts`) measure caching per microfrontend (`ssr: { cache }`) under load, and what a store shared between processes (`--cache-store`) changes. Mariner (`sail serve --render --proxy <site> --workers 4`, port 4975) serves a copy of the bench build whose manifests and release records give every `ssr` app `ssr.cache = { maxAge: 20 }` (`lib/workspace.ts` `keptCopy`). The site's `/kept/three?v=n` and `/kept/heavy?v=n` are the light and heavy pages with props that differ by `n` (`lib/pages.mjs` `variedIslands`); each view asks one at random of 300 (`ViewPart.variants` in the k6 plan), so each island has 300 keys. The light page carries the light apps' cargo as a backend embeds it (`cargoScript`: each app's built `cargo.mjs` run once by the site, `--cargo`), so the keys repeat; with a cargo run per page view they would not (its values hold the time).

- **The setups**: `off` (`--render-cache off`: every island rendered), `local` (each process's own cache, `--render-cache 256m`, large enough that nothing is dropped before its time) and `redis` (the same, then `--cache-store redis://127.0.0.1:4976`: a `redis-server` started empty for the scenario, `--save '' --appendonly no`, its dir in the workspace; missing: the scenario is skipped).
- **The steady state**: the warm-up is 40 s (twice `maxAge`), so every key has been rendered and has expired once before the CPU window; the rates are 400 views/s (light) and 40 (heavy). With W processes each keeping its own, a key a process asks λ times a second is rendered about once per `maxAge` in each process that asks it; with the store, once per `maxAge` in all of them: the heavy page's renders a view drop the most, the light page's renders cost little either way.
- **The measures**: every party's CPU and instructions a view (Mariner, the site, Redis), the island renders each view had made (`{id}.renders`: `servers/connections.mjs` with `BENCH_COUNT_RENDERS=1` counts each run of the render global for an island's scope, in every process), the view's p50 and p95. No ramp. Compare two setups with `pnpm bench:pairs cached.local.heavy.w4 cached.redis.heavy.w4`: each window starts both servers fresh (their keys differ), Redis's CPU is in the stack's total and shown apart (no `before` to compare it with).
- **`cached.cost`**: one call at a time in the bench's process (`createMarinerRenderer` over the copy, a Redis of its own): the page rendered (`cache: false`), replayed from the renderer's own cache, replayed from Redis (a renderer whose cache is too small for any record, over records another renderer wrote), and a miss with and without Redis (new props each call: the lookup and the write on top of the render); p50, p95 and this process's CPU a call.

## Where to optimize

What the profiles and the numbers said so far (light page, one process; self time, before the owned view: `--profile` again re-ranks them), by how much a fix could win:

- Done: **Laravel's render calls opened a connection each** (PHP keeps none between requests). On PHP 8.5+ the package now shares connections per FPM child (`curl_share_init_persistent()`): new connections per view from 1.00 to 0.007, Mariner's CPU per view about 30% less, no 502s at 1,000 views/s.
- **A heavy render blocks every other request of its process.** A view's scripts and stylesheets wait behind other views' 25 ms renders on the same event loop: on the heavy page at one process the render call alone keeps its p99 under 100 ms up to about 40 views/s, the render call with the cold page's 13 files only up to 14 (quick run, 2026-12-09); at 4 workers the render call reached 147 and the modes with files 39 to 66. Serving the immutable files from a CDN or another process, or rendering off the main thread (worker threads), would let the files through; so would a render that yields.
- **The fetch adapter** (`serve/node-adapter.ts`: `toRequest`, header names, `writeResponse`) about 6% of Mariner's CPU, and undici's `webidl` and `createDependentSignal` under it about 5%: a request's `Request`/`Headers`/`AbortSignal` built per request.
- **The proxy's HTML scanner** (`proxy/html.ts`) about 6% on a proxied page.
- **The render endpoint's body and JSON** (reading, `JSON.parse`, `checkRenderInput`, `JSON.stringify` of the answer) about 6% of a render call.
- **GC**: 3.6–5.8%.
- **`encodeContext`** per call: 2–2.4% (base64url JSON of the releases, cargo and state, written even when the caller never sends it back).
- **A `stat` per static file** (the files' `ETag`s): 2.4–3.7% of a client view; a cache of the dir's tags until the next state reread would remove it.
- **SHA-256 in JavaScript** per view (the release choice's seed and the render secret's constant-time check): 1.3–3.5%; `node:crypto`'s `timingSafeEqual` and a native hash where Node is there.
- **The import map rebuilt per request**: 1.4%; it changes only with the releases.
- Done, in the bench's apps: tides' cargo made an `Intl.DateTimeFormat` per run (4–10% of a runtime-cargo view); it makes it once now (`playground/tides/src/tides.ts`).
- Deployment, not code: Composer's optimized autoloader is about a quarter of PHP's CPU per page (the bench uses it, as production should; the docs should say so).

## Regressions

A gated metric that moved past its kind's tolerance in the wrong direction is a regression, and the run exits 1; past it the other way it shows as `faster`; an ungated one past its tolerance shows as `slower (not gated)`. A run with more than 160 metrics (the full set) shows only the rows that moved, with a count of the others.

| Kind         | Tolerance | Floor (a change under it never counts) | Gated                                                                                                                        |
| ------------ | --------- | -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| size         | ±1%       | 16 B                                   | the sizes (the shared packages shown)                                                                                        |
| in-process   | ±20%      | 10 µs                                  | the p50s, the scanner's MB/s                                                                                                 |
| http         | ±25%      | 0.25 ms                                | a fixed rate's p50 (and a streamed page's first byte)                                                                        |
| cpu          | ±25%      | 0.05 ms                                | Mariner's (Nitro's) CPU per view                                                                                             |
| instructions | ±15%      | 0.05 M                                 | Mariner's (Nitro's, PHP's for Laravel alone) instructions per view (macOS), windows of 1,000 views                           |
| capacity     | ±40%      | 5 views/s; 1 ms for its times          | the knees up to 4 workers                                                                                                    |
| browser      | ±35%      | 8 ms                                   | FCP, LCP, the last mount                                                                                                     |
| dev          | ±50%      | 1 ms                                   | the p50s                                                                                                                     |
| startup      | ±50%      | 25 ms                                  | listen, ready, the first rendered page                                                                                       |
| laravel      | ±35%      | 0.5 ms                                 | Mariner's CPU per view, the p50s (with the same PHP only)                                                                    |
| ratio        | ±35%      |                                        | a few: ten islands against three, the backend's cargo against a run, the SSR page's last mount against the client-only one's |

The comparison is `lib/compare.ts`, a pure function with unit tests (`compare.test.ts`, with `k6.test.ts`, part of `pnpm test`).

The baseline records its machine: CPU, cores, platform, architecture, Node and PHP, the OS, the TCP limits, the background and the memory. On another machine (another CPU, core count, platform or Node major) only sizes and ratios are compared (not knees, CPU or instructions, kinds `capacity`, `cpu` and `instructions`: they depend on the cores, and the instructions on the CPU and Node), and the verify is skipped. With other TCP limits the knees are neither compared nor verified. Metrics of the baseline the run did not measure are counted in one line (`missing`): scenarios the run left out, and the old suites' ids, which `bench:update` drops.

## Updating the baseline

Update it when a change moves a number on purpose (a feature that costs, a speed-up, a dependency upgrade), then commit `baseline.json` with that change and say why.

`pnpm bench:update` runs the full set (about 2 hours on the M5) and merges per scenario: a scenario that ran replaces every metric it had, the others keep theirs, ids no scenario has any more (the old suites': `http.`, `proxy.`, `capacity.`, …) are dropped, and the ratios are computed again. `pnpm bench:update <ids>` updates only those scenarios. A `--quick` run never writes it; nor one with a contaminated, failed or timed-out scenario, unless `--force`.

What it needs:

- the package built (`pnpm --filter mariner-fe build`) from the commit to measure, with no build or test run beside it;
- Node 26 (the `.nvmrc`: the baseline's machine fingerprint has the Node major), k6, Chromium, PHP-FPM, nginx, Composer;
- a quiet, plugged-in machine: no dev servers, emulators, builds or test runs; as few browser tabs as you can; `caffeinate -i` on a Mac; at least a few GB of memory available, no heavy swapping;
- the TCP limits it should be compared under (the defaults, or the raised ones above: say which in the commit).

It writes [RESULTS.md](RESULTS.md) with the baseline: commit both.

## Results as markdown

[RESULTS.md](RESULTS.md) is `baseline.json` as tables (`lib/results-md.ts`), in this order:

- the lead tables a run ends with, a section each: each mode of each page at one process (CPU ms per view by party and in all, Mariner's instructions per view, the p50 at the page's fixed rate, a streamed page's first byte instead) with its knee by worker count; then Laravel's setups;
- every load scenario a row, by family (Mariner's server, Nitro, Laravel): its rate, its CPU window's readings (CPU per party, instructions, RSS, p50 and p99, first byte, connections per view, the bytes of a view) and its knee with the window before it;
- every other metric by family (sizes, in-process, startup, head-of-line blocking, the browser, `sail dev`, the ratios), with whether it is gated;
- what the baseline still holds of the suites before the scenarios (the next `bench:update` drops it);
- the last update's notes: failed, skipped and contaminated scenarios, the verify's checks.

Marks: `≥` a knee the ramp did not reach (a lower bound), `≤` one below the ramp's start, `†` a streamed page's first byte, `!` a scenario that ran beside other work, `·` not measured. `bench:update` writes it with the baseline, every run writes its own results the same way into `results/latest.md` (with its links), and `pnpm bench:results <file> [--out <file>|-]` writes any bench file's. A test (`lib/results-md.test.ts`) fails when RESULTS.md is not what `pnpm bench:results` writes from `baseline.json`: after changing either, or the tables, run it again.

## Noise

To check that the bench catches a slowdown, hold every answer of the site: `BENCH_SITE_DELAY_MS=2 pnpm bench 'mariner.proxy-*.light.w1'` raises every proxied view's time by 2 ms (their fixed-rate p50s regress). Or add CPU to every request of the servers under test (`sail serve` and the Nitro servers, not the site): `BENCH_SERVER_SPIN_MS=1 pnpm bench` (a busy wait of 1 ms per request, `servers/slowdown.mjs`, preloaded with `NODE_OPTIONS`) raises every view's CPU by about 1 ms per request in it and fails the verify.

p99s move up to 2× from run to run (one slow view in a window is a p99), which is why they are shown and not gated. A run beside other work moves the times past their tolerances: re-run before believing a regression, and never update the baseline from such a run.

## Files

- `run.ts`: the runner (the plan, the lock, the header, the budgets, the guard, the comparison, the files). `ab.ts`: `bench:ab` (save, the pairs, the record). `pairs.ts`: `bench:pairs`. `results.ts`: `bench:results`.
- `scenarios/`: `index.ts` (every scenario in the full set's order, the fast check, the patterns), one module per family: `sizes.ts`, `in-process.ts`, `startup.ts`, `mariner.ts` (the modes and head-of-line blocking), `browser.ts`, `nitro.ts`, `dev.ts`, `laravel.ts`, `backends.ts`, `cached.ts`.
- `k6/views.js`: the one k6 script.
- `lib/`:
  - `scenario.ts`: what a scenario is and gets, the server pool, ids and globs;
  - `load-scenario.ts`: a load scenario's parts (CPU window with its instructions and connections, verify, ramp and knee, the connection cap, profiling);
  - `k6.ts` (+ test): plans, `runK6`, the summary, the knee;
  - `views.ts`: the modes' views, found by crawling;
  - `config.ts`: paths, ports, durations;
  - `workspace.ts`: the copies, the slow app, the heavy apps, the build and its stamp;
  - `servers.ts`: the site, Mariner's server, Nitro's, `sail dev`, the cached scenarios' server and its Redis; `php-stack.ts`: nginx, PHP-FPM and their Mariner server; `processes.ts`: children, waits, ports;
  - `cpu.ts` (+ test): `processTreeCpu(pids)` from `ps`, `processTreesUsage` (macOS's counters through `rusage.py`: instructions, cycles, CPU time on the performance cores), the foreign load; `foreign.ts`: the guard;
  - `machine.ts`: the fingerprint (TCP limits, memory); `ports.ts`: the sockets in TIME_WAIT, by their ends (`listed` false where netstat lists none); `connections.ts` (+ test): the servers' connection counts and island renders;
  - `lock.ts`: the bench's lock;
  - `profile-agent.mjs`, `profile.ts` (+ test): `--profile` (self, owned and total time, allocations, the comparison of two profiles);
  - `ab.ts` (+ test): `bench:ab`'s order, its statistics over the pairs, the history's lines; `pairs.ts` (+ test): `bench:pairs`' measures, changes and lines;
  - `backends.ts`: the Go and Python backends (the clients, their builds and venv, their servers);
  - `load.ts`: one request, its whole answer (checks and probes);
  - `pages.mjs`: the site's pages (the cached scenarios' varied ones and their cargo scripts) and the scanner's;
  - `ratios.ts`, `compare.ts` (+ test), `report.ts` (the comparison, the lead tables), `results-md.ts` (+ test): a bench file as markdown, `stats.ts`.
- `servers/site.mjs`: the bench's site; `servers/slowdown.mjs`: `BENCH_SERVER_SPIN_MS`'s busy wait; `servers/connections.mjs`: the connection counter (and the island renders with `BENCH_COUNT_RENDERS=1`); `servers/php/`: nginx's and PHP-FPM's config templates; `servers/go/`, `servers/python/`: the backends.
- `baseline.json`: the committed numbers; `RESULTS.md`: the same as tables. `history/`: the labeled A/Bs (committed with their changes). `results/`: each run's, the A/B's copy and profiles (gitignored).
