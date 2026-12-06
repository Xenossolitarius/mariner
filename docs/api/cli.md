# CLI Reference

The Mariner CLI is available as `sail` (alias `sail-cli`) after installing `mariner-fe`. It is built on Commander.js, with [Clack](https://github.com/bombshell-dev/clack) prompts.

```bash
sail --help          # the commands, environment variables and examples
sail build --help    # one command's options, with examples
```

## Guided Setup

Run `sail` with no arguments in a terminal and it walks you through a run:

```
┌   sail   Working in: /path/to/workspace
│
◆  What do you want to do?
│  ○ Create an app (sail create)
│  ● Dev server (sail dev)
│  ○ Build (sail build)
│  ○ Serve a build (sail serve)
│  ○ Generate types (sail generate)
│  ○ Link a merged build (sail link)
│  ○ Write import map (sail map)
│  ○ Check the workspace (sail doctor)
└
```

It then asks only what the command needs:

| Command    | Questions                                                                     |
| ---------- | ----------------------------------------------------------------------------- |
| `create`   | its own: name, folder, framework, language, fleet, shared dependencies, cargo |
| `dev`      | fleet, apps, port, HTTPS                                                      |
| `build`    | fleet, apps, SSR, import map, public URL                                      |
| `serve`    | dist directory (must hold a build), port                                      |
| `generate` | fleet, apps                                                                   |
| `link`     | dist directory                                                                |
| `map`      | dist directory, public URL                                                    |
| `doctor`   | none                                                                          |

The app picker filters as you type (by app, fleet or folder); <kbd>Space</kbd> or <kbd>Tab</kbd> toggles an app, <kbd>Enter</kbd> confirms. Apps without a navigator are listed, disabled. With a single app there is nothing to pick. A port in use is replaced by the next free one, and a busy or invalid port is refused. A question whose [environment variable](#environment-variables) is set (`SAIL_PORT`, `SAIL_FLEET`…) is skipped.

Before the command starts, the flow prints the command line that does the same without prompts:

```
└  ↳ next time: sail dev -f shared-vue -p 3001
```

Every answer is remembered per workspace (in `node_modules/.mariner/sail-choices.json`) and preselected next time, including the command itself (not `create` or `doctor`, which you run once in a while: the next run preselects `dev` again). <kbd>Ctrl</kbd>+<kbd>C</kbd> or <kbd>Esc</kbd> cancels without running anything (exit code 130).

Without an interactive terminal (piped output, `CI` set, `TERM=dumb`), plain `sail` runs `sail dev` and never prompts.

## Common Options

`dev`, `build` and `generate` share these options:

| Option                    | Description                                                      | Env              | Default |
| ------------------------- | ---------------------------------------------------------------- | ---------------- | ------- |
| `-a, --all`               | Select every app (with `--fleet`: grouped by that fleet)         | —                | —       |
| `-n, --navigator <names>` | Select apps by name: `app1`, `app1,app2`, or the flag repeated   | —                | —       |
| `-f, --fleet [fleet]`     | The apps of a fleet from `fleet.config.json` (no name: pick one) | `SAIL_FLEET`     | —       |
| `-m, --mode <mode>`       | Vite mode (loads `.env.{mode}`)                                  | `SAIL_MODE`      | varies  |
| `-b, --rootBase <base>`   | Base path prefix for URLs                                        | `SAIL_ROOT_BASE` | `''`    |
| `-y, --yes`               | Never prompt: take the last choices, or the defaults             | —                | —       |

`-t, --threads` belongs to `build` and `generate`; `--json` to `build`; `-d, --debug` and `-o, --open` to `dev`. With [shell completion](#sail-completion), Tab completes the app, fleet and mode names.

`--rootBase` is a path without surrounding slashes: `/mfe/` and `mfe` are the same. Pass the same value to `build`, `serve` and `map`.

### Navigator Selection

The selection priority is:

1. `--all` — selects everything (`--navigator` is ignored, with a warning)
2. `--navigator <names>` — the named apps (`-n app1,app2`)
3. `--fleet <name>` — the apps of the named fleet
4. A workspace with a single app selects it
5. No flags — in a terminal, a prompt for the fleet, then the apps (preselected from the fleet, or from the last run); with `--yes`, the last selection (or every app); otherwise the command fails and names the flags to pass

`--fleet` with `--all` or `--navigator` groups the selected apps by that fleet (its `shared` or `isolated` mode).

### Prompts and `--yes`

Every prompt has a flag that answers it, and a command never prompts without an interactive terminal. After a prompt, the command prints its command line for next time (`↳ next time: sail build -n app1,app2`) and remembers the answer.

`-y, --yes` never prompts: where a prompt would ask, it takes the last answer (or the default) and prints the command line it ran (`↳ --yes ran: sail dev -n app1`).

### Wrong Values

A wrong value is caught before anything starts, and the message names the flag to fix it:

| Mistake                         | In a terminal                                                 | Otherwise (exit code 1)                                                                |
| ------------------------------- | ------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `-n ap1` (no such app)          | "did you mean app1?", then the app picker, filtered           | `Error: No app "ap1", did you mean app1?` + `Name apps with sail dev --navigator …: …` |
| `--fleet shared-veu`            | "did you mean shared-vue?", then the fleet picker             | `Error: No fleet named "shared-veu" … did you mean shared-vue? (fleets: …)`            |
| `-p 3000` when the port is busy | "Port 3000 is in use. Use 3001 instead?" (`--yes`: uses it)   | `Error: Port 3000 is in use on localhost` + `Pass a free port: sail dev --port 3001`   |
| `sail biuld`, `--prot`          | `error: unknown command 'biuld'` + `(Did you mean build?)`    | the same                                                                               |
| `-p abc`                        | `error: option '-p, --port <port>' argument 'abc' is invalid` | the same                                                                               |

An invalid `fleet.config.json` is ignored with a warning that names the fleet and the key (`"shared-vue.mode" must be one of: shared, isolated`); a fleet that lists an app the workspace does not have is reported with the closest name.

### Environment Variables

Options with an `Env` entry take their default from a `SAIL_*` environment variable; a flag on the command line wins. The help lists them (`env: SAIL_PORT`).

| Variable          | Option         | Commands                                 |
| ----------------- | -------------- | ---------------------------------------- |
| `SAIL_FLEET`      | `--fleet`      | dev, build, generate                     |
| `SAIL_MODE`       | `--mode`       | dev, build, generate                     |
| `SAIL_ROOT_BASE`  | `--rootBase`   | dev, build, generate, serve, map, doctor |
| `SAIL_PORT`       | `--port`       | dev, serve, doctor                       |
| `SAIL_HOSTNAME`   | `--hostname`   | dev, serve, doctor                       |
| `SAIL_PUBLIC_URL` | `--public-url` | build, map                               |
| `SAIL_DIST`       | `--dist`       | serve, map, doctor                       |
| `SAIL_THREADS`    | `--threads`    | build, generate                          |
| `SAIL_OPEN`       | `--open`       | dev                                      |

```bash
SAIL_PORT=4000 SAIL_FLEET=shared-vue sail dev --all
```

The prefix is `SAIL_`, not `MARINER_`: Vite exposes `MARINER_*` variables to the apps' code (`import.meta.env`), and CLI settings should not end up there.

`NO_COLOR` turns colors off and `FORCE_COLOR` on; without a terminal the output is plain text (no logo, boxes or spinners).

### Exit Codes

| Code  | Meaning                                                                 |
| ----- | ----------------------------------------------------------------------- |
| `0`   | Success (and the servers' normal exit); warnings alone exit `0`         |
| `1`   | An error: a wrong value, nothing selected, no build to serve, a failure |
| `130` | A prompt was canceled (<kbd>Ctrl</kbd>+<kbd>C</kbd>, <kbd>Esc</kbd>)    |

### Worker Threads

Commands that use a worker pool (`build`, `generate`) default to:

```
threads = Math.min(Math.floor(os.cpus().length / 2), 4)
```

Half of your CPU cores, capped at 4, and never more threads than apps to build on their own. Override with `-t`:

```bash
sail build --all --threads 8
```

### Debug Mode

The `-d` or `--debug` flag of `sail dev` starts it with the request log on:

```bash
sail dev --all --debug
```

Each request is logged with the app (or fleet) that answered it, the file it was routed to, the status and the time (`[app1] GET /app1/navigator.js → /navigator.ts 200 18 ms`). Useful for diagnosing routing in multi-app setups. In a terminal, <kbd>l</kbd> turns the request log on and off while the server runs.

---

## sail create

Create an app from a template: Vue, React or plain JavaScript (`vanilla`), in TypeScript or JavaScript.

```bash
sail create [name] [options]
```

| Option                | Description                                                              | Default          |
| --------------------- | ------------------------------------------------------------------------ | ---------------- |
| `--framework <name>`  | `vue`, `react` or `vanilla`                                              | asked            |
| `--ts`, `--js`        | TypeScript or JavaScript (`--language ts\|js` too)                       | `ts`             |
| `--fleet <fleet>`     | Join a fleet of `fleet.config.json`                                      | no fleet         |
| `--new-fleet <fleet>` | Start a new fleet with the app in `fleet.config.json`                    | —                |
| `--fleet-mode <mode>` | The new fleet's mode: `isolated` or `shared`                             | `isolated`       |
| `--shared <packages>` | Dependencies to share by URL (`shared` in `mariner.config`): `vue,pinia` | none (bundled)   |
| `--cargo`             | Add a sample `cargo` file and its `useCargo()`                           | no cargo         |
| `--dir <path>`        | The app's folder                                                         | next to the apps |
| `-y, --yes`           | Never prompt: the defaults for what the flags leave out                  | —                |

In a terminal, `sail create` asks what the flags leave out, in this order:

1. **Name**: lowercase letters, digits, `-` and `_` (it is the folder, the package name, the URL `/{name}/navigator.js` and the `navigator:{name}` import). A name another app has is refused.
2. **Where**: by default next to most of the existing apps (`playground/my-app` in this repository), inside the working directory (where `sail` finds apps), not in `node_modules` or `dist`, not inside another app, and new or empty.
3. **Framework**, then **language** (the last ones you picked are preselected).
4. **Fleet**: none, one of `fleet.config.json`'s fleets, or a new one (its name, then its mode).
5. **Shared dependencies** (Vue: `vue`, `pinia`; React: `react`, `react-dom`): shared by URL from `/_shared/`, see [Shared Dependencies](../guide/shared-dependencies). None: each app bundles its own.
6. **Cargo**: a sample `cargo.ts` and the component reading it with `useCargo()`.

Without a terminal (or with `--yes`) nothing is asked: the name and `--framework` are required, and everything else takes its default. A missing one fails naming the flag:

```
Error: Pick a framework
Run sail create <name> --framework vue|react|vanilla (in a terminal, plain sail create asks)
```

### What It Writes

| File                   | Vue                                  | React                                                  | Vanilla                               |
| ---------------------- | ------------------------------------ | ------------------------------------------------------ | ------------------------------------- |
| `package.json`         | `vue`; `@vitejs/plugin-vue`          | `react`, `react-dom`; `@vitejs/plugin-react`           | —                                     |
| `mariner.config.ts`    | `defineMarinerConfig()`, the plugin  | `defineMarinerConfig()`, the plugin                    | `defineMarinerConfig()`               |
| `navigator.ts`         | `createVueNavigator(createApp(App))` | `createReactNavigator(createRoot, createElement(App))` | `defineNavigator({ mount, unmount })` |
| component              | `src/App.vue`                        | `src/App.tsx`                                          | `src/app.ts`                          |
| `cargo.ts` (`--cargo`) | ✓                                    | ✓                                                      | ✓                                     |

TypeScript apps also get a `tsconfig.json` (as the playground apps have it, including the workspace's `.mariner/mariner.d.ts` for `navigator:` imports), `src/vite-env.d.ts`, `typescript` and a `typecheck` script: `tsc --noEmit`, or for Vue `golar tsc --noEmit` with a `golar.config.ts` on TypeScript 7 (`vue-tsc --noEmit` before 7). JavaScript apps get `.js` files and no TypeScript.

Every `mariner.config` uses `defineMarinerConfig()`: it keeps the navigator's exports in a build (a plain object would build an empty `navigator-[hash].js`).

**Versions** follow the workspace, so a new app installs what the others run: for each package, the range most apps declare (`catalog:` and `workspace:*` included), else the workspace root's `package.json`, else `catalog:` when pnpm's catalog has it, else the version this `mariner-fe` is tested with. `mariner-fe` itself is `workspace:*` in the Mariner repository and `^` the running version elsewhere. A shared package brings the peers it needs (`pinia`: `@vue/devtools-api`).

**`fleet.config.json`** is edited as text: the app is appended to the fleet's `apps` in the list's own style (on one line, or one name per line), a new fleet is added last at the file's indentation, and the rest of the file stays as written. The result is checked against the fleet schema before it is written; a file that is not valid already is never changed (`sail doctor` shows what is wrong with it).

**Nothing is overwritten.** Every file is created with an exclusive write: a file in the way stops it, and on any error everything it wrote is removed again and `fleet.config.json` restored.

### Output

In a terminal, a box with the files, what to run next and the command line that creates the same app without prompts:

```
└  Created playground/created-vue (Vue · TypeScript)

╭─ created-vue ────────────────────────────────────────────────────────────────────────╮
│  playground/created-vue                                                              │
│    + package.json                                                                    │
│    + mariner.config.ts                                                               │
│    + navigator.ts                                                                    │
│    + src/App.vue                                                                     │
│    + cargo.ts                                                                        │
│    + tsconfig.json                                                                   │
│    + src/vite-env.d.ts                                                               │
│    + golar.config.ts                                                                 │
│                                                                                      │
│  fleet.config.json: created-vue joins test                                           │
│                                                                                      │
│  Next:                                                                               │
│    pnpm install                                                                      │
│    sail dev -n created-vue                                                           │
│                                                                                      │
│  Without prompts:                                                                    │
│    sail create created-vue --framework vue --fleet test --shared vue --cargo --yes   │
╰──────────────────────────────────────────────────────────────────────────────────────╯
```

Without a terminal, the same as plain lines (`Created playground/my-app (Vue · TypeScript): package.json, …`, `Next: pnpm install, then sail dev -n my-app`). Install from the workspace root when the workspace lists the folder (`pnpm-workspace.yaml`'s `packages`, `package.json`'s `workspaces`), else in the app's folder; `sail create` warns when `pnpm-workspace.yaml` does not list it.

```bash
sail create my-app --framework vue --yes                       # Vue + TypeScript, next to the other apps
sail create shop --framework react --js --fleet standalone --yes
sail create panel --framework vue --shared vue,pinia --cargo --yes
sail create widget --framework vanilla --new-fleet widgets --fleet-mode shared --yes
```

---

## sail dev

Start the development server.

```bash
sail dev [options]
```

| Option                    | Description                              | Env              | Default       |
| ------------------------- | ---------------------------------------- | ---------------- | ------------- |
| `-p, --port <port>`       | Server port (a busy one: see below)      | `SAIL_PORT`      | `3000`        |
| `-h, --hostname <host>`   | Server hostname                          | `SAIL_HOSTNAME`  | `localhost`   |
| `--https`                 | Serve over HTTPS with a self-signed cert | —                | `false`       |
| `-m, --mode <mode>`       | Vite mode (loads `.env.{mode}`)          | `SAIL_MODE`      | `development` |
| `-a, --all`               | Run every app                            | —                | —             |
| `-n, --navigator <names>` | Run these apps (`app1,app2`)             | —                | —             |
| `-f, --fleet [fleet]`     | Run a fleet's apps                       | `SAIL_FLEET`     | —             |
| `-b, --rootBase <base>`   | Base path prefix for serving             | `SAIL_ROOT_BASE` | `''`          |
| `-d, --debug`             | Log every request (<kbd>l</kbd> toggles) | —                | `false`       |
| `-o, --open [url]`        | Open a page in the browser once ready    | `SAIL_OPEN`      | —             |
| `-y, --yes`               | Never prompt                             | —                | —             |

A port in use is checked before the servers start: in a terminal, `sail dev` offers the next free one; with `--yes` it takes it; otherwise it fails and names a free port to pass.

### Ready Output and Shortcuts

Once the server listens, `sail dev` prints the dev server URL and, per app, its mode (`isolated` or its shared fleet) and navigator URL, plus the shared packages built so far. In a terminal that is a box followed by the shortcuts; otherwise plain lines (`Mariner Dev: http://localhost:3000`, then one line per app), and stdin is never read.

Every log line starts with a timestamp and the app it is about (`14:02:11 [app1] hmr update /src/App.vue`); `[_shared]` is the shared dependencies builder and `[mariner]` the dev server itself. See [The Dev Console](../guide/dev-server#the-dev-console).

| Key | Action                                                                     |
| --- | -------------------------------------------------------------------------- |
| `h` | List the shortcuts                                                         |
| `o` | Open the `--open` page, or the dev index page                              |
| `u` | Print the apps and URLs again                                              |
| `r` | Restart the Vite servers (reloads every `mariner.config`; same port, apps) |
| `t` | Generate types for the TypeScript apps (`.mariner/mariner.d.ts`)           |
| `l` | Turn the request log on or off                                             |
| `c` | Clear the screen                                                           |
| `q` | Quit (<kbd>Ctrl</kbd>+<kbd>C</kbd> too)                                    |

### Open

`--open` with no value opens the dev index page; with a URL (`--open http://localhost:5500/`) your host page; with a path (`--open /demo/`) a page on the dev server. `SAIL_OPEN` sets the same (`SAIL_OPEN=1` for the index page, `SAIL_OPEN=0` for none). `BROWSER` names the program to open it with; `BROWSER=none` opens nothing.

### Dev Index Page

`http://localhost:3000/` (`/{rootBase}/` with `--rootBase`) answers a small HTML page listing the apps, their mode and navigator URLs, and the shared packages. It mounts nothing.

### How It Works

1. Scans the workspace for `mariner.config.{ts,js}` files
2. Loads fleet config from `fleet.config.json` (if present)
3. Selects apps from the flags, or with a prompt in a terminal
4. Groups apps by fleet (isolated or shared mode)
5. Creates a raw `node:http` (or `node:https`) server
6. Mounts one Vite dev server per app (isolated) or per fleet (shared) in middleware mode
7. Routes incoming requests to the correct Vite server based on URL path

### HTTPS

The `--https` flag creates a self-signed certificate using [`selfsigned`](https://github.com/jfromaniello/selfsigned) (loaded only for `--https`):

```bash
sail dev --https
```

- Certificate is cached at `node_modules/.mariner/_pem.key`
- RSA 2048 / SHA-256, valid for `localhost`, `localhost.localdomain`, `lvh.me`, `*.lvh.me`, `127.0.0.1` and `::1`
- 30-day validity, automatically renewed when expired
- Browser will show a security warning (accept or add to trust store)

### URL Pattern

Navigators are served at:

```
http(s)://hostname:port/{appname}/navigator.js
```

Examples:

```
http://localhost:3000/app1/navigator.js
http://localhost:3000/shared/navigator.js
https://localhost:3000/app1/navigator.js  (with --https)
```

With `--rootBase`:

```
http://localhost:3000/mybase/app1/navigator.js
```

Apps of a shared fleet have the same URL. The fleet's Vite server itself is mounted at `/{rootBase}/_fleet/{fleet}/`.

### CORS

The dev server allows all origins with permissive CORS headers. `OPTIONS` requests return `204 No Content`.

---

## sail build

Build microfrontends for production.

```bash
sail build [options]
```

| Option                    | Description                                                              | Env               | Default      |
| ------------------------- | ------------------------------------------------------------------------ | ----------------- | ------------ |
| `-m, --mode <mode>`       | Vite mode                                                                | `SAIL_MODE`       | `production` |
| `--ssr`                   | Build for SSR mode (cargo loaded per request)                            | —                 | `false`      |
| `--import-map`            | Stable pointers to hashed modules, and an import map, instead of linking | —                 | `false`      |
| `--public-url <url>`      | Origin the files are served from, for the import map and CSS asset URLs  | `SAIL_PUBLIC_URL` | —            |
| `-a, --all`               | Build every app                                                          | —                 | —            |
| `-n, --navigator <names>` | Build these apps (`app1,app2`)                                           | —                 | —            |
| `-f, --fleet [fleet]`     | Build a fleet's apps                                                     | `SAIL_FLEET`      | —            |
| `-t, --threads <n>`       | Number of worker threads                                                 | `SAIL_THREADS`    | auto         |
| `-b, --rootBase <base>`   | Base path prefix for output                                              | `SAIL_ROOT_BASE`  | `''`         |
| `--json`                  | Print the build report as JSON on stdout (the progress goes to stderr)   | —                 | —            |
| `-y, --yes`               | Never prompt                                                             | —                 | —            |

### Progress

In a terminal, a live task list: the running builds with their time and last lines of output, the apps waiting for a thread, then a row per app as it ends with its entry size, gzip size and time (`✔` built, `▲` with warnings listed under it, `✖` failed with its output kept), the shared dependencies with the link step (or with `--import-map`, the import map), and `└  Done in 4.8 s · 1 warning`. Without a terminal: plain lines, one per app on stdout, warnings and failures on stderr. An app that fails does not stop the others; the shared dependencies, the link step and the import map are then skipped and the build exits `1`. See [Building: Progress and Summary](../guide/building#progress-and-summary).

### JSON Report

```bash
sail build --all --json > build.json
```

stdout carries one JSON document, the report (apps with their entry size, gzip size, files, time, warnings; the shared dependencies; the link step; the import map; totals), and nothing else: the logo, the frame and the progress go to stderr. The exit code is the same as without `--json`. The shape is described in [Building: JSON Report](../guide/building#json-report); its TypeScript type is `BuildReport` from `mariner-fe`.

### Output

```
dist/{rootBase}/{appname}/navigator.js             # The navigator: what a page loads, at a stable URL
dist/{rootBase}/{appname}/mariner-manifest.json    # Entry, files, integrity, navigators, shared deps, pins
dist/{rootBase}/{appname}/.vite/manifest.json      # Vite asset manifest
dist/{rootBase}/{appname}/cargo.js                 # Only with --ssr (if cargo.ts exists)
dist/{rootBase}/_shared/                           # Shared dependencies (if any app has `shared`), content-hashed
```

Last, the build links the dist dir: every import of a shared package, in every app of `dist/{rootBase}/` and in `_shared/`, names the package's content-hashed module. One `<script type="module" src="/app1/navigator.js">` loads an app and everything it imports, with no import map.

With `--import-map`, `navigator.js` is a pointer (`export * from "./navigator-[hash].js"`) to the hashed `navigator-[hash].js`, each shared module gets a pointer too, and `importmap.json`/`importmap.js` map the pointers to the hashed files.

See [Building for Production](../guide/building#build-output) for the files, [Shared Dependencies](../guide/shared-dependencies) and [Import Maps](../guide/import-maps).

### SSR Flag

When `--ssr` is set:

- `useCargo()` reads the default export of `/{appname}/cargo-data.js` instead of baked data
- Cargo files are built separately to `dist/{appname}/cargo.js` for the serve server, which answers `cargo-data.js` per request

### Public URL

`--public-url https://cdn.example.com` makes the import map's URLs and the asset URLs in CSS absolute, for pages on another origin. It must be an origin only (a path goes in `--rootBase`); anything else fails before the build starts. JavaScript keeps its URLs, which resolve against the module.

### Build Modes

**Isolated fleet / no fleet:**

- Each app built independently in a worker thread
- Apps built in parallel for speed
- Cross-app imports (`navigator:*`) rewritten to external URLs

**Shared fleet:**

- Single Vite build with multiple entry points
- Common code extracted into the `chunks/` directory
- Intra-fleet imports bundled together
- Cross-fleet imports remain external

After the apps, shared dependencies are built into `_shared/` and the dist dir is linked (with `--import-map`: the import map is written). Missing navigators or shared packages, and apps whose declared range does not accept the shared version, are reported as warnings.

### CSS Handling

All CSS is injected into the DOM at runtime via `vite-plugin-css-injected-by-js`. No separate CSS files are produced. This ensures a single-file deployment model.

### Assets

Vite emits static assets as `[name]-[hash].[ext]` and inlines files under 4 KiB; `public/` files are copied unhashed. See [Building: Assets](../guide/building#assets).

---

## sail serve

Start a production server for built navigators, with cache headers and per-request cargo.

```bash
sail serve [options]
```

| Option                  | Description                                              | Env              | Default     |
| ----------------------- | -------------------------------------------------------- | ---------------- | ----------- |
| `-p, --port <port>`     | Server port (a busy one: as in `sail dev`)               | `SAIL_PORT`      | `3000`      |
| `-h, --hostname <host>` | Server hostname                                          | `SAIL_HOSTNAME`  | `localhost` |
| `-b, --rootBase <base>` | Base path for serving                                    | `SAIL_ROOT_BASE` | `''`        |
| `--dist <dir>`          | Build output directory (served from `{dist}/{rootBase}`) | `SAIL_DIST`      | `dist`      |
| `-y, --yes`             | Never prompt (take the next free port)                   | —                | —           |

### Prerequisites

Run `sail build` (with `--ssr` for per-request cargo) before `sail serve`. Without `{dist}/{rootBase}`, `sail serve` exits with code 1 and says to build first or pass `--dist`.

### How It Works

At startup:

1. Scans `{dist}/{rootBase}` for app directories with `navigator.js`
2. Reads the app manifests and `_shared/mariner-shared.json` to learn which files are content-hashed
3. Registers `/{appname}/cargo-data.js` for every app with a `cargo.js`

On each request to `/{appname}/cargo-data.js`:

1. Imports and runs the app's `cargo.js` with a cache-busting timestamp
2. Answers `export default {...}` with `Cache-Control: no-store`
3. If cargo fails: answers `export default null` (non-fatal)

Every other request under `/{rootBase}/` is a file from the dist directory, read from disk per request: content-hashed files with `Cache-Control: public, max-age=31536000, immutable`, everything else (`navigator.js`, pointers, import map, manifests) with `no-cache`. CORS headers are set on every response.

### Independent Deployment

You can rebuild a single app without affecting others:

```bash
sail build --ssr --navigator app1
# Deploy dist/app1/, dist/_shared/ and the files the link step rewrote (with --import-map: the import map)
# Navigator and cargo changes are served on the next request, without a restart
```

::: tip
Restart the serve server to add `cargo-data.js` for a new app, and to serve newly deployed hashed files as immutable (until then they get `no-cache`).
:::

See [Serve Mode](../guide/serve-mode) for the full guide.

---

## sail link

Link a dist directory merged from separate builds: every import of a shared package names its content-hashed module.

```bash
sail link [options]
```

| Option                  | Description                                            | Env              | Default |
| ----------------------- | ------------------------------------------------------ | ---------------- | ------- |
| `-b, --rootBase <base>` | Base path the navigators are served from               | `SAIL_ROOT_BASE` | `''`    |
| `--dist <dir>`          | Build output directory (linked in `{dist}/{rootBase}`) | `SAIL_DIST`      | `dist`  |

`sail build` already links the directory. Use `sail link` when apps are built by separate jobs and their outputs copied into one directory afterwards, so every app imports the shared packages the directory now has.

### Behavior

- Indexes `_shared/` again: rewrites `_shared/mariner-shared.json` from each package's `mariner-package.json`
- Pins every import of a shared package (`/_shared/vue@3/index.js`, or a hashed URL from an earlier link) in the apps, the shared fleets' chunks and the shared packages to the hashed module the directory has, and records the pins in each manifest. A module that changes gets a new content-hashed name, and the modules that import it are relinked too. App-to-app imports (`/app2/navigator.js`) are left as they are
- Removes the pointers of `_shared/` and the import map, which a linked directory does not use (a pointer is written only where two shared packages import each other)
- Changes nothing in a directory that is linked already: `sail link` prints `nothing to change`
- Exits with code 1, writing nothing, when an app imports a navigator or shared module the directory does not have, or when there are no built apps
- Warns, and still links, when an app's declared range does not accept the shared version

See [Building: `sail link`](../guide/building#sail-link).

---

## sail map

Write the [import map](../guide/import-maps) for a dist directory built with `--import-map`.

```bash
sail map [options]
```

| Option                  | Description                                                        | Env               | Default |
| ----------------------- | ------------------------------------------------------------------ | ----------------- | ------- |
| `-b, --rootBase <base>` | Base path the navigators are served from                           | `SAIL_ROOT_BASE`  | `''`    |
| `--public-url <url>`    | Origin the files are served from (`https://cdn.example.com`)       | `SAIL_PUBLIC_URL` | —       |
| `--dist <dir>`          | Build output directory (the map is written to `{dist}/{rootBase}`) | `SAIL_DIST`       | `dist`  |

`sail build --import-map` already writes the map. Use `sail map` when apps are built separately with `--import-map` and their outputs merged into one directory afterwards. A linked directory (`sail build` without `--import-map`) needs no map: `sail map` refuses it, and says to run `sail link` or to rebuild with `--import-map`.

### Behavior

- Indexes `_shared/` again: rewrites `_shared/mariner-shared.json` from each package's `mariner-package.json`, so a directory merged from separate builds lists every package
- Reads every `{appname}/mariner-manifest.json` in `{dist}/{rootBase}` and writes `importmap.json` and `importmap.js` there
- Exits with code 1, writing no map, when an app imports a navigator or shared package the directory does not have, when there are no built apps, or when `--public-url` is not an origin
- Warns, and still writes the map, when an app's declared range does not accept the shared version

---

## sail generate

Generate TypeScript type definitions for all navigators.

```bash
sail generate [options]
```

| Option                    | Description                 | Env            | Default       |
| ------------------------- | --------------------------- | -------------- | ------------- |
| `-m, --mode <mode>`       | Vite mode                   | `SAIL_MODE`    | `development` |
| `-a, --all`               | Generate for every app      | —              | —             |
| `-n, --navigator <names>` | Generate for these apps     | —              | —             |
| `-f, --fleet [fleet]`     | Generate for a fleet's apps | `SAIL_FLEET`   | —             |
| `-t, --threads <n>`       | Number of worker threads    | `SAIL_THREADS` | auto          |
| `-y, --yes`               | Never prompt                | —              | —             |

### Output

`.mariner/mariner.d.ts` — contains `declare module 'navigator:appname'` blocks for each TypeScript navigator.

### Behavior

- In a terminal, a live task list like `sail build`'s: a row per app as it ends, a failed app with its output and error; plain lines otherwise
- Every app runs even when one fails; `.mariner/mariner.d.ts` is then kept as it was and the exit code is `1`
- JavaScript navigators (`navigator.js`) are **skipped** — no type declarations generated
- Uses Rolldown with `rolldown-plugin-dts` and your project's TypeScript (5.x, 6.x or 7) to extract types
- Processing is parallelized via the worker pool
- Per-app type files are generated first, then combined into the final declaration file

See [Type Generation](../guide/type-generation) for the full guide.

---

## sail doctor

Check the workspace, with a fix for each problem it finds. It starts no Vite server and builds nothing: each `mariner.config` is loaded as `sail dev` loads it, and the dev ports are probed.

```bash
sail doctor [options]
```

| Option                  | Description                                                               | Env              | Default     |
| ----------------------- | ------------------------------------------------------------------------- | ---------------- | ----------- |
| `-p, --port <port>`     | The dev port to check (and its HMR ports)                                 | `SAIL_PORT`      | `3000`      |
| `-h, --hostname <host>` | The dev hostname                                                          | `SAIL_HOSTNAME`  | `localhost` |
| `--dist <dir>`          | The build to check                                                        | `SAIL_DIST`      | `dist`      |
| `-b, --rootBase <base>` | Base path of the build (`{dist}/{rootBase}`)                              | `SAIL_ROOT_BASE` | `''`        |
| `--json`                | Print the report as JSON on stdout (the checklist goes to stderr), for CI | —                | —           |

```
◇  Environment
│  ✔ Node 26.14.0 (mariner-fe needs ^22.18.0 || ^24.11.0 || >=26.0.0)
│  ✔ TypeScript 7.0.2 for 7 TypeScript apps
│
◇  Workspace
│  ✔ 8 apps: app1, app2, app3, envs, js-test, lazy, shared, tailwind-vue
│  ✖ mariner.config without defineMarinerConfig(): a build drops the navigator's exports (an empty entry)
│      legacy: apps/legacy/mariner.config.ts
│      fix: Wrap the config: export default defineMarinerConfig({ … }), imported from 'mariner-fe'
│  …
└  1 problem · 1 warning
```

| Group               | Checks                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Environment         | Node against `mariner-fe`'s `engines` (✖); the TypeScript each TypeScript app has installed, for `sail generate` (`>=5`, ▲)                                                                                                                                                                                                                                                          |
| Workspace           | Apps found (✖ none); configs that fail to load (✖); apps without a navigator (▲); two apps with one name (✖); configs without `defineMarinerConfig()` (✖, see below); `fleet.config.json` that is not valid JSON or not a valid fleet config (✖); fleets naming apps the workspace lacks (▲); each app's Vite against `mariner-fe`'s peer range (✖)                                  |
| Shared dependencies | A shared package not installed for its app (▲); an app whose declared range does not accept the version shared, the highest installed per compatibility line (▲, as `sail build` warns)                                                                                                                                                                                              |
| Dev server          | The dev port, and the HMR ports of the apps (▲ when in use); the `--https` certificate cache, `node_modules/.mariner/_pem.key` (▲ expired but still reused, or not a certificate)                                                                                                                                                                                                    |
| Types               | `.mariner/mariner.d.ts` missing, without an app, or older than a TypeScript navigator (▲, fix: `sail generate --all`)                                                                                                                                                                                                                                                                |
| Build               | Links: an import of a shared package not pinned to the module `{dist}/{rootBase}` has (▲, fix: `sail link`), a navigator or shared module it lacks (✖), linked and `--import-map` apps in one directory (▲). Import map: with `--import-map`, a map that lacks an app or is older than a build (▲; none is fine); in a linked directory, a leftover map (▲). Skipped without a build |

A check is ✔ ok, ▲ a warning, ✖ a problem or – skipped (nothing to check). The exit code is `1` when a check fails, `0` with warnings only.

**`defineMarinerConfig()`**: it sets `build.rolldownOptions.preserveEntrySignatures` (`exports-only`); a plain config leaves Vite's default for apps, under which Rolldown drops the navigator's exports and the build writes an empty entry module. The check reads the loaded config, so a config that wraps `defineMarinerConfig()` in a helper passes, and so does one that sets the option itself.

Without a terminal the checklist is plain lines (`Environment`, then `  ok    Node 26.14.0 …`, details and `fix:` indented under a problem); the summary goes to stdout, or to stderr when a check failed. With `--json`, stdout carries only the report:

```json
{
  "version": 1,
  "ok": false,
  "cwd": "/path/to/workspace",
  "totals": { "ok": 15, "warn": 1, "fail": 1, "skip": 0 },
  "checks": [
    {
      "id": "define-config",
      "group": "workspace",
      "status": "fail",
      "title": "mariner.config without defineMarinerConfig(): …",
      "details": ["legacy: apps/legacy/mariner.config.ts"],
      "fix": "Wrap the config: …"
    }
  ]
}
```

Its types (`DoctorReport`, `DoctorCheck`, `DoctorGroup`, `DoctorStatus`) are exported by `mariner-fe`.

---

## sail completion

Print the shell completion script for `sail`: Tab completes the commands, their options, and the values the workspace has.

```bash
sail completion <shell>     # zsh, bash, fish or powershell
```

| After                            | Tab offers                                                                                        |
| -------------------------------- | ------------------------------------------------------------------------------------------------- |
| `sail `                          | The commands, with their descriptions                                                             |
| `sail build --`                  | That command's options (`sail --` offers `sail dev`'s, the default command)                       |
| `-n, --navigator`                | The apps with a navigator, with their folder; in a list (`-n app1,`) the ones not typed yet       |
| `-f, --fleet`                    | The fleets of `fleet.config.json`, with their mode and apps                                       |
| `-m, --mode`                     | `development`, `production`, and every mode an `.env.<mode>` file names (workspace or app folder) |
| `sail create --framework`, …     | `vue`, `react`, `vanilla`; `--language`: `ts`, `js`; `--fleet-mode`: `isolated`, `shared`         |
| `sail create --shared`           | `vue`, `pinia`, `react`, `react-dom`, in a list like `-n`'s                                       |
| `sail completion `, `sail help ` | The shells; the commands                                                                          |

Values come from the working directory, read as text: no `mariner.config` is loaded and Vite never starts, so Tab answers right away. An app whose `mariner` name is computed (not a string literal) is offered under its `package.json` name.

### Install

Add the line for your shell to its startup file, then open a new shell:

::: code-group

```zsh [zsh]
# ~/.zshrc (after compinit)
source <(sail completion zsh)
```

```bash [bash]
# ~/.bashrc (needs the bash-completion package)
source <(sail completion bash)
```

```fish [fish]
sail completion fish > ~/.config/fish/completions/sail.fish
```

```powershell [PowerShell]
# $PROFILE
sail completion powershell | Out-String | Invoke-Expression
```

:::

The scripts call `sail complete -- <words>` on each Tab, so `sail` must be on your `PATH`: installed globally (`npm i -g mariner-fe`), or a project's `node_modules/.bin` on the `PATH` (for example with direnv's `PATH_add node_modules/.bin`). A script written once keeps working across `mariner-fe` versions: the completions themselves come from the installed `sail`.
