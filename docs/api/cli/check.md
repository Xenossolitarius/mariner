# sail check, doctor, generate and completion

`sail check` says whether the built apps still fit each other, and `sail doctor` whether the workspace is in order. `sail generate` writes the apps' types, and `sail completion` gives you <kbd>Tab</kbd> in the shell.

```bash
sail check           # do the built apps fit each other?
sail doctor          # is the workspace in order?
sail generate --all  # types for imports between apps
```

## sail check

Checks what the built apps use of each other against what each one has. Run it after a build and before the deploy, so that one app's change does not break another's page.

```bash
sail check [options]

sail check                                    # the apps in dist/
sail check --against https://mfe.example.com  # and the deployed ones
sail check --types                            # their types too
```

| Option                 | What it does                                                                                                                                                         |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--against <dir\|url>` | Also the apps deployed there: a dist directory, or the URL they are served from. Both ways: your apps against the deployed ones, and the deployed ones against yours |
| `--types`              | Also the type of each name imported. The apps must be built with [`sail build --types`](./build#declarations)                                                        |
| `--all-releases`       | Every release the directory keeps (or the server's [release index](./serve#options) lists), not only the live ones and the canaries                                  |
| `--json`               | Print the [report as JSON](#the-json-of-sail-check) on stdout. The lines go to stderr                                                                                |

It also takes `--dist` and `--rootBase` ([common options](./#common-options)).

It compares these, for every version that a page may run together:

- **Imports**: each name an app imports from another app is exported there
- **[Lighthouse](../../guide/lighthouse)**, the shared state: two apps that define the same beacon agree on it, and the actions called exist
- **[Helm](../../guide/helm)**, the page router: no two apps claim the same URL or query key, and links to another app's routes work

The exit code is `1` when something on a page would break, and `0` with warnings only. [What fails and what warns](#what-fails-and-what-warns) has the list. [Checking Imports Across Apps](../../guide/check) is the guide, with [CI](../../guide/check#in-ci).

## sail doctor

Checks the workspace, with a fix for each problem it finds. It builds nothing and starts no dev server.

```bash
sail doctor [options]
```

| Option and variable                        | What it does                                                                            | Default     |
| ------------------------------------------ | --------------------------------------------------------------------------------------- | ----------- |
| `-p, --port <port>`<br>`SAIL_PORT`         | The dev server's port to look at, with the ports of its hot updates                     | `3000`      |
| `-h, --hostname <host>`<br>`SAIL_HOSTNAME` | The dev server's hostname                                                               | `localhost` |
| `--json`                                   | Print the [report as JSON](#the-json-of-sail-doctor) on stdout. The list goes to stderr | off         |

It also takes `--dist` and `--rootBase` ([common options](./#common-options)), for the build to check.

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

A check is `✔` ok, `▲` a warning, `✖` a problem, or `–` skipped because there is nothing to check. The exit code is `1` when there is a `✖`, and `0` with warnings only.

| Group               | What it looks at                                                                                                                                      |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Environment         | Node's version, and the TypeScript each app has                                                                                                       |
| Workspace           | The apps and their configs, the fleet config, and the settings in effect with where each comes from                                                   |
| Shared dependencies | Each shared package is installed, in a version every app accepts                                                                                      |
| Dev server          | The ports are free, the `--https` certificate is valid, the preview pages' `mariner.host.html` is in order                                            |
| Types               | `.mariner/mariner.d.ts` is there and up to date                                                                                                       |
| Build               | The dist directory, when there is one: its links, import map, releases and imports, the apps' cargo, and [server rendering](#server-rendering-checks) |

[Every Check of `sail doctor`](#every-check-of-sail-doctor) has them one by one.

## sail generate

Writes the types of your apps' navigators, so that TypeScript knows what `navigator:app1` exports and which props an app takes.

```bash
sail generate [options]

sail generate --all            # every TypeScript app
sail generate -n app1,shared   # these two
```

| Option and variable                   | What it does              | Default                             |
| ------------------------------------- | ------------------------- | ----------------------------------- |
| `-t, --threads <n>`<br>`SAIL_THREADS` | How many apps run at once | [half the cores](./#worker-threads) |

It also takes the [common options](./#common-options) `--all`, `--navigator`, `--fleet`, `--mode`, `--rootBase` and `--yes`.

The result is `.mariner/mariner.d.ts`:

- A `declare module 'navigator:app1'` block for each TypeScript navigator, with its props (`Navigator<{ readonly title?: string }>`), those of a `.vue` or `.svelte` component too
- The global `MarinerIslands`, which types the props of [islands](../../guide/islands#typed-islands)
- The global `MarinerRoutes`, which types links to [Helm](../../guide/type-generation#routes-marinerroutes) routes

A JavaScript navigator (`navigator.js`) has no types, so it is skipped. When one app fails, the others still run, the file stays as it was and the exit code is `1`. While `sail dev` runs, it [does this for you](./dev#types).

[How `sail generate` Reads Types](#how-sail-generate-reads-types) has the tools it uses. [Type Generation](../../guide/type-generation) is the guide.

## sail completion

Prints a script for your shell. With it, <kbd>Tab</kbd> completes `sail`'s commands, their options, and the apps, fleets and releases of the workspace.

```bash
sail completion <shell>     # zsh, bash, fish or powershell
```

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

`sail` must be on your `PATH`, as the script calls it on each <kbd>Tab</kbd> (`sail complete -- <words>`). Install it globally (`npm i -g mariner-fe`), or put the project's `node_modules/.bin` on the `PATH`, for example with direnv's `PATH_add node_modules/.bin`. The script works on across `mariner-fe` versions.

What it completes is under [What Tab Offers](#what-tab-offers).

## Advanced

### What Fails and What Warns

Every build records in `mariner-manifest.json` what each app imports from the others (`imports: { "shared": ["pinia", "useCounter"] }`, with `*` for a namespace import, `export *` or `import()`), and what it does with Lighthouse (`lighthouse`) and Helm (`helm`), [key by key](../../guide/building#what-the-manifest-says-of-lighthouse-and-helm). `sail check` reads those, and no code.

| What       | Fails (exit code 1)                                                                                                                                                                                                                                                                                      | Warns                                                                                                                                                                       |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Imports    | A name that is not exported                                                                                                                                                                                                                                                                              | An app imported that is not there. A build too old to have recorded its imports                                                                                             |
| `--types`  | A name whose type no longer fits what the importer was built against. For `navigator`, props the app no longer takes. A Lighthouse key that two apps declare with other types. No TypeScript in the workspace                                                                                            | An app without declarations (JavaScript, or a build without `--types`). A name missing from them                                                                            |
| Lighthouse | Two definitions of a beacon with other owners, or both without. An app that defines a beacon and is not in its own owner list, or an owner list none of whose apps define it. An action or a [task](../../guide/lighthouse#tasks-actions-that-wait) called that an app defining the beacon does not have | A beacon used that no app defines. An event that no app sends (the page itself may). Two definitions with other actions or tasks                                            |
| Helm       | Two apps whose routes match the same URLs, or that own one query key. A link to an app or a route that is not there, without a param its pattern requires, or whose param holds something else now                                                                                                       | Routes that only overlap. A link to a route the build could not read. A param the pattern does not have. A query key two apps own, when the routes of one could not be read |

The guide explains each with its message: [Lighthouse](../../guide/check#lighthouse), [Helm](../../guide/check#helm), [Types](../../guide/check#types).

**`--against <url>`** asks the server for its release index first (`{url}/_mariner/releases`), which [`sail serve --release-index`](./serve#options) answers. It then sees the canaries and the kept releases too. A static host has none, so `sail check` reads `{url}/{app}/mariner-manifest.json`: for the apps you have, the ones they import and those in the deployed import map. It sees only the live ones then.

**`--types`** uses the workspace's own TypeScript, in one run of 0.1 to 0.2 s.

The last line sums it up: `Lighthouse: 1 beacon and 1 event of 2 apps, their definitions and action calls in agreement`, and `Helm: 7 routes of 3 apps and 2 query keys, no URL two apps claim, 9 links by name to routes there with their params`.

### The JSON of `sail check`

`--json` prints the pairs compared and their problems, with a part for each of these when there is something to say:

| Key          | What is in it                                                                                                                                                                                                                                 |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `types`      | `typescript`, `checked`, `names`, `problems` (with TypeScript's message) and `skipped`. `types.lighthouse` has `{ checked, keys }`, and a problem there names `MarinerState` or `MarinerEvents` in its `lighthouse`                           |
| `lighthouse` | `apps`, `beacons` and `events` (counts), `dynamic`, `problems` (`kind`: `owners-differ`, `unowned`, `outside-owners`, `owners-absent`, `unknown-action`) and `warnings` (`not-defined`, `not-emitted`, `actions-differ`), each with its `key` |
| `helm`       | `apps`, `routes`, `queryKeys` and `links` (counts), `dynamic`, `problems` (`kind`: `conflict`, `query-keys`, `no-app`, `no-route`, `missing-params`, `param-type`) and `warnings` (`overlap`, `query-keys`, `unread-route`, `extra-params`)   |

### Every Check of `sail doctor`

Each `mariner.config` is loaded as `sail dev` loads it. Beside each problem is its mark: `✖` or `▲`.

**Environment**

- Node against the versions `mariner-fe` supports (`✖`)
- The TypeScript of each TypeScript app, for `sail generate`: `>=5` (`▲`)

**Workspace**

- No app found, or a config that does not load (`✖`). An app without a navigator (`▲`)
- Two apps with one name, or an app named `_shared`, `_fleet`, `_preview`, `_releases` or `_mariner`, which are Mariner's URLs (`✖`)
- A fleet config with a mistake, or two of them (`✖`). A fleet that names an app the workspace does not have (`▲`)
- An option that has no effect: one that an app's shared fleet does not take, or the `defaults` of an app's second fleet (`▲`)
- Each app's Vite against the versions `mariner-fe` takes (`✖`)

**Shared dependencies**

- A shared package that is not installed for its app (`▲`)
- An app whose declared range does not accept the version shared: the highest installed in each compatibility line (`▲`)

**Dev server**

- The port, and one port for hot updates per Vite server, in use (`▲`). It looks at the apps `sail dev` ran last, or at every app
- The certificate of `sail dev --https`: until when it is valid, or that the next run makes a new one
- `mariner.host.html` without its `<!-- mariner -->` mark (`▲`)

**Types**

- `.mariner/mariner.d.ts` missing, without an app, or older than a navigator (`▲`, fix: `sail generate --all`)

**Build**, for the dist directory:

- **Links**: an import that is not pinned to the shared module the directory has (`▲`, fix: `sail link`), or of an app or module it lacks (`✖`). Linked and `--import-map` apps in one directory (`▲`)
- **Import map**: one that is missing in a linked directory, lacks an app or is older than a build (`▲`). A full map that an `--import-map` build left in a linked directory (`▲`). It also says whether the map takes overrides and has the overlay
- **Island runtime**: `mariner-island.js` missing, without its record, or with a record of a copy that is not there (`▲`). Apps built by a newer mariner-fe than it (`▲`, fix: `sail link` with that mariner-fe)
- **Releases**: a list that does not match the records, a live release without a record, a release that lacks files, a canary of a release that is not there, an app live with the shared packages of its own build (`▲`)
- **Exports**: an import that the other app, or its canary, does not export (`✖`, as `sail check`)
- **Cargo**: a `cargo` in a `mariner.config` that is not `{ mode: 'build' | 'runtime' | 'inline' | 'page' }`. A `runtime` or `inline` app without its `cargo.mjs`, or an `inline` one whose `navigator.js` lost its cargo line (`✖`). It names the apps that need `sail serve` or a backend for their data
- **Cache store** (`SAIL_CACHE_STORE`, or `serve.cacheStore` in the fleet config; experimental): a value it cannot read, or unstorage or ioredis not installed (`✖`). Another version of unstorage than mariner-fe takes, a Redis that does not answer, or no app that keeps its renders (`▲`)

Without a build, only the checks of the configs run.

### Server Rendering Checks

For apps with `ssr` in their `mariner.config` (experimental):

| Mark | What is wrong                                                                                                                               | Fix                                               |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| `✖`  | An `ssr` that is not a boolean or `{ cache, prerender }`, or a `cache` it cannot take                                                       | Vite's own `ssr` options go in `environments.ssr` |
| `✖`  | The app imports an app that has no `ssr: true` and is not in its shared fleet: that app's server module is not built                        | `ssr: true` there too. Type-only imports are fine |
| `✖`  | `export * from` another app: the server build refuses it                                                                                    | Name what you export                              |
| `✖`  | What renders the app is missing: `preact-render-to-string` for Preact, `@solidjs/web` for Solid, `@lit-labs/ssr` for Lit                    | Install it                                        |
| `✖`  | Svelte older than 5.20, or Solid older than 2                                                                                               | Upgrade it                                        |
| `▲`  | A Solid app whose `@solidjs/vite-plugin` is made without `{ ssr: true }`: every island renders again in the browser                         | `solid({ ssr: true })`                            |
| `▲`  | The app imports an app this workspace does not have                                                                                         |                                                   |
| `▲`  | The dist directory has the app without its server module, from a build before `ssr: true`, or with another `ssr.cache` than its config says | `sail build -n <app>`                             |

When all is well it names the apps that [keep their renders](../../guide/ssr-caching), with for how long and per what (`catalog: its islands' renders kept 300 s by the render service (ssr.cache), per the header accept-language and the cookie region`). It also names the apps each one imports (`header imports cart (its server module loaded with it)`).

### The JSON of `sail doctor`

With `--json`, stdout has only the report:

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

Its types are exported by `mariner-fe`: `DoctorReport`, `DoctorCheck`, `DoctorGroup` and `DoctorStatus`.

Without a terminal, and without `--json`, the list is plain lines: `Environment`, then `  ok    Node 26.14.0 …`, with the details and the `fix:` under a problem. The summary goes to stdout, or to stderr when a check failed. Checks that are skipped for one reason share a line there, and have one each in the JSON.

### How `sail generate` Reads Types

- It uses your project's own TypeScript (5, 6 or 7), through Rolldown and `rolldown-plugin-dts`. The settings are those of the app's nearest `tsconfig.json`, or of the one it lists in `references` that includes the navigator
- The props of `.vue` files come from the first of these that is there: TypeScript 7.1's content mappers, Golar on TypeScript 7, `vue-tsc` on 5 and 6. Without one, Mariner reads them with `@vue/compiler-sfc`. The app's line names the tool (`.vue: golar`, `content-mappers`), or what to install. See [`.vue` Components](../../guide/type-generation#vue-components)
- The props of `.svelte` files are read with the app's `svelte/compiler`. See [`.svelte` Components](../../guide/type-generation#svelte-components)
- Each app's types are written apart, in worker threads, then joined into the one file. In a terminal you see a row per app, as in `sail build`, and plain lines elsewhere

### What Tab Offers

| After                                                                  | <kbd>Tab</kbd> offers                                                        |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `sail `                                                                | The commands, each with what it does                                         |
| `sail build --`                                                        | That command's options. `sail --` offers those of `sail dev`                 |
| `-n, --navigator`                                                      | The apps with a navigator. In a list (`-n app1,`) the ones not typed yet     |
| `-f, --fleet`                                                          | The fleets of the fleet config, with their mode and apps                     |
| `-m, --mode`                                                           | `development`, `production`, and every mode that an `.env.<mode>` file names |
| `--cargo`, `--proxy-mode`, `--framework`, `--language`, `--fleet-mode` | The values the option takes                                                  |
| `sail create --shared`                                                 | `vue`, `pinia`, `react`, `react-dom`, `preact`, in a list as for `-n`        |
| `sail rollback`, `sail promote`, `sail releases sign`                  | The apps, then that app's releases. After `sail releases`, the apps          |
| `sail completion `, `sail help `                                       | The shells, and the commands                                                 |

The values are read from the working directory as text. No `mariner.config` is loaded and Vite does not start, so <kbd>Tab</kbd> answers at once. An app whose name is computed in its config is offered under the name in its `package.json`.
