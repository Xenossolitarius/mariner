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
│  ○ List releases (sail releases (then sail rollback, sail promote))
│  ○ Check the apps' imports of each other (sail check)
│  ○ Check the workspace (sail doctor)
└
```

It then asks only what the command needs:

| Command    | Questions                                                                                                                               |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `create`   | its own: name, folder, framework, language, fleet, shared dependencies, cargo, server rendering                                         |
| `dev`      | fleet, apps, port, HTTPS                                                                                                                |
| `build`    | fleet, apps, cargo mode, import map, public URL                                                                                         |
| `serve`    | dist directory (must hold a build), port, preview pages, the [render endpoint](#render-endpoint) (only when the build has an `ssr` app) |
| `generate` | fleet, apps                                                                                                                             |
| `link`     | dist directory                                                                                                                          |
| `map`      | dist directory, public URL                                                                                                              |
| `releases` | dist directory                                                                                                                          |
| `check`    | dist directory                                                                                                                          |
| `doctor`   | none                                                                                                                                    |

The app picker filters as you type (by app, fleet or folder); <kbd>Space</kbd> or <kbd>Tab</kbd> toggles an app, <kbd>Enter</kbd> confirms. Apps without a navigator are listed, disabled. With a single app there is nothing to pick. A port in use is replaced by the next free one, and a busy or invalid port is refused. A question is skipped when the [fleet config](#the-fleet-config) or an [environment variable](#environment-variables) (`SAIL_PORT`, `SAIL_FLEET`…) answers it already.

Before the command starts, the flow prints the command line that does the same without prompts:

```
└  ↳ next time: sail dev -f shared-vue -p 3001
```

Every answer is remembered per workspace (in `node_modules/.mariner/sail-choices.json`) and preselected next time, including the command itself (not `create`, `releases`, `check` or `doctor`, which you run once in a while: the next run preselects `dev` again). <kbd>Ctrl</kbd>+<kbd>C</kbd> or <kbd>Esc</kbd> cancels without running anything (exit code 130).

Without an interactive terminal (piped output, `CI` set, `TERM=dumb`), plain `sail` runs `sail dev` and never prompts.

## Common Options

`dev`, `build` and `generate` share these options:

| Option                    | Description                                                    | Env              | Default |
| ------------------------- | -------------------------------------------------------------- | ---------------- | ------- |
| `-a, --all`               | Select every app (with `--fleet`: grouped by that fleet)       | —                | —       |
| `-n, --navigator <names>` | Select apps by name: `app1`, `app1,app2`, or the flag repeated | —                | —       |
| `-f, --fleet [fleet]`     | The apps of a fleet from the fleet config (no name: pick one)  | `SAIL_FLEET`     | —       |
| `-m, --mode <mode>`       | Vite mode (loads `.env.{mode}`)                                | `SAIL_MODE`      | varies  |
| `-b, --rootBase <base>`   | Base path prefix for URLs                                      | `SAIL_ROOT_BASE` | `''`    |
| `-y, --yes`               | Never prompt: take the last choices, or the defaults           | —                | —       |

`-t, --threads` belongs to `build` and `generate`; `--json` to `build`; `-d, --debug` and `-o, --open` to `dev`. With [shell completion](#sail-completion), Tab completes the app, fleet and mode names.

`--rootBase` is a path without surrounding slashes: `/mfe/` and `mfe` are the same. Every command needs the same value: set it once, in the [fleet config](#the-fleet-config).

### The Fleet Config

`fleet.config.ts` (or `.js`, `.json`) in the directory you run `sail` from holds the options your workspace always uses, so that nobody types them:

```ts
import { defineFleetConfig } from 'mariner-fe'

export default defineFleetConfig({
  rootBase: 'mfe',
  fleets: { shop: ['cart', 'catalog'] },
  dev: { fleet: 'shop', port: 3100 },
  build: { all: true, cargo: 'runtime' },
})
```

A flag wins over a [`SAIL_*` variable](#environment-variables), a variable over the file, and the file over the option's default. `-n`, `--fleet`, `--all` or `SAIL_FLEET` replace the file's `fleet` and `all` together.

What the file turns on, a flag turns off for one run. Every on/off option has an opposite: `--no-import-map`, `--no-render`, `--types` beside `--no-types`. So have `--proxy`, `--socket`, `--open`, `--cache-store` and `--public-url` (`--no-proxy`, …).

The [Fleet Config reference](./fleet-config) has every key, and [`sail doctor`](#sail-doctor) lists the settings in effect.

### Navigator Selection

The selection priority is:

1. `--all` — selects everything (`--navigator` is ignored, with a warning)
2. `--navigator <names>` — the named apps (`-n app1,app2`)
3. `--fleet <name>` — the apps of the named fleet
4. The [fleet config](#the-fleet-config)'s `fleet` or `all` for the command
5. A workspace with a single app selects it
6. No flags — in a terminal, a prompt for the fleet, then the apps (preselected from the fleet, or from the last run); with `--yes`, the last selection (or every app); otherwise the command fails and names the flags to pass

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

A mistake in the fleet config stops the command too, and the message names the key: `Error: fleet.config.ts: "dev.prot" is no setting, did you mean port?`. A `fleet.config.json` that holds [only fleets](./fleet-config#only-fleets) is ignored instead, with a warning (`"shared-vue.mode" must be one of: shared, isolated`). A fleet that lists an app the workspace does not have is reported with the closest name.

### Environment Variables

Options with an `Env` entry take their default from a `SAIL_*` environment variable; a flag on the command line wins, and the variable wins over the [fleet config](#the-fleet-config). The help lists them (`env: SAIL_PORT`).

| Variable              | Option             | Commands                                                                           |
| --------------------- | ------------------ | ---------------------------------------------------------------------------------- |
| `SAIL_FLEET`          | `--fleet`          | dev, build, generate                                                               |
| `SAIL_MODE`           | `--mode`           | dev, build, generate                                                               |
| `SAIL_ROOT_BASE`      | `--rootBase`       | dev, build, generate, serve, link, map, releases, rollback, promote, check, doctor |
| `SAIL_PORT`           | `--port`           | dev, serve, doctor                                                                 |
| `SAIL_HOSTNAME`       | `--hostname`       | dev, serve, doctor                                                                 |
| `SAIL_PUBLIC_URL`     | `--public-url`     | build, map                                                                         |
| `SAIL_DIST`           | `--dist`           | build, serve, link, map, releases, rollback, promote, check, doctor                |
| `SAIL_RELEASE`        | `--release`        | build                                                                              |
| `SAIL_CARGO`          | `--cargo`          | build                                                                              |
| `SAIL_THREADS`        | `--threads`        | build, generate                                                                    |
| `SAIL_OPEN`           | `--open`           | dev                                                                                |
| `SAIL_ORIGIN`         | `--origin`         | dev                                                                                |
| `SAIL_SSR`            | `--no-ssr`         | dev (`0`, `false`, `off` or `no`: off)                                             |
| `SAIL_RENDER_ORIGIN`  | `--render-origin`  | serve                                                                              |
| `SAIL_RENDER_TIMEOUT` | `--render-timeout` | serve                                                                              |
| `SAIL_RENDER_CACHE`   | `--render-cache`   | serve                                                                              |
| `SAIL_RENDER_THREADS` | `--render-threads` | serve                                                                              |
| `SAIL_CACHE_STORE`    | `--cache-store`    | serve, doctor                                                                      |
| `SAIL_PROXY`          | `--proxy`          | dev, serve                                                                         |
| `SAIL_PROXY_MODE`     | `--proxy-mode`     | dev, serve                                                                         |
| `SAIL_PROXY_BASE`     | `--proxy-base`     | dev, serve                                                                         |
| `SAIL_PROXY_CACHE`    | `--proxy-cache`    | serve                                                                              |
| `SAIL_WORKERS`        | `--workers`        | serve                                                                              |
| `SAIL_WARM`           | `--warm`           | serve                                                                              |
| `SAIL_SOCKET`         | `--socket`         | dev, serve                                                                         |
| `SAIL_SOCKET_MODE`    | `--socket-mode`    | dev, serve                                                                         |
| `SAIL_SOCKET_BUFFER`  | `--socket-buffer`  | dev, serve                                                                         |

```bash
SAIL_PORT=4000 SAIL_FLEET=shared-vue sail dev --all
```

Two variables are not an option's default, and are read from the environment only (never a flag: it would show in the process list and the shell history): `SAIL_OVERRIDE_SECRET`, the secret `sail serve --overrides` checks [signed overrides](../guide/releases#signed-overrides) with and `sail releases sign` signs them with, and `SAIL_RENDER_SECRET`, the secret callers of `sail serve --render`'s [render endpoint](#render-endpoint) send as `Authorization: Bearer`.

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

Create an app from a template: Vue, React, Preact, Svelte, Solid, Lit or plain JavaScript (`vanilla`), in TypeScript or JavaScript.

```bash
sail create [name] [options]
```

| Option                | Description                                                                 | Default          |
| --------------------- | --------------------------------------------------------------------------- | ---------------- |
| `--framework <name>`  | `vue`, `react`, `preact`, `svelte`, `solid`, `lit` or `vanilla`             | asked            |
| `--ts`, `--js`        | TypeScript or JavaScript (`--language ts\|js` too)                          | `ts`             |
| `--fleet <fleet>`     | Join a fleet of the fleet config                                            | no fleet         |
| `--new-fleet <fleet>` | Start a new fleet with the app in the fleet config                          | —                |
| `--fleet-mode <mode>` | The new fleet's mode: `isolated` or `shared`                                | `isolated`       |
| `--shared <packages>` | Dependencies to share by URL (`shared` in `mariner.config`): `vue,pinia`    | none (bundled)   |
| `--cargo`             | Add a sample `cargo` file and its `useCargo()`                              | no cargo         |
| `--ssr`               | Render it on the server: `ssr: true` in its `mariner.config` (experimental) | no               |
| `--dir <path>`        | The app's folder                                                            | next to the apps |
| `-y, --yes`           | Never prompt: the defaults for what the flags leave out                     | —                |

In a terminal, `sail create` asks what the flags leave out, in this order:

1. **Name**: lowercase letters, digits, `-` and `_` (it is the folder, the package name, the URL `/{name}/navigator.js` and the `navigator:{name}` import). A name another app has is refused.
2. **Where**: by default next to most of the existing apps (`playground/my-app` in this repository), inside the working directory (where `sail` finds apps), not in `node_modules` or `dist`, not inside another app, and new or empty.
3. **Framework**, then **language** (the last ones you picked are preselected).
4. **Fleet**: none, one of the fleet config's fleets, or a new one (its name, then its mode).
5. **Shared dependencies** (Vue: `vue`, `pinia`; React: `react`, `react-dom`; Preact: `preact`; none for Svelte, Solid and Lit, which an app bundles: see the [Svelte guide](../guide/svelte#sharing-svelte), the [Solid guide](../guide/solid#sharing-solid) and the [Lit guide](../guide/lit#sharing-lit)): shared by URL from `/_shared/`, see [Shared Dependencies](../guide/shared-dependencies). None: each app bundles its own.
6. **Cargo**: a sample `cargo.ts` and the component reading it with `useCargo()`.
7. **Server rendering** (`--ssr` skips it): `ssr: true` in its `mariner.config`, and for Vanilla a navigator with its own `render` and `hydrate` (below), see [Server Rendering](../guide/server-rendering).

Without a terminal (or with `--yes`) nothing is asked: the name and `--framework` are required, and everything else takes its default. A missing one fails naming the flag:

```
Error: Pick a framework
Run sail create <name> --framework vue|react|preact|svelte|solid|lit|vanilla (in a terminal, plain sail create asks)
```

### What It Writes

| File                   | Vue                                                            | React                                                      | Preact                                                                                    | Svelte                                                              | Solid                                                                     | Lit                                                                                                    | Vanilla                                                                                                 |
| ---------------------- | -------------------------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| `package.json`         | `vue`; `@vitejs/plugin-vue`                                    | `react`, `react-dom`; `@vitejs/plugin-react`               | `preact` (+ `preact-render-to-string` with `--ssr`); `@preact/preset-vite`, `@babel/core` | `svelte`; `@sveltejs/vite-plugin-svelte`                            | `solid-js`, `@solidjs/web`; `@solidjs/vite-plugin`                        | `lit`, `@lit-labs/ssr-client` (+ `@lit-labs/ssr` with `--ssr`); no plugin                              | —                                                                                                       |
| `mariner.config.ts`    | `defineMarinerConfig()`, the plugin                            | `defineMarinerConfig()`, the plugin                        | `defineMarinerConfig()`, the preset                                                       | `defineMarinerConfig()`, the plugin                                 | `defineMarinerConfig()`, the plugin (`solid({ ssr: true })` with `--ssr`) | `defineMarinerConfig()`                                                                                | `defineMarinerConfig()`                                                                                 |
| `navigator.ts`         | `createVueNavigator(App)` (`mariner-fe/navigator/vue`)         | `createReactNavigator(App)` (`mariner-fe/navigator/react`) | `createPreactNavigator(App)` (`mariner-fe/navigator/preact`)                              | `createSvelteNavigator(App)` (`mariner-fe/navigator/svelte`)        | `createSolidNavigator(App)` (`mariner-fe/navigator/solid`)                | `createLitNavigator(App)` (`mariner-fe/navigator/lit`), imported first                                 | `defineNavigator<Props>({ mount })`, returning `{ update, unmount }`                                    |
| component              | `src/App.vue` (`defineProps<{ title?: string }>()`, a counter) | `src/App.tsx` (`{ title?: string }`, a counter)            | `src/App.tsx` (`{ title?: string }`, a counter, `class`)                                  | `src/App.svelte` (`$props()` typed `{ title?: string }`, a counter) | `src/App.tsx` (`props: { title?: string }`, a counter)                    | `src/App.ts` (a `LitElement`: `title` in `static properties`, a counter, `static styles`; not defined) | `src/app.ts` (`render(target, props)`, a counter)                                                       |
| `cargo.ts` (`--cargo`) | ✓                                                              | ✓                                                          | ✓                                                                                         | ✓                                                                   | ✓                                                                         | ✓                                                                                                      | ✓                                                                                                       |
| `ssr: true` (`--ssr`)  | in `mariner.config.ts`                                         | in `mariner.config.ts`; the cargo read inside `App`        | in `mariner.config.ts`; the cargo read inside `App`                                       | in `mariner.config.ts`; the cargo read in `App.svelte`'s script     | in `mariner.config.ts`; the cargo read inside `App`                       | in `mariner.config.ts`; the cargo read in `render()`                                                   | in `mariner.config.ts`; `render` and `hydrate` in the navigator, `src/html.ts` and `src/app.ts` (below) |

Each app takes a `title` prop and keeps a counter, so `update` shows new props with the count kept. The navigator starts with a comment on how a host page mounts it: `<mariner-island name="my-app">` with the [island](../guide/islands) runtime, or `navigator.mount('#my-app', { title: 'Hi' })`. A Vue TypeScript navigator gives its props explicitly (`export type Props = { title?: string }`), since [type generation](../guide/type-generation) cannot read them from `App.vue`; React's, Preact's and Solid's are the component's, Svelte's its `$props()` (type generation reads `App.svelte`), Lit's the element's `static properties` (`declare`d fields).

TypeScript apps also get a `tsconfig.json` (as the playground apps have it, including the workspace's `.mariner/mariner.d.ts` for `navigator:` imports), `src/vite-env.d.ts`, `typescript` and a `typecheck` script: `tsc --noEmit` (Preact's `tsconfig.json` with `jsxImportSource: 'preact'`, Solid's with `jsx: 'preserve'` and `jsxImportSource: '@solidjs/web'`; Svelte's checks no `.svelte` file, see [Type Checking](../guide/svelte#type-checking), and its `src/vite-env.d.ts` references `svelte`), or for Vue `golar tsc --noEmit` with a `golar.config.ts` on TypeScript 7 (`vue-tsc --noEmit` before 7). JavaScript apps get `.js` files and no TypeScript.

Every `mariner.config` uses `defineMarinerConfig()`, for its types (`sail build` applies Mariner's build options to a plain object as well).

**`--ssr`** (server rendering, experimental) adds `ssr: true` to the config, with a comment on what it does: `sail build` also writes the app's server module, `sail dev`'s preview pages render it on the server and hydrate it, and a backend asks for its HTML through the [render endpoint](#render-endpoint). The templates touch no `window` or `document` while they render, so the same component renders on the server and hydrates; a React or Preact app with a cargo reads it inside `App` (its server module runs the module's own code once per process, not per page view). A Preact app also gets `preact-render-to-string`, the server entry's renderer; a Svelte app's server entry renders with `svelte/server`, in `svelte` itself. A Solid app's config makes its plugin with `solid({ ssr: true })` (components compiled with hydration keys), and its server entry renders with `@solidjs/web`'s `renderToStream`. A Lit app also gets `@lit-labs/ssr`, its server entry's renderer (Lit Labs', experimental), and reads its cargo inside `render()`. A Vanilla app has no framework to render it on the server, so its navigator gets `render` and `hydrate` of its own ([Plain JavaScript apps](../guide/ssr-apps#plain-javascript-apps)): `src/html.ts` gives the app's HTML as a string, every value through [`escapeHtml`](./navigator#escapehtml) and its cargo read inside the function, which `render` returns (`{ html }`) and which touches no `window` or `document`; `src/app.ts` builds the same nodes with `createElement` for `mount` (no HTML parsed: a page with Trusted Types allows it) and `attach`es to them, wiring up the button counter; `hydrate` only attaches, to the server's nodes, so nothing is rendered again. The summary says so: `Created playground/my-app (Vue · TypeScript · server-rendered)`.

**Versions** follow the workspace, so a new app installs what the others run: for each package, the range most apps declare (`catalog:` and `workspace:*` included), else the workspace root's `package.json`, else `catalog:` when pnpm's catalog has it, else the version this `mariner-fe` is tested with. `mariner-fe` itself is `workspace:*` in the Mariner repository and `^` the running version elsewhere. A shared package brings the peers it needs (`pinia`: `@vue/devtools-api`).

**The fleet config** is edited as text: the app is appended to the fleet's `apps` in the list's own style (on one line, or one name per line), a new fleet is added last at the file's indentation, and the rest of the file stays as written. The result is checked before the app is created; a file that is not valid already is never changed (`sail doctor` shows what is wrong with it). A `fleet.config.ts` or `.js` whose code makes the fleet's list some other way than writing it out is left alone, and the summary says what to add. Without a fleet config, `sail create` starts a `fleet.config.json`.

**Nothing is overwritten.** Every file is created with an exclusive write: a file in the way stops it, and on any error everything it wrote is removed again and the fleet config restored.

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
sail create feed --framework react --ssr --yes                 # rendered on the server (experimental)
sail create glow --framework preact --ssr --yes                # Preact 11, rendered on the server
sail create lantern --framework svelte --ssr --yes             # Svelte 5, rendered on the server
sail create beam --framework solid --ssr --yes                 # Solid 2, rendered on the server
sail create lamp --framework lit --ssr --yes                   # Lit 3, rendered on the server (@lit-labs/ssr)
sail create gauge --framework vanilla --ssr --yes              # no framework: its own render and hydrate
sail create widget --framework vanilla --new-fleet widgets --fleet-mode shared --yes
```

---

## sail dev

Start the development server.

```bash
sail dev [options]
```

| Option                    | Description                                                                                             | Env                  | Default       |
| ------------------------- | ------------------------------------------------------------------------------------------------------- | -------------------- | ------------- |
| `-p, --port <port>`       | Server port (a busy one: see below)                                                                     | `SAIL_PORT`          | `3000`        |
| `-h, --hostname <host>`   | Server hostname                                                                                         | `SAIL_HOSTNAME`      | `localhost`   |
| `--origin <url>`          | Where browsers reach it (see below)                                                                     | `SAIL_ORIGIN`        | —             |
| `--https`                 | Serve over HTTPS with a self-signed cert                                                                | —                    | `false`       |
| `-m, --mode <mode>`       | Vite mode (loads `.env.{mode}`)                                                                         | `SAIL_MODE`          | `development` |
| `-a, --all`               | Run every app                                                                                           | —                    | —             |
| `-n, --navigator <names>` | Run these apps (`app1,app2`)                                                                            | —                    | —             |
| `-f, --fleet [fleet]`     | Run a fleet's apps                                                                                      | `SAIL_FLEET`         | —             |
| `-b, --rootBase <base>`   | Base path prefix for serving                                                                            | `SAIL_ROOT_BASE`     | `''`          |
| `-d, --debug`             | Log every request (<kbd>l</kbd> toggles)                                                                | —                    | `false`       |
| `-o, --open [url]`        | Open a page in the browser once ready                                                                   | `SAIL_OPEN`          | —             |
| `--no-types`              | Do not regenerate types on file changes                                                                 | —                    | types on      |
| `--no-ssr`                | Preview pages render in the browser only                                                                | `SAIL_SSR=0`         | ssr on        |
| `--proxy <origin>`        | Stand in front of the site (see below)                                                                  | `SAIL_PROXY`         | off           |
| `--proxy-mode <mode>`     | With `--proxy`: a page's mode by default                                                                | `SAIL_PROXY_MODE`    | `buffered`    |
| `--proxy-base <path>`     | With `--proxy`: the pages' Helm base                                                                    | `SAIL_PROXY_BASE`    | none          |
| `--prerender-base <path>` | The path of the pages that include a [prerendered file](../guide/prerendering#in-development) (`/shop`) | —                    | none          |
| `--island-redirects`      | With `--proxy`: an island's redirect is the page's `302`                                                |                      | off           |
| `--island-actions`        | With `--proxy`: an app's form runs its route's action                                                   |                      | off           |
| `--socket <path>`         | The endpoints on a Unix socket too                                                                      | `SAIL_SOCKET`        | none          |
| `--socket-mode <mode>`    | With `--socket`: the file's mode, octal                                                                 | `SAIL_SOCKET_MODE`   | `660`         |
| `--socket-buffer <size>`  | With `--socket`: its buffers at least this                                                              | `SAIL_SOCKET_BUFFER` | `128k`        |
| `-y, --yes`               | Never prompt                                                                                            | —                    | —             |

A port in use is checked before the servers start: in a terminal, `sail dev` offers the next free one; with `--yes` it takes it; otherwise it fails and names a free port to pass.

Imports of other apps and shared packages are full URLs on the dev server's origin. It is `--hostname` and `--port`, but a hostname that binds every interface (`0.0.0.0`, `::`) gives the machine's network address (`http://192.168.1.20:3000`), so other devices can load the apps; `--origin <url>` (`SAIL_ORIGIN`, an origin without a path) sets it instead, for a proxy or a tunnel. See [Port and Host Configuration](../guide/dev-server#port-and-host-configuration).

`--no-ssr` (experimental [server rendering](../guide/ssr-apps#in-the-dev-preview-pages)): the [preview pages](../guide/preview#server-rendering) render the islands of apps built with `ssr: true` on the server by default; with it they render in the browser only. A page's `?ssr=1` still renders it on the server, `?ssr=0` turns it off for a page.

Prerendered files (experimental): `sail dev` answers `GET /{rootBase}/{app}/prerendered/{name}.html` and `.json`, the files [`sail build --prerender`](../guide/prerendering#in-development) writes for an app with `ssr`, rendered from the app's source on each request. `--prerender-base` is the build's option of that name.

The render endpoint (experimental): `sail dev` answers `POST /{rootBase}/_mariner/render` as [`sail serve --render`](#render-endpoint) does, with the same JSON, from the apps' sources, so a backend's helper works against the dev server: each island's `src` is the app's dev `navigator.js`, no releases, no secret (`SAIL_RENDER_SECRET` is not read), `no-store`. `--no-ssr` does not turn it off. It answers the [page endpoint](./server#the-page-endpoint), `POST /{rootBase}/_mariner/page`, alike. See [The endpoint in `sail dev`](../guide/render-service#the-endpoint-in-sail-dev).

`--proxy <origin>` (experimental, off by default) puts the dev server in front of the site as [`sail serve --proxy`](#proxy) does: every path outside `/{rootBase}/` goes to `<origin>`, and the `ssr` islands of its HTML pages are rendered through the apps' Vite servers, from their sources: buffered, in order or in any order (`buffered`, `in-order`, `any-order`: the page's `Mariner-Stream` header, else `--proxy-mode`). No releases (the islands' `src` is the dev `navigator.js`, no seed cookie), the CSS links marked dev, Vite's client and HMR on the site's pages. A WebSocket to a path of the site's goes on to the site, both ways ([WebSockets](../guide/proxy#websockets)); Vite's own HMR sockets stay on their ports. It needs `--rootBase` (exit code 1 without it) and warns when `--proxy-mode` or `--proxy-base` is given without it. See [In development: `sail dev --proxy`](../guide/proxy#in-development-sail-dev-proxy).

```bash
sail dev --all --rootBase mfe --proxy http://localhost:8000
```

The site may listen on a Unix domain socket instead: `--proxy unix:<path>` (a relative path is taken from the working directory), as [`sail serve --proxy`](#proxy) takes it.

`--socket <path>` (experimental, as server rendering) also answers the render and page endpoints on a Unix domain socket at `<path>`, for a backend on the same machine that calls it there ([Over a Unix socket](../guide/ssr-production#over-a-unix-socket)). The dev server keeps its port: the browser loads the apps, the preview pages and Vite's client from it, and the socket answers only `POST /{rootBase}/_mariner/render` and `/page` (any other path a `404`). The file is made, checked and removed as [`sail serve --socket`](#unix-socket) does it (`--socket-mode`, `660` by default; its buffers raised as `--socket-buffer` says); the ready output adds a `_socket` row with its path.

### Ready Output and Shortcuts

Once the server listens, `sail dev` prints the dev server URL and, per app, its mode (`isolated` or its shared fleet) and navigator URL, plus the shared packages built so far and the preview pages' path (`_preview  /_preview`). In a terminal that is a box followed by the shortcuts; otherwise plain lines (`Mariner Dev: http://localhost:3000`, then one line per app), and stdin is never read.

When an app with [`ssr: true`](../guide/server-rendering) runs (experimental), its line says `ssr` and the last line is the render endpoint the dev server answers:

```
Mariner Dev: http://localhost:3000
  app1      isolated       /app1/navigator.js
  tides     isolated  ssr  /tides/navigator.js
  _shared   vue@3
  _preview  /_preview
  _render   POST /_mariner/render
```

With `--proxy` the last line names the site: `_proxy    http://localhost:8000 outside /mfe/ (buffered)`.

A restart (`r`) names an app whose config gained or lost `ssr: true` (`tides: renders on the server now (ssr: true): …`), and an app added with it (`added tides (isolated, ssr) /tides/navigator.js`).

Every log line starts with a timestamp and the app it is about (`14:02:11 [app1] hmr update /src/App.vue`); `[_shared]` is the shared dependencies builder and `[mariner]` the dev server itself. See [The Dev Console](../guide/dev-server#the-dev-console).

| Key | Action                                                                                                                                                                                                  |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `h` | List the shortcuts                                                                                                                                                                                      |
| `o` | Open the `--open` page, or the dev index page                                                                                                                                                           |
| `u` | Print the apps and URLs again                                                                                                                                                                           |
| `r` | Restart: discover the apps again and apply the started selection (`--all`, `--fleet`, `-n`): added and removed apps, the fleet config's fleets and defaults, every `mariner.config` reloaded; same port |
| `t` | Generate types for every TypeScript app running (`.mariner/mariner.d.ts`); during a run, queued for the next                                                                                            |
| `l` | Turn the request log on or off                                                                                                                                                                          |
| `c` | Clear the screen                                                                                                                                                                                        |
| `q` | Quit (<kbd>Ctrl</kbd>+<kbd>C</kbd> too)                                                                                                                                                                 |

### Types

While `sail dev` runs, a change to a TypeScript app's navigator, or to a script its relative imports reach, regenerates that app's types in `.mariner/mariner.d.ts` 300 ms after the last change, keeping the other apps' declarations, and logs one line (`14:02:11 [app1] navigator.ts changed → .mariner/mariner.d.ts updated in 140 ms`). One generation runs at a time; changes made during it go into the next. When an app's declarations fail to build, the line says so, with the first line of the error, and the file keeps the app's last ones. `--no-types` turns it off; <kbd>t</kbd> still generates them all. See [Types Follow the Navigators](../guide/dev-server#types-follow-the-navigators).

### Dev Overlay

On a page with `sail dev`'s `importmap.js`, <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd> (or `?mariner-overlay` in the page's URL) opens an overlay listing the navigators on the page, their islands, cargo, errors and measures. Builds have none. See [The Dev Overlay](../guide/dev-server#the-dev-overlay).

### Open

`--open` with no value opens the dev index page; with a URL (`--open http://localhost:5500/`) your host page; with a path (`--open /demo/`) a page on the dev server. `SAIL_OPEN` sets the same (`SAIL_OPEN=1` for the index page, `SAIL_OPEN=0` for none). `BROWSER` names the program to open it with; `BROWSER=none` opens nothing.

### Dev Index Page

`http://localhost:3000/` (`/{rootBase}/` with `--rootBase`) answers a small HTML page listing the apps, their mode, navigator URLs and island tags (`<mariner-island name="app1"></mariner-island>`), a link to each app's preview page and to all of them together, the script tags of the island runtime and of `importmap.js`, and the shared packages. It mounts nothing.

### How It Works

1. Scans the workspace for `mariner.config.{ts,js}` files
2. Loads the [fleet config](#the-fleet-config), if there is one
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
- 30-day validity; the cached certificate is reused while it is valid for more than two more days (by its own dates), and replaced otherwise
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

The dev server's own URLs, for `GET` and `HEAD`:

| URL                             | What                                                                                                                   |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `/{rootBase}/`                  | The dev index page                                                                                                     |
| `/{rootBase}/importmap.js`      | [The dev import map](../guide/dev-server#the-dev-import-map): `navigator:` names of the running apps, React's preamble |
| `/{rootBase}/mariner-island.js` | The [`<mariner-island>`](../guide/islands) runtime                                                                     |
| `/{rootBase}/_preview`          | The [preview page](../guide/preview) of every app with a navigator (`?apps=app1,app3`: those apps)                     |
| `/{rootBase}/_preview/{app}`    | An app's preview page                                                                                                  |
| `/{rootBase}/_preview/@{…}`     | The preview pages' own files: `@panel.js`, `@events`, `@host/{path}` (the host template's folder), `@cargo/{app}`      |

No app takes them: app names have no dots and no `@`, and `_preview` is asked after the apps (`sail doctor` fails an app named `_preview`, `_shared`, `_fleet`, `_releases` or `_mariner`).

### CORS

The dev server allows all origins with permissive CORS headers. `OPTIONS` requests return `204 No Content`.

---

## sail build

Build microfrontends for production.

```bash
sail build [options]
```

| Option                    | Description                                                                                                       | Env               | Default      |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------- | ----------------- | ------------ |
| `-m, --mode <mode>`       | Vite mode                                                                                                         | `SAIL_MODE`       | `production` |
| `--cargo <mode>`          | [Cargo mode](../guide/cargo#cargo-modes) of the apps whose config sets none: `build`, `runtime`, `inline`, `page` | `SAIL_CARGO`      | `build`      |
| `--import-map`            | Stable pointers to hashed modules, and an import map, instead of linking                                          | —                 | `false`      |
| `--public-url <url>`      | Origin the files are served from, for the import map and CSS asset URLs                                           | `SAIL_PUBLIC_URL` | —            |
| `-a, --all`               | Build every app                                                                                                   | —                 | —            |
| `-n, --navigator <names>` | Build these apps (`app1,app2`)                                                                                    | —                 | —            |
| `-f, --fleet [fleet]`     | Build a fleet's apps                                                                                              | `SAIL_FLEET`      | —            |
| `-t, --threads <n>`       | Number of worker threads                                                                                          | `SAIL_THREADS`    | auto         |
| `-b, --rootBase <base>`   | Base path prefix for output                                                                                       | `SAIL_ROOT_BASE`  | `''`         |
| `--dist <dir>`            | Directory to write to: `{dist}/{rootBase}`                                                                        | `SAIL_DIST`       | `dist`       |
| `--release <id>`          | Record each app built as this [release](../guide/releases)                                                        | `SAIL_RELEASE`    | time + hash  |
| `--no-release`            | Record no release (a rollback cannot come back to this build)                                                     | —                 | —            |
| `--no-promote`            | Record the releases without making them live                                                                      | —                 | —            |
| `--overrides`             | The import map takes [overrides](../guide/releases#overrides): `?mariner=` and the release list                   | —                 | `false`      |
| `--overlay`               | Write `mariner-overlay.js`: the import map opens the [overlay](../guide/building#the-overlay-on-a-build)          | —                 | `false`      |
| `--types`                 | Write each TypeScript app's [declarations](../guide/building#declarations-types), for `sail check --types`        | —                 | `false`      |
| `--prerender`             | Write each `ssr` app's [HTML](../guide/prerendering) next to its code, for a page to include (experimental)       | —                 | `false`      |
| `--prerender-base <path>` | With `--prerender`: the path the pages are under (`/shop`), for apps with routes                                  | —                 | `''`         |
| `--json`                  | Print the build report as JSON on stdout (the progress goes to stderr)                                            | —                 | —            |
| `-y, --yes`               | Never prompt                                                                                                      | —                 | —            |

Every build records a [release](../guide/releases) of each app it builds, in `{dist}/{rootBase}/_releases/`, and makes it live (unless `--no-promote`). A build whose output is the same as the live release records none, unless `--release` names one. A linked build also writes the names-only `importmap.js`. With `--overrides` the map (names-only, or `--import-map`'s) lists each app's releases for `?mariner=`; without it, it takes no overrides, and `sail link`, `sail map`, `sail rollback`, `sail promote` keep what the dir's map had. `--overlay` works the same way: the build decides (without it, a `mariner-overlay.js` an earlier build wrote is removed), and the commands that write the map again keep it.

Every build writes the [island runtime](../guide/islands#the-runtime) at the root of the dist dir (`mariner-island.js`, `mariner-island-[hash].js` with its sourcemap, `mariner-island.json`), and warns (`island`) when an app of the dir was built by a newer mariner-fe than the runtime there.

It then compares what each app imports from the other apps' navigators with what they export (as [`sail check`](#sail-check) does over the dir): an app it built that no longer exports a name another app (or its canary) imports, or that imports a name another app does not export, gets a `breaking-export` warning. An app it built whose [Lighthouse](../guide/lighthouse) beacon definition a page with another app of the dir would refuse gets a `lighthouse-owner` warning, one that calls a beacon's action a definer lacks (or defines a beacon without an action another app calls) `lighthouse-action`, and a definition whose `initial` is no JSON literal `lighthouse-initial`. [Helm](../guide/helm#sail-check-and-the-build)'s warnings: `helm-conflict` (an app it built claims URLs another app's routes match), `helm-query` (it owns a query key another app owns too), `helm-link` (a link by name that breaks, on the linking app or the target it built), `helm-table` (routes the build could not read) and `helm-pattern` (a route a pattern cannot say: skipped or loosened).

With `--types` it also writes each TypeScript app's declarations (`navigator-[hash].d.ts`) and the ones of the apps it imports or takes types from, as it was built against them (`imports-[hash].d.ts`), names them in the manifest's `types`, and compares the types as `sail check --types` does: an app it built that changed the type of a name another app imports (or a navigator's props) gets a `breaking-type` warning. It costs a type generation of those apps (on the playground, 0.65 s → 1.15 s for `--all`); see [Checking Imports Across Apps: Types](../guide/check#types).

With `--prerender` (experimental) it then renders each app built with `ssr: true`, once per entry of its config's `ssr: { prerender }` (a list, or a function called here that gives it), and writes `{app}/prerendered/{name}.html` and `{name}.json` ([Prerendering](../guide/prerendering)). A render that fails has no file, and an app whose list fails has none at all; both make the build exit `1`. A `prerender` warning says when there was nothing to render, when an app rendered nothing for a path, and when a build without the flag removed an app's earlier HTML.

### Progress

In a terminal, a live task list: the running builds with their time and last lines of output, the apps waiting for a thread and the ones built, then a row per app after the link step with its entry size and gzip size as linked, its time and, for an app built with `ssr: true` (experimental), its server module and the module's size (`ssr server-Bzonz9WV.mjs 208 kB`; the entry size is still what a page loads) (`✔` built, `▲` with warnings listed under it; `✖` failed with its output kept, at once; a shared fleet's time once, under its apps), the shared dependencies with the link step (or with `--import-map`, the import map), and `└  Done in 4.8 s · 1 warning`. Without a terminal: plain lines, one per app on stdout, warnings and failures on stderr. An app that fails does not stop the others; the shared dependencies, the link step and the import map are then skipped and the build exits `1`. See [Building: Progress and Summary](../guide/building#progress-and-summary).

### JSON Report

```bash
sail build --all --json > build.json
```

stdout carries one JSON document, the report (apps with their entry size, gzip size, files, time, warnings, an `ssr` app's `server: { file, bytes }`; the shared dependencies; the link step; the import map; totals), and nothing else: the logo, the frame and the progress go to stderr. The exit code is the same as without `--json`. The shape is described in [Building: JSON Report](../guide/building#json-report); its TypeScript type is `BuildReport` from `mariner-fe`.

### Output

```
dist/{rootBase}/{appname}/navigator.js             # The navigator: what a page loads, at a stable URL
dist/{rootBase}/{appname}/mariner-manifest.json    # Entry, files, integrity, navigators, shared deps, pins
dist/{rootBase}/{appname}/.vite/manifest.json      # Vite asset manifest
dist/{rootBase}/{appname}/cargo.mjs                # Only for runtime and inline cargo (if cargo.ts exists)
dist/{rootBase}/{appname}/navigator-[hash].d.ts    # --types: its declarations (and imports-[hash].d.ts: what it was built against)
dist/{rootBase}/{appname}/prerendered/             # --prerender: its HTML ({name}.html) and the same as data ({name}.json)
dist/{rootBase}/_shared/                           # Shared dependencies (if any app has `shared`), content-hashed
dist/{rootBase}/mariner-island.js                  # The <mariner-island> runtime, at a stable URL
```

Last, the build links the dist dir: every import of a shared package, in every app of `dist/{rootBase}/` and in `_shared/`, names the package's content-hashed module. One `<script type="module" src="/app1/navigator.js">` loads an app and everything it imports, with no import map.

With `--import-map`, `navigator.js` is a pointer (`export * from "./navigator-[hash].js"`) to the hashed `navigator-[hash].js`, each shared module gets a pointer too, and `importmap.json`/`importmap.js` map the pointers to the hashed files.

`mariner-island.js` is written in both modes, even when an app failed; when it cannot be written, the build warns (`island`) and goes on. See [Islands](../guide/islands).

See [Building for Production](../guide/building#build-output) for the files, [Shared Dependencies](../guide/shared-dependencies) and [Import Maps](../guide/import-maps).

### Cargo Mode

Each app's [cargo](../guide/cargo) is delivered by its cargo mode: its `mariner.config`'s `cargo: { mode }` when it sets one, else `--cargo` (`SAIL_CARGO`), else `build`.

| Mode      | `useCargo()` reads                                                                   | `cargo.mjs` | Per request on `sail serve` |
| --------- | ------------------------------------------------------------------------------------ | ----------- | --------------------------- |
| `build`   | The data, run once in the build and bundled into the code                            | No          | Nothing                     |
| `runtime` | The default export of `/{rootBase}/{app}/cargo-data.js`                              | Yes         | `cargo-data.js`             |
| `inline`  | `const __MARINER_CARGO__=…;`, the first line of `navigator.js` (`null` as built)     | Yes         | `navigator.js`              |
| `page`    | The page's: a render call's `cargo`, else the script the backend embeds, else `null` | No          | Nothing                     |

An invalid `cargo.mode` in a config fails that app's build. After a build with `runtime` or `inline` apps the progress names them (`cargo per request on sail serve: pricing (inline), app1 (runtime)`: a static host has no `cargo-data.js`, and gives inline cargo `null`); a build with `page` apps names them on a line of their own (`cargo from the page: account (a render call's cargo, or the script the backend embeds; else null)`); the JSON report has each app's `cargo` and the build's `cargo` (the flag's mode).

`page` (experimental, with server rendering) bakes no data and writes no `cargo.mjs`, even next to a `cargo.ts`, which is sample data for `sail dev` only; its `cargo-data.js` is a `404`. See [Cargo from the backend](../guide/ssr-cargo).

`--ssr`, 2.x's name for `--cargo runtime`, fails before building (`sail build --ssr is now sail build --cargo runtime.`): the name is kept for server rendering.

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

| Option                   | Description                                                                                                                                                                                                                                                                          | Env                   | Default                         |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------- | ------------------------------- |
| `-p, --port <port>`      | Server port (a busy one: as in `sail dev`)                                                                                                                                                                                                                                           | `SAIL_PORT`           | `3000`                          |
| `-h, --hostname <host>`  | Server hostname                                                                                                                                                                                                                                                                      | `SAIL_HOSTNAME`       | `localhost`                     |
| `-b, --rootBase <base>`  | Base path for serving                                                                                                                                                                                                                                                                | `SAIL_ROOT_BASE`      | `''`                            |
| `--dist <dir>`           | Build output directory (served from `{dist}/{rootBase}`)                                                                                                                                                                                                                             | `SAIL_DIST`           | `dist`                          |
| `--preview`              | Also serve the apps' preview pages                                                                                                                                                                                                                                                   | —                     | `false`                         |
| `--overrides`            | Take overrides: header, cookie, endpoint, `?mariner=` releases in the map (a canary applies either way); with `SAIL_OVERRIDE_SECRET`, signed ones only                                                                                                                               | —                     | `false`                         |
| `--release-index`        | Answer `/{rootBase}/_mariner/releases`: each app's live release, canary and kept releases (names and declarations, no cargo), for `sail check --against <url>`                                                                                                                       | —                     | `false`                         |
| `--render`               | Answer `POST /{rootBase}/_mariner/render`, the [render endpoint](#render-endpoint) (experimental); callers send `Authorization: Bearer` with `SAIL_RENDER_SECRET`                                                                                                                    | —                     | `false`                         |
| `--render-origin <url>`  | With `--render`: the origin the browser loads the build from (the islands' `src`, the CSS links, the apps' asset URLs); none: root-relative URLs                                                                                                                                     | `SAIL_RENDER_ORIGIN`  | none                            |
| `--render-timeout <ms>`  | With `--render` or `--proxy`: how long a call (a proxied page's renders) may take; the islands not rendered by then keep their fallbacks                                                                                                                                             | `SAIL_RENDER_TIMEOUT` | `3000`                          |
| `--render-cache <size>`  | With `--render`, `--proxy` or `--preview`: the cache of the apps' kept renders in each process ([`ssr: { cache }`](../guide/ssr-caching), experimental): `64m`, `512k`, `1g`, bytes, or `off`                                                                                        | `SAIL_RENDER_CACHE`   | `64m`                           |
| `--render-threads <n>`   | With `--render`, `--proxy` or `--preview`: render in `n` [worker threads](#render-threads) of each process (experimental): a render past `--render-timeout` is stopped with its thread, which is replaced                                                                            | `SAIL_RENDER_THREADS` | none (the process's own thread) |
| `--cache-store <spec>`   | With `--render`, `--proxy` or `--preview`: a [store shared between processes](../guide/ssr-caching#a-store-shared-between-processes) behind each one's kept renders and, with `--proxy`, kept pages (experimental): `redis://host:port` or `fs:<dir>`; needs unstorage (and ioredis) | `SAIL_CACHE_STORE`    | none                            |
| `--proxy <origin>`       | Stand [in front of the site](#proxy) at `<origin>`, or `unix:<path>` for a site on a Unix socket (experimental): every path outside `/{rootBase}/` goes there, its pages' `ssr` islands rendered here; needs `--rootBase`                                                            | `SAIL_PROXY`          | off                             |
| `--proxy-mode <mode>`    | With `--proxy`: `buffered`, `in-order` or `any-order`, when a page's `Mariner-Stream` header says nothing                                                                                                                                                                            | `SAIL_PROXY_MODE`     | `buffered`                      |
| `--proxy-base <path>`    | With `--proxy`: the pages' Helm base (`/shop`), when their `Mariner-Base` header says nothing                                                                                                                                                                                        | `SAIL_PROXY_BASE`     | none                            |
| `--island-redirects`     | With `--proxy`: a buffered page whose island redirects while it renders is a `302` there ([guide](../guide/ssr-state-and-routes#an-island-s-redirect)), when its `Mariner-Island-Redirects` header says nothing                                                                      |                       | off                             |
| `--island-actions`       | With `--proxy`: a form an app's React Router rendered, sent before the app runs in the browser, runs its route's action on the server ([guide](../guide/ssr-state-and-routes#forms-and-actions)), unless the page's `Mariner-Island-Actions` header says `0`                         |                       | off                             |
| `--proxy-cache <size>`   | With `--proxy`: the [whole pages kept](../guide/proxy#whole-pages-kept) in each process (the site's `public`/`s-maxage` pages whose apps keep their renders): `64m`, `512k`, `1g`, bytes, or `off`                                                                                   | `SAIL_PROXY_CACHE`    | `64m`                           |
| `--workers <n>`          | [Processes answering the port](#workers) (`node:cluster`), each the whole server; `auto`: one per core                                                                                                                                                                               | `SAIL_WORKERS`        | `1`                             |
| `--warm <level>`         | What the server does before [`/_mariner/ready`](#health-and-readiness) says ready: `none`, `modules` (import the server modules and cargo) or `render` (and render each `ssr` app once)                                                                                              | `SAIL_WARM`           | `modules`                       |
| `--socket <path>`        | Listen on a [Unix domain socket](#unix-socket) at `<path>`, for callers on this machine; only there unless `--port` (or `SAIL_PORT`) is given too                                                                                                                                    | `SAIL_SOCKET`         | none                            |
| `--socket-mode <mode>`   | With `--socket`: the socket file's mode, octal as `chmod` takes it                                                                                                                                                                                                                   | `SAIL_SOCKET_MODE`    | `660`                           |
| `--socket-buffer <size>` | With `--socket`: the socket's [send and receive buffers](#unix-socket) raised to at least `<size>` where the system's are lower: `128k`, `1m`, bytes, or `off` for the system's                                                                                                      | `SAIL_SOCKET_BUFFER`  | `128k`                          |
| `-y, --yes`              | Never prompt (take the next free port)                                                                                                                                                                                                                                               | —                     | —                               |

### Preview Pages

`--preview` adds the [preview pages](../guide/preview) of the built apps at `/{rootBase}/_preview` (one app: `/_preview/app1`; several: `/_preview?apps=app1,app3`), the same pages `sail dev` answers: the apps as islands, in `mariner.host.html` from the working directory when there is one, with the panel. The build's `importmap.js` (a linked build's names-only map, or an `--import-map` build's) is loaded first. The panel shows a `runtime` or `inline` app's last cargo run with its mode, that a `build` app's cargo is in its code, or that a `page` app's comes from the page (its previews give it `null`).

It is off by default: `sail serve` is a production server. With it, the ready output adds the preview URL. An app named `_preview` keeps its URLs, and then there are no previews.

The islands of apps built with [`ssr: true`](../guide/server-rendering) (experimental) are rendered with their server modules, through the render service (`--render` not needed): each island pinned to the release the page's request chose, a canary's seed set on the page, `?ssr=0` for the browser only. See [Preview Pages: Server Rendering](../guide/preview#server-rendering).

### Render Endpoint

`--render` (experimental, off by default) answers `POST /{rootBase}/_mariner/render`: a backend's server sends its page's islands of `ssr` apps as JSON and gets their HTML, the head part, the page's `Cache-Control` and cookies back ([the endpoint](./server#the-render-endpoint), [the guide](../guide/render-service)). The ready output names it: `render: POST http://localhost:3000/_mariner/render (experimental; Authorization: Bearer SAIL_RENDER_SECRET)`. Plain `sail` asks about it after the preview pages, only when the dist directory has an app built with `ssr: true`. With it the [page endpoint](./server#the-page-endpoint) is answered too, `POST /{rootBase}/_mariner/page` (a backend's whole page posted, its islands rendered as `--proxy` renders a buffered page), with the same secret.

```bash
SAIL_RENDER_SECRET=… sail serve --render --render-origin https://cdn.example.com --render-timeout 2000
```

With `SAIL_RENDER_SECRET` set, a call without `Authorization: Bearer <secret>` is a `401`. Without it `sail serve` warns: anyone who reaches the server can call the endpoint, so keep it where only your backend reaches it. It also warns when `SAIL_RENDER_SECRET`, `--render-origin` or `--render-timeout` is given without `--render` (they change nothing then; `--render-timeout` applies to `--proxy` too), and when `--render-cache`, `--render-threads` or `--cache-store` is given with none of `--render`, `--proxy` and `--preview`.

The apps built with [`ssr: { cache }`](../guide/ssr-caching) have their islands' renders kept for their inputs, in each process (each `--workers` process its own): `--render-cache 256m` sizes the cache, `--render-cache off` turns it off (their renders still see only what their key holds).

`--cache-store <spec>` (`SAIL_CACHE_STORE`, experimental) puts a store shared between the processes behind each one's cache: a process asks it when it has no render of its own for an island, and replays what another process rendered ([a store shared between processes](../guide/ssr-caching#a-store-shared-between-processes)). With `--proxy` the [whole pages kept](../guide/proxy#whole-pages-kept) go there too.

```bash
npm install unstorage ioredis
SAIL_RENDER_SECRET=… sail serve --render --workers 4 --cache-store redis://cache.internal:6379
```

- **The spec**: `redis://host:port` or `rediss://…` (a URL ioredis takes: a user, a password, a database as its path), or `fs:<dir>` or a path (a directory, relative to the working directory: processes on one machine). The ready output names it, without a password: `cache store: redis://cache.internal:6379/ (the kept renders and pages, shared between processes behind each one's own; experimental)`
- **Each process its own connection**: each of `--workers` makes its store from the spec, and each of `--render-threads` too
- **unstorage** (an optional peer of mariner-fe, `^1.17.0 || ^2.0.0-beta.0`) and, for Redis, **ioredis** must be installed next to mariner-fe: without them `sail serve` exits with code 1 naming the package and its install command
- **Redis away**: a read waits 50 ms at most, then the island renders; five failures in a row leave the store alone for 10 s at a time; one warning line per problem. The pages render as without a store meanwhile
- With `--render-cache off` the store keeps no renders, and with `--proxy-cache off` no pages; `sail doctor` checks `SAIL_CACHE_STORE`

#### Render threads

A timeout stops waiting for a render, not the render: one stuck in a loop holds the process's thread, and every request behind it waits, the probes too. `--render-threads <n>` (`SAIL_RENDER_THREADS`, experimental) renders in `n` worker threads of each process, the process's own thread answering everything else (files, cargo modules, the probes, the proxy's pages, whose renders go to the threads):

```bash
SAIL_RENDER_SECRET=… sail serve --render --render-threads 2 --render-timeout 2000
```

A thread that has not answered a second after the timeout is terminated and another starts in its place, with a line naming it: `[mariner] Render thread 1 did not answer in time: stopped and replaced`. The call's islands on it come back without HTML (their fallbacks), and so do the other calls that thread had; the next calls go to the new one. `--render-cache` is shared among the threads (each keeps its part). With `--workers`, each process has its threads. See [render threads](../guide/ssr-production#render-threads) for how a call is split and what a thread costs.

### Proxy

`--proxy <origin>` (experimental, off by default) puts Mariner in front of the site: the paths under `/{rootBase}/` are the build's, every other request goes to `<origin>` (method, body, headers; `X-Forwarded-*`, `Mariner-Proxy: 1`; redirects not followed), and a `200` HTML page that comes back has its `<mariner-island … ssr>` islands rendered with the build's server modules before it goes on: read whole (`buffered`), streamed in order (`in-order`) or in any order (`any-order`), from the page's `Mariner-Stream` header or `--proxy-mode`. Anything else passes through untouched, a WebSocket to a path of the site's too: the two connections joined both ways once the site switches protocols, ended when the server stops ([WebSockets](../guide/proxy#websockets)). The ready output names it: `proxy: http://localhost:8000 answers every path outside /mfe/, its pages' ssr islands rendered here (buffered; experimental)`. See [Mariner in Front of the Site](../guide/proxy).

```bash
sail serve --rootBase mfe --proxy http://localhost:8000 --proxy-mode in-order --proxy-base /shop
```

A site on a Unix domain socket: `--proxy unix:/run/site/site.sock` (a relative path is taken from the working directory; one too long for the platform, or Windows, exits with code 1). Mariner asks it over the socket with the visitor's `Host` and the same `X-Forwarded-*` headers, so the site sees what it would behind a proxy on TCP; the ready output names it as `unix:/run/site/site.sock`. See [A site on a Unix socket](../guide/proxy#a-site-on-a-unix-socket).

Without `--rootBase` it exits with code 1: the root would be the whole site. It warns when `--proxy-mode`, `--proxy-base`, `--island-redirects`, `--island-actions` or `--proxy-cache` is given without `--proxy`. A page the site lets shared caches keep (`public` or `s-maxage`), whose apps all keep their renders (`ssr: { cache }`), is kept whole in each process for the shortest of their times and answered without asking the site, a streamed one once it has gone out to its first visitor ([whole pages kept](../guide/proxy#whole-pages-kept)): `--proxy-cache 256m` sizes that cache, `--proxy-cache off` turns it off. `--render` may be on too (one render service for both); `--render-origin` then sets the islands' `src` origin for both.

### Workers

A Node.js process runs JavaScript on one core: a server render (the render endpoint, a proxied page, a preview) holds it for as long as the render takes, and every other request waits meanwhile. `--workers <n>` runs `n` processes on the port with [`node:cluster`](https://nodejs.org/api/cluster.html), each the whole server; `auto` (or `SAIL_WORKERS=auto`) is one per core the process may use (`os.availableParallelism()`). The default, `1`, is the one process as without the option.

```bash
SAIL_RENDER_SECRET=… sail serve --rootBase mfe --proxy http://localhost:8000 --workers auto
```

- The process you start checks the options, chooses the port, then starts the workers (the same CLI) and prints the ready output once, when every worker listens, with a line saying how many: `workers: 4 processes answer the port (node:cluster), each the whole server with its own caches`. It accepts each connection and hands it to the next worker (Node's round robin); a keep-alive connection stays with its worker.
- Each worker reads the dist directory for itself: the manifests and releases at most once a second (a rollback, a promote or a canary reaches every worker within a second), each `cargo.mjs` and server module imported once per worker, the render service, the proxy, the preview pages and their last cargo runs its own. A canary's side comes from the `mariner_seed` cookie and `ETag`s from the files, so every worker answers a request alike. Memory grows with the number of workers.
- A worker that exits is replaced: `worker 41227 exited (SIGKILL): another starts in 100 ms`, then `worker 41260 answers in its place`. The other workers answer meanwhile; a connection handed to the worker in the instant it died, before the process saw it die, is lost (the client's timeout ends it). The wait doubles for each other exit within 30 s (5 s at most); a sixth within 30 s stops the server with exit code 1: run without `--workers` to see one process fail.
- Each worker [warms](#health-and-readiness) before it listens, a replacement too: the port refuses connections until the first worker listens, and a replacement takes none before it warmed (`worker 41260 answers in its place (warmed in 40 ms first)`). The ready output's `warm:` line gives the slowest worker's time.
- <kbd>Ctrl</kbd>+<kbd>C</kbd> or `SIGTERM` stops the workers gracefully: each answers `/_mariner/ready` with `503` `stopping` at once, takes no new connection, finishes the requests it is answering (a keep-alive connection is closed after its response) and exits; after 10 s the connections still open are closed. Then the server exits with code 0. A second <kbd>Ctrl</kbd>+<kbd>C</kbd> exits at once. A worker whose server process is gone exits too.
- Not in the guided setup: pass the option or set `SAIL_WORKERS`.

Behind a process manager or an orchestrator that runs one process per container, leave it at `1` and scale the containers instead. With [`mariner-fe/server`](./server) in a server of your own, run that server under `node:cluster` (or its framework's cluster mode) the same way; the [Nitro module](../guide/nitro) has Nitro's `node-cluster` preset.

### Unix socket

`--socket <path>` (`SAIL_SOCKET`, experimental) listens on a Unix domain socket, for callers on the same machine: a backend in the same VM, or a container in the same Kubernetes pod with the socket in a volume both mount. Without `--port` (or `SAIL_PORT`) it listens there only, no TCP port open, as PHP-FPM's or gunicorn's sockets do; with it, on both. Everything `sail serve` answers is answered on either: the files, the [render and page endpoints](#render-endpoint), the probes, the proxy. See [Over a Unix socket](../guide/ssr-production#over-a-unix-socket).

```bash
SAIL_RENDER_SECRET=… sail serve --render --rootBase mfe --socket /run/mariner/mariner.sock
SAIL_RENDER_SECRET=… sail serve --render --rootBase mfe --socket /run/mariner/mariner.sock --port 3000
```

- **Who may connect**: whoever may write the file. `--socket-mode` (`SAIL_SOCKET_MODE`, octal: `660`, `0600`) sets its mode, `660` by default (the owner and the group read and write, no one else). The file is made with that mode (the process's umask is set for the bind), never open to everyone first. Put the backend in the server's group (or run it as the same user), and the socket in a directory only they reach.
- **The path**: absolute, or taken from the working directory; at most 103 bytes on macOS and 107 on Linux (the address's `sun_path`, with its closing NUL), else exit code 1 naming the limit. Not on Windows (a path there is a named pipe, which Mariner does not support).
- **A file already there**: a socket nothing answers on (a server killed without closing it left it behind) is removed, with a line saying so. A server answering on it, or a file that is not a socket (a regular file, a directory, a link), stops the start with exit code 1 and is left as it was.
- **Removed on exit**: the file goes when the server stops (<kbd>Ctrl</kbd>+<kbd>C</kbd>, `SIGTERM`, a second <kbd>Ctrl</kbd>+<kbd>C</kbd>), as long as it is still the file it made.
- **With `--workers`**: the workers share the socket as they share the port (the first process binds it and hands each connection to the next worker).
- **Its buffers**: `--socket-buffer <size>` (`SAIL_SOCKET_BUFFER`, default `128k`) raises the socket's send and receive buffers to at least `<size>` where the system's are lower, and never lowers them: macOS gives a Unix socket 8 KiB each way (its TCP sockets 128 KiB), so a large page or answer crosses in many small writes and reads; Linux gives about 208 KiB, which it keeps (with a `net.core.wmem_default` below the size, each connection is raised as it is accepted). Sizes as `--proxy-cache` takes them (`128k`, `1m`, bytes from `1024`); `off` keeps the system's. It calls `setsockopt` through Node's built-in `node:ffi` (Node 26; no native addon): on Node 22 or 24, under the permission model without `--allow-ffi`, or where a call fails, one warning says so and the server runs on with the system's buffers (`off` leaves them without the warning). Node's warning that `node:ffi` is experimental is not printed; every other warning is. With `--workers` the process that binds the socket raises it, and on macOS the connections it hands each worker carry its buffers (on Linux, below the size, each worker raises the connections it gets). What it saves: [Over a Unix socket](../guide/ssr-production#over-a-unix-socket).
- **The URLs**: a request over the socket names any host (`http://localhost/mfe/…`; the host is only its `Host` header). The ready output gives the socket, its mode, the render endpoint `over` the path and the probes as curl asks them: `health: curl --unix-socket /run/mariner/mariner.sock http://localhost/mfe/_mariner/health (and /_mariner/ready; experimental)`.

It warns when `--hostname` is given with `--socket` but no port (there is no TCP port to bind), and when `--socket-mode` or `--socket-buffer` is given without `--socket`. `SAIL_RENDER_SECRET` still applies over the socket: the file's mode keeps out the machine's other users, the secret any other process of those allowed in.

### Health and readiness

Two URLs for a load balancer or an orchestrator (experimental, as server rendering), always on, `GET` or `HEAD`, `Cache-Control: no-store`, no CORS and no secret; any other method is a `405` with `Allow: GET, HEAD`:

| URL                           | Answers                                                                                                                                                   |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/{rootBase}/_mariner/health` | `200` `{"status":"ok"}` whenever the process answers. It checks nothing else: not the dist directory, not the site behind `--proxy`                       |
| `/{rootBase}/_mariner/ready`  | `200` `{"status":"ready"}` once the server warmed and is not stopping; else `503` `{"status":"warming"}` or `{"status":"stopping"}` with `Retry-After: 1` |

A probe does no work: it reads two flags. The ready output names both: `health: GET http://localhost:3000/_mariner/health (the process answers) · GET http://localhost:3000/_mariner/ready (warm, not stopping; experimental)`.

**Warming** (`--warm <level>`, `SAIL_WARM`) is what the server does as it starts, so the first requests do not pay for it:

- `modules` (default): import every server module and every `cargo.mjs` the live and canary releases name, through the caches the requests use (a module's top-level code runs then, once).
- `render`: the same, then render each `ssr` app once with empty props, which runs each app's cargo once.
- `none`: ready at once; each module is imported by the first request that needs it.

A dist directory with no `ssr` app and no per-request cargo is ready at once. A module that fails to import (or an app whose warm render fails) is logged and left cold: `/ready` still says ready once warming finished, and the ready output names the failure (`warm: shop's module failed, left cold: …`). The ready output gives the time: `warm: modules in 34 ms: 3 cargo modules, 6 server modules`.

One process listens at once and answers `warming` meanwhile; with [`--workers`](#workers) no worker listens before it warmed. `SIGINT` or `SIGTERM` turns `/ready` to `stopping` at once, then the requests being answered finish (10 s at most): a load balancer that probes `/ready` takes the server out before it closes. See [Health and readiness](../guide/ssr-production#health-and-readiness) for a Kubernetes example.

### Prerequisites

Run `sail build` (with `--cargo runtime` or `inline`, or the apps' `cargo.mode`, for per-request cargo) before `sail serve`. Without `{dist}/{rootBase}`, `sail serve` exits with code 1 and says to build first or pass `--dist`.

### How It Works

`sail serve` is Mariner's fetch handler ([`mariner-fe/server`](./server)) behind a `node:http` server. At startup it lists the apps of `{dist}/{rootBase}` (the directories with `navigator.js`).

It reads the app manifests, the release records and canaries (`_releases/`), `_shared/mariner-shared.json` and the import map again at most once a second: which files are content-hashed, which apps run cargo in which mode, and which release each app runs. Each request gets, per app, the release an override names (with `--overrides`: the `Mariner-Release` header, or the cookie `/{rootBase}/_mariner/override?app1=pr-123&return=<page>` sets), else a canary by its `mariner_seed` cookie, else the live one: in `importmap.js`/`importmap.json`, `navigator.js`, `cargo-data.js`, an inline release's copy of `navigator.js` (that release's data when the request runs it, else `null`) `/{rootBase}/_mariner/choice` (the chosen entries as JSON, for island pages without the map) and `/{rootBase}/_mariner/route?url=/shop/42` (which apps have a page at a URL, for a backend: [the route lookup](./server#the-route-lookup)). With `SAIL_OVERRIDE_SECRET` set, `--overrides` takes only values signed with it (`sail releases sign`), checked on every request, and the import map carries no releases. See [Releases](../guide/releases#overrides).

On each request to `/{appname}/cargo-data.js` (`runtime` cargo):

1. Runs the function the app's `cargo.mjs` exports (an override's or a canary's release: its own), imported once per version of the file (`cargo.mjs?v={tag}`) and kept: a deployed `cargo.mjs` is imported on its first request, and memory grows per version, not per request
2. Answers `export default {...}` with `Cache-Control: no-store`
3. If cargo fails: answers `export default null` (non-fatal)

On each request to `/{appname}/navigator.js` of an `inline` app: the same cargo run, and the release's `navigator.js` with the data in place of `/*mariner:cargo*/null` on its first line (`null` when it fails), `Cache-Control: no-store`, no `ETag`. `HEAD` runs no cargo.

Every other request under `/{rootBase}/` is a file from the dist directory, read from disk per request: content-hashed files with `Cache-Control: public, max-age=31536000, immutable`, everything else (`navigator.js`, `mariner-island.js`, pointers, import map, manifests) with `no-cache`, each with an `ETag` (`304` when the browser has it). `navigator.js`, `cargo-data.js` and the import map also say `Vary: Origin, Cookie, Mariner-Release`. `_releases/` and each app's `cargo.mjs` (server code; and the `cargo.js` of a dir an earlier mariner-fe built) are never served, however the path is written (`..` and encoded `/` included). CORS: a request with an `Origin` gets it back with `Access-Control-Allow-Credentials: true`, one without gets `*`.

### Independent Deployment

You can rebuild a single app without affecting others:

```bash
sail build --navigator app1 --cargo runtime
# Deploy dist/app1/, dist/_shared/ and the files the link step rewrote (with --import-map: the import map)
# Navigator and cargo changes are served on the next request, without a restart
```

A `runtime` app that had no `cargo.mjs` gets its `cargo-data.js`, and newly deployed hashed files are immutable, within a second.

See [Serve Mode](../guide/serve-mode) for the full guide.

---

## sail link

Link a dist directory merged from separate builds: every import of a shared package names its content-hashed module.

```bash
sail link [options]
```

| Option                  | Description                                                                                   | Env              | Default |
| ----------------------- | --------------------------------------------------------------------------------------------- | ---------------- | ------- |
| `-b, --rootBase <base>` | Base path the navigators are served from                                                      | `SAIL_ROOT_BASE` | `''`    |
| `--dist <dir>`          | Build output directory (linked in `{dist}/{rootBase}`)                                        | `SAIL_DIST`      | `dist`  |
| `--prune`               | Then delete what nothing kept needs: old releases and the files only they need                | —                | —       |
| `--keep <n>`            | With `--prune`: releases kept per app, newest first                                           | —                | `5`     |
| `--grace <duration>`    | With `--prune`: keep what was built, live or needed within this long (`12h`, `30m`, `0`)      | —                | `7d`    |
| `--dry-run`             | With `--prune`: list what it would delete, and change nothing                                 | —                | —       |
| `--json`                | With `--prune`: print the plan as JSON on stdout                                              | —                | —       |
| `--overrides`           | The names-only `importmap.js` takes `?mariner=` overrides (the default: as the dir's map did) | —                | —       |
| `--no-overrides`        | It takes none                                                                                 | —                | —       |
| `--overlay`             | Write `mariner-overlay.js`: the map opens the overlay (the default: as the dir's map did)     | —                | —       |
| `--no-overlay`          | Remove it: the map has no overlay                                                             | —                | —       |

`sail build` already links the directory. Use `sail link` when apps are built by separate jobs and their outputs copied into one directory afterwards, so every app imports the shared packages the directory now has.

### Behavior

- Indexes `_shared/` again: rewrites `_shared/mariner-shared.json` from each package's `mariner-package.json`
- Pins every import of a shared package (`/_shared/vue@3/index.js`, or a hashed URL from an earlier link) in the apps, the shared fleets' chunks and the shared packages to the hashed module the directory has, and records the pins in each manifest. A module that changes gets a new content-hashed name, and the modules that import it are relinked too. App-to-app imports (`/app2/navigator.js`) are left as they are
- Links the [releases](../guide/releases) the directory keeps too, and rewrites their records; an app live with the packages of its build (`sail rollback --with-shared`) keeps its modules as they are, and the line it prints names it (`left on the shared packages of its build: app1`)
- Records a release of each shared package whose build is not recorded yet (in a directory with releases), as a build does
- Removes the pointers of `_shared/`, which a linked directory does not use (a pointer is written only where two shared packages import each other), and replaces an `--import-map` build's `importmap.json`/`importmap.js` with the names-only `importmap.js` (a warning)
- Writes the release index (`_releases/mariner-releases.json`) and the names-only `importmap.js` again, for every app of the merged directory, taking overrides as the map there did (`--overrides`/`--no-overrides` decide)
- Changes nothing in a directory that is linked already: `sail link` prints `nothing to change`
- Writes the [island runtime](../guide/islands#versions) (not linked: it imports nothing): the newest of the `mariner-island-[hash].js` copies the merged builds brought and the running `mariner-fe`'s, as `mariner-island.js` and the record `mariner-island.json`; warns when an app was built by a newer mariner-fe than that runtime
- Exits with code 1, writing nothing, when an app imports a navigator or shared module the directory does not have, when code imports a root-relative URL outside `/{rootBase}/` (it was built for another `--rootBase`: the error names the base to build with), or when there are no built apps
- Warns, and still links, when an app's declared range does not accept the shared version
- Keeps a module it renames when a page may have loaded it (the merged builds' manifests listed it) and it still loads: `--prune` deletes it once nothing needs it

`--prune` then keeps, per app, the live release, a canary, the newest `--keep` and any built, live or replaced within `--grace` (per shared package the same, and every release of it a kept app release pins as built), and deletes the other releases' records and every content-hashed file of the app dirs, `chunks/` and `_shared/` that no kept release or live app needs, once it has stopped being needed for longer than `--grace`. It prints each file and release it deletes. It deletes the island runtime's earlier `mariner-island-[hash].js` copies too (not the current one). It never touches host pages, `index.html`, static files, `importmap.*`, `mariner-island.js`, `mariner-island.json`, `mariner-overlay.js` or anything else Mariner did not write. `--dry-run` links nothing and deletes nothing. `--keep`, `--grace`, `--dry-run` and `--json` without `--prune` exit with code 1. See [Pruning](../guide/releases#pruning).

See [Building: `sail link`](../guide/building#sail-link).

---

## sail map

Write the [import map](../guide/import-maps) for a dist directory built with `--import-map`.

```bash
sail map [options]
```

| Option                  | Description                                                                | Env               | Default |
| ----------------------- | -------------------------------------------------------------------------- | ----------------- | ------- |
| `-b, --rootBase <base>` | Base path the navigators are served from                                   | `SAIL_ROOT_BASE`  | `''`    |
| `--public-url <url>`    | Origin the files are served from (`https://cdn.example.com`)               | `SAIL_PUBLIC_URL` | —       |
| `--dist <dir>`          | Build output directory (the map is written to `{dist}/{rootBase}`)         | `SAIL_DIST`       | `dist`  |
| `--overrides`           | `importmap.js` takes `?mariner=` overrides (default: as the dir's map did) | —                 | —       |
| `--no-overrides`        | It takes none                                                              | —                 | —       |
| `--overlay`             | Write `mariner-overlay.js`: the map opens the overlay (default: as it did) | —                 | —       |
| `--no-overlay`          | Remove it: the map has no overlay                                          | —                 | —       |

`sail build --import-map` already writes the map. Use `sail map` when apps are built separately with `--import-map` and their outputs merged into one directory afterwards. A linked directory (`sail build` without `--import-map`) needs no map: `sail map` refuses it, and says to run `sail link` or to rebuild with `--import-map`.

### Behavior

- Indexes `_shared/` again: rewrites `_shared/mariner-shared.json` from each package's `mariner-package.json`, so a directory merged from separate builds lists every package; and the release index from the records in `_releases/`
- Reads every `{appname}/mariner-manifest.json` in `{dist}/{rootBase}` and writes `importmap.json` and `importmap.js` there (the script with each app's releases, for `?mariner=` overrides, when it takes them)
- Writes the island runtime as `sail link` does (the newest copy, its record), before the map, which names it (`window.__MARINER__.island`)
- Exits with code 1, writing no map, when an app imports a navigator or shared package the directory does not have, when there are no built apps, or when `--public-url` is not an origin
- Warns, and still writes the map, when an app's declared range does not accept the shared version

---

## sail releases

List the [releases](../guide/releases) of the built apps, newest first: id, build time, the live one, a canary, a release never live, and one whose files the directory lacks; then the [shared packages'](../guide/releases#shared-packages) (id, package version, build time, the live one).

```bash
sail releases [app] [options]
sail releases _shared        # the shared packages' only
sail releases vue@3          # one package's
```

| Option                  | Description                                                                                                                                                 | Env              | Default |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- | ------- |
| `-b, --rootBase <base>` | Base path the navigators are served from                                                                                                                    | `SAIL_ROOT_BASE` | `''`    |
| `--dist <dir>`          | Build output directory (`{dist}/{rootBase}`)                                                                                                                | `SAIL_DIST`      | `dist`  |
| `--json`                | The index as JSON on stdout (`apps`, `shared`), with `missing`: the files each release lacks (`app@id` → files), and `sharedMissing` (package → id → files) | —                | —       |

Exits with code 1 when the directory has no releases (or no app or package of that name).

### sail releases sign

Sign an [override](../guide/releases#signed-overrides) for `sail serve --overrides` with `SAIL_OVERRIDE_SECRET` set.

```bash
SAIL_OVERRIDE_SECRET=… sail releases sign <app> <id> [options]
```

| Option                  | Description                                                     | Default |
| ----------------------- | --------------------------------------------------------------- | ------- |
| `--expires <duration>`  | How long it is good for: `30m`, `12h`, `7d` (at least a minute) | `24h`   |
| `-b, --rootBase <base>` | Base path of the server (for the endpoint link)                 | `''`    |
| `--dist <dir>`          | Build output directory: warns when it has no such release       | `dist`  |
| `--json`                | `{ app, id, expires, value, header, endpoint }` on stdout       | —       |

It prints the value (`app1@pr-123.<expires>.<signature>`), the `Mariner-Release` header and the endpoint link. Without `SAIL_OVERRIDE_SECRET` it exits with code 1.

## sail rollback

Make an earlier release of an app, or of a shared package, live again.

```bash
sail rollback <app> [id] [options]
sail rollback <package@line> [id] [options]   # vue@3, @vue/shared@3
```

| Option          | Description                                                                                                                                                                                       |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--with-shared` | An app's release with the shared packages of its own build (its own modules as built), not the directory's ([why it is not the default](../guide/releases#an-app-with-the-packages-of-its-build)) |

Without an id: the release that was live before the live one (a release never live is skipped), or, while a canary runs, only the canary stops (the live release stays). It rewrites the app's `navigator.js`, `mariner-manifest.json` and (`runtime` and `inline` cargo) `cargo.mjs` from the release, writes the import map and the release index again, and stops a canary. Nothing is rebuilt: it works on a directory any static host serves. It exits with code 1, changing nothing, when a file the release needs is not in the directory (it names them), or when there is no release before. `--rootBase` and `--dist` as `sail releases`.

A name with `@` after its first character is a shared package (an app's name has none): its earlier build goes back for every app. The package's manifest is put back and the directory linked again (every app, release and package imports that build's modules; with `--import-map` its pointers name them), then the import map and the indexes. It lasts until the next `sail build`, which builds what is installed. `--with-shared` and `--canary` are refused for a package.

## sail promote

Make a release live, or a canary for a share of users.

```bash
sail promote <app> <id> [options]
```

| Option               | Description                                                                                               |
| -------------------- | --------------------------------------------------------------------------------------------------------- |
| `--canary <percent>` | Give the release to this share of users only (`sail serve`); `0` stops it. Not for a package              |
| `--with-shared`      | As `sail rollback --with-shared`: the release with the shared packages of its build (not with `--canary`) |

`sail promote vue@3 <id>` makes a shared package's release live for every app, as `sail rollback vue@3 <id>` does. Without `--canary` it does what `sail rollback <app> <id>` does. With it, it writes `_releases/{app}/canary.json`, which `sail serve` reads within a second; a canary of the live release, or of a release whose files the directory lacks, is refused. `--rootBase` and `--dist` as `sail releases`.

---

## sail check

Check what the built apps import from each other's navigators against what they export, before a deploy breaks a page.

```bash
sail check [options]
```

| Option                  | Description                                                                                                                | Env              | Default |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------- | ---------------- | ------- |
| `--against <dir\|url>`  | Also the apps deployed there (a dist dir, or the URL they are served from), both ways                                      | —                | —       |
| `--types`               | Also the type of each name imported, against the one the importer was built against (apps built with `sail build --types`) | —                | —       |
| `--all-releases`        | Every release the dist dir (or the server's release index) keeps, not only the live ones and canaries                      | —                | —       |
| `--dist <dir>`          | Build output directory                                                                                                     | `SAIL_DIST`      | `dist`  |
| `-b, --rootBase <base>` | Base path of the build (`{dist}/{rootBase}`)                                                                               | `SAIL_ROOT_BASE` | `''`    |
| `--json`                | Print the report as JSON on stdout (the lines go to stderr), for CI                                                        | —                | —       |

Every build records in `mariner-manifest.json` the names each app imports from each other app (`imports: { "shared": ["pinia", "useCounter"] }`; `*` for a namespace import, `export *` or `import()`). `sail check` compares them with each app's `exports`, for every version a page may run: the live one and a running canary. With `--against` it adds the deployed apps the dist dir does not have (from `{url}/{app}/mariner-manifest.json`, for the apps the dir has, the ones they import and those the deployed import map lists) and compares both ways: the dist dir's apps against the deployed ones, and the deployed ones against the dist dir's. From a URL it asks the server's release index first (`{url}/_mariner/releases`, `sail serve --release-index`), which gives the canaries and the kept releases too; a static host has none, and then only the live apps are seen.

With `--types`, each name imported is also compared with its type: the provider's declarations now must be assignable to the ones the importer was built against (and for `navigator`, the importer's props to the provider's), with the workspace's TypeScript (tsgo for TypeScript 7), in one run of about 0.1–0.2 s. Versions without declarations (a JavaScript app, a build without `--types`) are warnings, and so is a name missing from them; no TypeScript in the workspace fails. `--json` adds `types` (`typescript`, `checked`, `names`, `problems` with TypeScript's message, `skipped`).

It also checks [Lighthouse](../guide/lighthouse): each manifest records what the app does with it (`lighthouse: { defines, reads, calls, emits, listens, dynamic? }`), and for versions a page may run together these fail: two definitions of a beacon with other owner lists or both without owners, a definer its own owner list leaves out (or whose listed owners never define the beacon), an action (or a [task](../guide/lighthouse#tasks-actions-that-wait)) called that a definer does not have. A beacon read or called that no app defines, an event listened to that no app emits ("fine if the host page …"; none while an app's keys are `dynamic`), and two definitions with other actions or tasks are warnings. The summary line ends with `Lighthouse: 1 beacon and 1 event of 2 apps, their definitions and action calls in agreement`. `--json` adds `lighthouse` (`apps`, `beacons`, `events`, `problems`: `{ kind: 'owners-differ' | 'unowned' | 'outside-owners' | 'owners-absent' | 'unknown-action', key, … }`, `warnings`: `{ kind: 'not-defined' | 'not-emitted' | 'actions-differ', key, … }`, `dynamic`). With `--types` it also compares each `MarinerState`/`MarinerEvents` key two apps both declare (`types.lighthouse: { checked, keys }`; a problem has `lighthouse: 'MarinerState' | 'MarinerEvents'`).

It also checks [Helm](../guide/helm)'s routes: each manifest records the routes the app declares and its links to routes by name (`helm: { tables, unread?, links?: { targets: [{ to, params }], dynamic? } }`). Two versions a page may run together whose routes match the same URLs fail, and so does a link to a route its target's version does not have, a link without a param the pattern requires, and a link to an app that is not there; routes that only overlap, a link to a route the target's build could not read, and a param the pattern does not have are warnings. The summary line ends with `Helm: 7 routes of 3 apps, no URL two apps claim, 9 links by name to routes there with their params`. `--json` adds `helm` (`apps`, `routes`, `links`, `problems` (`kind`: `conflict`, `no-app`, `no-route`, `missing-params`), `warnings` (`overlap`, `unread-route`, `extra-params`), `dynamic`).

Exit code `1` when an import is not exported, or (with `--types`) its type changed, or a Lighthouse beacon definition would be refused or an action called is not defined (or, with `--types`, a key two apps declare differently), or two apps claim the same URLs, or a link by name breaks; an app imported that is not there, and a manifest of a build before Mariner recorded imports, are warnings. See [Checking Imports Across Apps](../guide/check#lighthouse).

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

`.mariner/mariner.d.ts` — contains `declare module 'navigator:appname'` blocks for each TypeScript navigator (a navigator's props included: `Navigator<{ readonly title?: string }>`, a `.vue` or `.svelte` component's too), and a global `MarinerIslands` interface mapping each app that exports a navigator to its props, which types [islands](../guide/islands#typed-islands).

### Behavior

- In a terminal, a live task list like `sail build`'s: a row per app as it ends, a failed app with its output and error; plain lines otherwise
- Every app runs even when one fails; `.mariner/mariner.d.ts` is then kept as it was and the exit code is `1`
- JavaScript navigators (`navigator.js`) are **skipped** — no type declarations generated
- Uses Rolldown with `rolldown-plugin-dts` and your project's TypeScript (5.x, 6.x or 7) to extract types, with the app's nearest `tsconfig.json` (the referenced one that includes the navigator, when that one only lists `references`)
- A navigator whose declarations come from `.vue` files gets the app's Vue-aware declaration emit (TypeScript 7.1+ content mappers, Golar on TypeScript 7, vue-tsc on 5/6), else its props read with `@vue/compiler-sfc`; the row names the tool (`.vue: golar`, `content-mappers`) and, for the fallback, what to install. See [`.vue` Components](../guide/type-generation#vue-components)
- A navigator whose declarations come from `.svelte` files gets its components' props read with the app's `svelte/compiler` (`.svelte: svelte/compiler`). See [`.svelte` Components](../guide/type-generation#svelte-components)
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
│  ✔ Node 26.14.0 (mariner-fe needs ^22.19.0 || ^24.11.0 || >=26.0.0)
│  ✔ TypeScript 7.0.2 for 7 TypeScript apps
│
◇  Workspace
│  ✔ 8 apps: app1, app2, app3, envs, js-test, lazy, shared, tailwind-vue
│  ✖ Apps with the same name (one URL, /{name}/navigator.js, for both)
│      shared: apps/shared, legacy/shared
│      fix: Give each app its own mariner name in its mariner.config
│  …
└  1 problem · 1 warning
```

| Group               | Checks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Environment         | Node against `mariner-fe`'s `engines` (✖); the TypeScript each TypeScript app has installed, for `sail generate` (`>=5`, ▲)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Workspace           | Apps found (✖ none); configs that fail to load (✖); apps without a navigator (▲); two apps with one name, or an app named `_shared`, `_fleet`, `_preview`, `_releases` or `_mariner`, URLs Mariner keeps (✖); a fleet config with a mistake, or two of them (✖); fleets naming apps the workspace lacks (▲); options that have no effect: an app option its shared fleet does not take, or the `defaults` of an app's second fleet (▲); the settings in effect, each with its value and where it comes from (the fleet config, a `SAIL_*` variable); each app's Vite against `mariner-fe`'s peer range (✖)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Shared dependencies | A shared package not installed for its app (▲); an app whose declared range does not accept the version shared, the highest installed per compatibility line (▲, as `sail build` warns)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Dev server          | The dev port, and the HMR ports (▲ when in use): one per Vite server (an isolated app, or a shared fleet), for the apps `sail dev` ran last (else every app); the `--https` certificate cache, `node_modules/.mariner/_pem.key`: until when it is valid, or that the next `sail dev --https` makes a new one (expired, valid for two days or less, or not a certificate); the preview pages' host template, `mariner.host.html`: found, and with its `<!-- mariner -->` placeholder (▲ without)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Types               | `.mariner/mariner.d.ts` missing, without an app, or older than a TypeScript navigator (▲, fix: `sail generate --all`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Build               | Links: an import of a shared package not pinned to the module `{dist}/{rootBase}` has (▲, fix: `sail link`), a navigator or shared module it lacks (✖), linked and `--import-map` apps in one directory (▲). Import map: with `--import-map`, a map that lacks an app or is older than a build (▲; none is fine); in a linked directory, the names-only map naming every app (▲ out of date or missing, fix: `sail link`), or a full map left by an `--import-map` build (▲); a map built with `--overlay` says so. Island runtime: `mariner-island.js` with its record and hashed copy (✔ with its mariner-fe version), missing or without a record (▲), a record naming a copy the directory lacks (▲), apps built by a newer mariner-fe than the runtime (▲, each named; fix: `sail link` with that mariner-fe). Releases: an index that does not match the records, a live release without a record, a release whose files the directory lacks (a shared package's too), a canary of a release it does not have, an app live with the shared packages of its build (`sail rollback --with-shared`, until it is linked again) (▲); ✔ with the count, the shared packages' and the canaries. Exports: an import of another app's navigator that app (or its canary) does not export (✖, as `sail check`). Cargo: a `cargo` in a `mariner.config` that is not `{ mode: 'build' \| 'runtime' \| 'inline' \| 'page' }` (✖, its build would fail), a `runtime` or `inline` app built without its `cargo.mjs`, an `inline` app whose `navigator.js` lost its cargo line (✖); ✔ naming the apps whose cargo `sail serve` runs per request (a static host has none) and the `page` apps (their cargo from the page), noting a `page` app's `cargo.ts` as sample data for `sail dev`. Server rendering (experimental): an `ssr` that is neither a boolean nor `{ cache }`, or a `cache` it cannot take (Vite's `ssr` options go in `environments.ssr`), an app with `ssr: true` whose navigator, or a file its relative imports reach, imports an app without `ssr: true` outside its shared fleet (its renders load that app's server module, which is not built) or has `export * from` another app (its server build refuses it; type-only imports are fine), a Preact app with `ssr: true` without `preact-render-to-string` installed (its server module renders with it; fix: install it), a Svelte app with `ssr: true` on Svelte older than 5.20 (`$props.id()` and `render`'s `idPrefix`, the ids hydration finds; fix: upgrade it), a Solid app with `ssr: true` on a Solid older than 2, or without `@solidjs/web` installed (fix: upgrade or install it), a Lit app with `ssr: true` without `@lit-labs/ssr` installed (its server module renders with it; fix: install it) (✖); an `ssr` app importing an app this workspace does not have, a Solid app with `ssr: true` whose `@solidjs/vite-plugin` is made without `{ ssr: true }` (its components compile without hydration keys, so every island renders again in the browser; fix: `solid({ ssr: true })`), an `ssr` app the dist directory has without its server module, built before `ssr: true`, or built with another `ssr.cache` than its config says (▲, fix: `sail build -n <app>`; with a ✖ it is listed under it, each fix for what it found); ✔ naming each app whose renders the render service keeps, with its policy (`catalog: its islands' renders kept 300 s by the render service (ssr.cache), per the header accept-language and the cookie region`), and the apps each one imports (`header imports cart (its server module loaded with it)`, a shared fleet's `(in its shared fleet: bundled into its server module)`); skipped when no app has `ssr`. Cache store (`SAIL_CACHE_STORE`, experimental: what `sail serve --cache-store` would get): a spec it cannot read, unstorage (and for Redis ioredis) not installed next to mariner-fe (✖, fix: the install command); an unstorage outside mariner-fe's range, a Redis that does not answer, no app keeping its renders (▲); ✔ with the spec, unstorage's version and the apps whose renders it shares; skipped without the variable. Skipped without a build, except the config checks |

A check is ✔ ok, ▲ a warning, ✖ a problem or – skipped (nothing to check). A group prints a skipped line once: its checks with nothing to check for one reason (no app sharing a package, no build) share a line, and `--json` still lists each check. The exit code is `1` when a check fails, `0` with warnings only.

Without a terminal the checklist is plain lines (`Environment`, then `  ok    Node 26.14.0 …`, details and `fix:` indented under a problem); the summary goes to stdout, or to stderr when a check failed. With `--json`, stdout carries only the report:

```json
{
  "version": 1,
  "ok": false,
  "cwd": "/path/to/workspace",
  "totals": { "ok": 15, "warn": 1, "fail": 1, "skip": 0 },
  "checks": [
    {
      "id": "names",
      "group": "workspace",
      "status": "fail",
      "title": "Apps with the same name (one URL, /{name}/navigator.js, for both)",
      "details": ["shared: apps/shared, legacy/shared"],
      "fix": "Give each app its own mariner name in its mariner.config"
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

| After                            | Tab offers                                                                                                                    |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `sail `                          | The commands, with their descriptions                                                                                         |
| `sail build --`                  | That command's options (`sail --` offers `sail dev`'s, the default command)                                                   |
| `-n, --navigator`                | The apps with a navigator, with their folder; in a list (`-n app1,`) the ones not typed yet                                   |
| `-f, --fleet`                    | The fleets of the fleet config, with their mode and apps                                                                      |
| `-m, --mode`                     | `development`, `production`, and every mode an `.env.<mode>` file names (workspace or app folder)                             |
| `sail create --framework`, …     | `vue`, `react`, `preact`, `svelte`, `solid`, `lit`, `vanilla`; `--language`: `ts`, `js`; `--fleet-mode`: `isolated`, `shared` |
| `sail create --shared`           | `vue`, `pinia`, `react`, `react-dom`, in a list like `-n`'s                                                                   |
| `sail completion `, `sail help ` | The shells; the commands                                                                                                      |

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
