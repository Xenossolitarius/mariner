# CLI Reference

`sail` is Mariner's command line. It creates apps, runs the dev server, builds for production, serves a build and manages releases. It comes with the `mariner-fe` package, where `sail-cli` is the same program under another name.

```bash
sail                 # asks what you want to do, then does it
sail dev --all       # every app on the dev server
sail build --all     # every app, built for production
```

`sail --help` lists the commands and the environment variables. `sail build --help` lists one command's options, with examples. `sail --version` prints the version.

## Commands

| Command                                      | What it does                                                                         |
| -------------------------------------------- | ------------------------------------------------------------------------------------ |
| [`sail`](#guided-setup)                      | Asks which command, which apps and which options, then runs it                       |
| [`sail create`](./create)                    | Creates an app from a template                                                       |
| [`sail dev`](./dev)                          | Runs the dev server                                                                  |
| [`sail build`](./build)                      | Builds the apps for production                                                       |
| [`sail serve`](./serve)                      | Serves a build, with cache headers and data per request                              |
| [`sail releases`](./releases)                | Lists the releases of each app, and [signs overrides](./releases#sail-releases-sign) |
| [`sail rollback`](./releases#sail-rollback)  | Puts an earlier release of an app back                                               |
| [`sail promote`](./releases#sail-promote)    | Makes a release live, or gives it to a share of users                                |
| [`sail link`](./releases#sail-link)          | Links builds made apart and merged into one directory, and deletes old files         |
| [`sail map`](./releases#sail-map)            | Writes the import map of builds made with `--import-map`                             |
| [`sail check`](./check)                      | Checks that the apps still fit each other, before a deploy                           |
| [`sail doctor`](./check#sail-doctor)         | Checks the workspace, with a fix for each problem                                    |
| [`sail generate`](./check#sail-generate)     | Writes the types of the apps' navigators                                             |
| [`sail completion`](./check#sail-completion) | Prints the script for completion with <kbd>Tab</kbd>                                 |

A **navigator** is the file that says how a page starts an app ([Navigators](../../guide/navigators)). On these pages it stands for the app.

Options with no command run `sail dev`: `sail --all` is `sail dev --all`.

## Guided Setup

Run `sail` with no arguments in a terminal, and it walks you through a run:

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

Then it asks only what the command needs:

| Command    | Questions                                                                                                                                                              |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `create`   | [Its own](./create#what-it-asks)                                                                                                                                       |
| `dev`      | Fleet, apps, port, HTTPS                                                                                                                                               |
| `build`    | Fleet, apps, cargo mode, import map, [prerendering](./build#prerendering) (only when a selected app renders on the server), public URL                                 |
| `serve`    | Dist directory (it must hold a build), port, preview pages, the [render endpoint](./serve#render-endpoint) (only when the build has an app that renders on the server) |
| `generate` | Fleet, apps                                                                                                                                                            |
| `link`     | Dist directory                                                                                                                                                         |
| `map`      | Dist directory, public URL                                                                                                                                             |
| `releases` | Dist directory                                                                                                                                                         |
| `check`    | Dist directory                                                                                                                                                         |
| `doctor`   | None                                                                                                                                                                   |

In the app picker, type to filter by app, fleet or folder. <kbd>Space</kbd> or <kbd>Tab</kbd> picks an app and <kbd>Enter</kbd> confirms. Apps without a navigator are listed but cannot be picked. With a single app there is nothing to pick.

Before the command starts, `sail` prints the command line that does the same without questions:

```
└  ↳ next time: sail dev -f shared-vue -p 3001
```

Your answers are remembered in `node_modules/.mariner/sail-choices.json` and selected for you next time. <kbd>Ctrl</kbd>+<kbd>C</kbd> or <kbd>Esc</kbd> cancels without running anything. What is skipped, and what happens without a terminal, is under [Prompts and `--yes`](#prompts-and-yes).

## Navigator Selection

`dev`, `build` and `generate` work on the apps you name:

```bash
sail dev --all            # every app
sail dev -n app1,app2     # these two
sail dev -f shop          # the apps of the fleet "shop"
```

A **fleet** is a named group of apps in the workspace's config ([Fleets](../../guide/fleets)). `--fleet` together with `--all` or `--navigator` groups the selected apps by that fleet: in its `isolated` mode each app has a Vite server of its own, in its `shared` mode they have one together.

When more than one thing could name the apps, the first of these decides:

1. `--all`: every app. `--navigator` is ignored then, with a warning
2. `--navigator <names>`: the named apps
3. `--fleet <name>`: the apps of that fleet
4. The [fleet config](#the-fleet-config): its `fleet` or `all` for the command
5. One app in the workspace: that app
6. Nothing: in a terminal, `sail` asks for the fleet and then the apps. With `--yes` it takes the last selection, or every app. Otherwise the command fails and names the options to pass

## Common Options

| Option and variable                         | What it does                                                                       | Default                                          |
| ------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------ |
| `-a, --all`                                 | Every app                                                                          |                                                  |
| `-n, --navigator <names>`                   | Apps by name: `app1`, `app1,app2`, or the option repeated                          |                                                  |
| `-f, --fleet [fleet]`<br>`SAIL_FLEET`       | The apps of a fleet. Without a name, you pick one                                  |                                                  |
| `-m, --mode <mode>`<br>`SAIL_MODE`          | Vite's mode, which loads `.env.{mode}`                                             | `production` in `sail build`, else `development` |
| `-b, --rootBase <base>`<br>`SAIL_ROOT_BASE` | The path all the apps are under: with `mfe`, an app is at `/mfe/app1/navigator.js` | `''` (the root)                                  |
| `--dist <dir>`<br>`SAIL_DIST`               | The build's directory. The files are in `{dist}/{rootBase}`                        | `dist`                                           |
| `-y, --yes`                                 | [Never ask](#prompts-and-yes): take the last answers, or the defaults              |                                                  |

Who takes them:

- **`--all`, `--navigator`, `--fleet`, `--mode`**: `dev`, `build` and `generate`
- **`--rootBase`**: every command but `create` and `completion`. Slashes around it do not matter: `/mfe/` and `mfe` are the same. Every command needs the same value, so set it once, in the fleet config
- **`--dist`**: `build`, `serve`, `link`, `map`, `releases`, `rollback`, `promote`, `check` and `doctor`
- **`--yes`**: `create`, `dev`, `build`, `serve` and `generate`

Every other option is on its command's page.

### The Fleet Config

`fleet.config.ts` (or `.js`, `.json`) holds the options your workspace always uses, so that nobody types them. It is in the directory you run `sail` from:

```ts
// fleet.config.ts
import { defineFleetConfig } from 'mariner-fe'

export default defineFleetConfig({
  rootBase: 'mfe',
  fleets: { shop: ['cart', 'catalog'] },
  dev: { fleet: 'shop', port: 3100 },
  build: { all: true, cargo: 'runtime' },
})
```

An option on the command line wins over its [environment variable](#environment-variables), the variable over the file, and the file over the default. `-n`, `--fleet`, `--all` or `SAIL_FLEET` replace the file's `fleet` and `all` together.

What the file turns on, you can turn off for one run. In `dev`, `build` and `serve`, every on/off option has an opposite: `--no-import-map`, `--no-render`, `--types` for `--no-types`. So have `--proxy`, `--socket`, `--open`, `--cache-store` and `--public-url` (`--no-proxy` and so on).

The [Fleet Config reference](../fleet-config) has every key. [`sail doctor`](./check#sail-doctor) lists the settings in effect and where each comes from.

## Environment Variables

An option can take its value from a `SAIL_*` variable:

```bash
SAIL_PORT=4000 SAIL_FLEET=shared-vue sail dev --all
```

`sail` reads them from the shell's environment, not from the apps' `.env` files. The help names each one beside its option (`env: SAIL_PORT`).

| Variable              | Option             | Commands                                                                           |
| --------------------- | ------------------ | ---------------------------------------------------------------------------------- |
| `SAIL_FLEET`          | `--fleet`          | dev, build, generate                                                               |
| `SAIL_MODE`           | `--mode`           | dev, build, generate                                                               |
| `SAIL_ROOT_BASE`      | `--rootBase`       | dev, build, generate, serve, link, map, releases, rollback, promote, check, doctor |
| `SAIL_DIST`           | `--dist`           | build, serve, link, map, releases, rollback, promote, check, doctor                |
| `SAIL_PORT`           | `--port`           | dev, serve, doctor                                                                 |
| `SAIL_HOSTNAME`       | `--hostname`       | dev, serve, doctor                                                                 |
| `SAIL_ORIGIN`         | `--origin`         | dev                                                                                |
| `SAIL_OPEN`           | `--open`           | dev                                                                                |
| `SAIL_SSR`            | `--no-ssr`         | dev (`0`, `false`, `off` or `no` turn it off)                                      |
| `SAIL_CARGO`          | `--cargo`          | build                                                                              |
| `SAIL_RELEASE`        | `--release`        | build                                                                              |
| `SAIL_PUBLIC_URL`     | `--public-url`     | build, map                                                                         |
| `SAIL_THREADS`        | `--threads`        | build, generate                                                                    |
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

Two more hold secrets and have no option, because an option would show in the process list and the shell history:

| Variable               | What it is for                                                                                                                                                              |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SAIL_OVERRIDE_SECRET` | [Signed overrides](../../guide/releases#signed-overrides): [`sail releases sign`](./releases#sail-releases-sign) signs with it, and `sail serve --overrides` checks with it |
| `SAIL_RENDER_SECRET`   | The [render endpoint](./serve#render-endpoint): what a backend sends as `Authorization: Bearer` to `sail serve --render`                                                    |

The prefix is `SAIL_` and not `MARINER_`, because Vite gives the apps' code every `MARINER_*` variable (`import.meta.env`).

`NO_COLOR` turns colors off and `FORCE_COLOR` turns them on. Without a terminal the output is plain text, with no logo, boxes or spinners.

## Exit Codes

| Code  | Meaning                                                                                                                            |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `0`   | Success, and a server that was stopped. Warnings alone do not change it                                                            |
| `1`   | An error: a wrong value, nothing selected, no build to serve, an app that failed, a problem found by `sail check` or `sail doctor` |
| `130` | A prompt was canceled with <kbd>Ctrl</kbd>+<kbd>C</kbd> or <kbd>Esc</kbd>                                                          |

## Advanced

### Prompts and `--yes`

Every prompt has an option that answers it. A command asks only in an interactive terminal: with piped output, `CI` set or `TERM=dumb` it never does, and plain `sail` runs `sail dev`.

After a prompt, the command prints its command line for next time (`↳ next time: sail build -n app1,app2`) and remembers the answer.

`--yes` never asks. Where a prompt would, it takes the last answer (or the default), and prints the command line it ran (`↳ --yes ran: sail dev -n app1`).

The guided setup skips a question that the [fleet config](#the-fleet-config) or an [environment variable](#environment-variables) already answers (`SAIL_PORT`, `SAIL_FLEET`…). It offers the next free port for one in use, and refuses a busy or invalid one. It also selects the command you ran last (at first, `dev`). `create`, `releases`, `check` and `doctor` do not count, as you run them once in a while.

`sail` is built on Commander.js, with prompts from [Clack](https://github.com/bombshell-dev/clack).

### Wrong Values

A wrong value stops the command before anything starts, and the message names the option that fixes it:

| Mistake                           | In a terminal                                                 | Otherwise (exit code 1)                                                                |
| --------------------------------- | ------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `-n ap1` (no such app)            | "did you mean app1?", then the app picker, filtered           | `Error: No app "ap1", did you mean app1?` + `Name apps with sail dev --navigator …: …` |
| `--fleet shared-veu`              | "did you mean shared-vue?", then the fleet picker             | `Error: No fleet named "shared-veu" … did you mean shared-vue? (fleets: …)`            |
| `-p 3000` when the port is in use | "Port 3000 is in use. Use 3001 instead?" (`--yes` uses it)    | `Error: Port 3000 is in use on localhost` + `Pass a free port: sail dev --port 3001`   |
| `sail biuld`, `--prot`            | `error: unknown command 'biuld'` + `(Did you mean build?)`    | The same                                                                               |
| `-p abc`                          | `error: option '-p, --port <port>' argument 'abc' is invalid` | The same                                                                               |

A mistake in the fleet config stops the command too, and the message names the key: `Error: fleet.config.ts: "dev.prot" is no setting, did you mean port?`. A `fleet.config.json` that holds [only fleets](../fleet-config#only-fleets) is ignored instead, with a warning (`"shared-vue.mode" must be one of: shared, isolated`). A fleet that lists an app the workspace does not have is reported with the closest name.

### Worker Threads

`sail build` and `sail generate` work on several apps at once, in worker threads. The default is half of your CPU cores, at most 4, and never more than there are apps to build on their own:

```
threads = Math.min(Math.floor(os.cpus().length / 2), 4)
```

`--threads` sets another number:

```bash
sail build --all --threads 8
```
