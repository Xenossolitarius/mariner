# CLI Reference

The Mariner CLI is available as `sail` (alias `sail-cli`) after installing `mariner-fe`. All commands are powered by Commander.js.

## Common Options

`dev`, `build` and `generate` share these options:

| Option                  | Description                         | Default |
| ----------------------- | ----------------------------------- | ------- |
| `--all`                 | Select all discovered navigators    | `false` |
| `--navigator <name>`    | Select a specific navigator by name | —       |
| `--fleet <name>`        | Select a specific fleet group       | —       |
| `-m, --mode <mode>`     | Vite mode (loads `.env.{mode}`)     | varies  |
| `-b, --rootBase <base>` | Base path prefix for URLs           | `''`    |

`-t, --threads` belongs to `build` and `generate`, `-d, --debug` to `dev`.

`--rootBase` is a path without surrounding slashes: `/mfe/` and `mfe` are the same. Pass the same value to `build`, `serve` and `map`.

### Navigator Selection

When no selection flags (`--all`, `--navigator`, `--fleet`) are provided, the CLI shows an **interactive prompt** with checkboxes, letting you choose which navigators to run or build. Invalid apps (those missing a `navigator.ts/js`) appear in the list but are disabled.

The selection priority is:

1. `--all` — selects everything (overrides other flags)
2. `--navigator <name>` — selects a single app by Mariner name
3. `--fleet <name>` — selects all apps in the named fleet
4. No flags — interactive prompt

### Worker Threads

Commands that use a worker pool (`build`, `generate`) default to:

```
threads = Math.min(Math.floor(os.cpus().length / 2), 4)
```

Half of your CPU cores, capped at 4. Override with `-t`:

```bash
sail build --all --threads 8
```

### Debug Mode

The `-d` or `--debug` flag of `sail dev` enables verbose logging:

```bash
sail dev --all --debug
```

In dev mode, this logs request routing information (which URL hit which Vite server). Useful for diagnosing routing issues in multi-app setups.

---

## sail dev

Start the development server.

```bash
sail dev [options]
```

| Option                  | Description                            | Default       |
| ----------------------- | -------------------------------------- | ------------- |
| `-p, --port <port>`     | Server port                            | `3000`        |
| `-h, --hostname <host>` | Server hostname                        | `localhost`   |
| `--https`               | Enable HTTPS with auto-generated certs | `false`       |
| `-m, --mode <mode>`     | Vite mode (loads `.env.{mode}`)        | `development` |
| `--all`                 | Run all discovered navigators          | `false`       |
| `--navigator <name>`    | Run specific navigator(s)              | —             |
| `--fleet <name>`        | Run specific fleet group               | —             |
| `-b, --rootBase <base>` | Base path prefix for serving           | `''`          |
| `-d, --debug`           | Enable debug logging                   | `false`       |

### How It Works

1. Scans the workspace for `mariner.config.{ts,js}` files
2. Loads fleet config from `fleet.config.json` (if present)
3. Selects apps based on CLI flags or interactive prompt
4. Groups apps by fleet (isolated or shared mode)
5. Creates a raw `node:http` (or `node:https`) server
6. Mounts one Vite dev server per app (isolated) or per fleet (shared) in middleware mode
7. Routes incoming requests to the correct Vite server based on URL path

### HTTPS

The `--https` flag creates a self-signed certificate using `node-forge`:

```bash
sail dev --https
```

- Certificate is cached at `node_modules/.mariner/_pem.key`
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

| Option                  | Description                                                             | Default      |
| ----------------------- | ----------------------------------------------------------------------- | ------------ |
| `-m, --mode <mode>`     | Vite mode                                                               | `production` |
| `--ssr`                 | Build for SSR mode (cargo loaded per request)                           | `false`      |
| `--public-url <url>`    | Origin the files are served from, for the import map and CSS asset URLs | —            |
| `--all`                 | Build all navigators                                                    | `false`      |
| `--navigator <name>`    | Build specific navigator(s)                                             | —            |
| `--fleet <name>`        | Build specific fleet group                                              | —            |
| `-t, --threads <n>`     | Number of worker threads                                                | auto         |
| `-b, --rootBase <base>` | Base path prefix for output                                             | `''`         |

### Output

```
dist/{rootBase}/{appname}/navigator.js             # Stable pointer to the hashed module
dist/{rootBase}/{appname}/navigator-[hash].js      # Navigator code (immutable)
dist/{rootBase}/{appname}/mariner-manifest.json    # Entry, files, integrity, navigators, shared deps
dist/{rootBase}/{appname}/.vite/manifest.json      # Vite asset manifest
dist/{rootBase}/{appname}/cargo.js                 # Only with --ssr (if cargo.ts exists)
dist/{rootBase}/_shared/                           # Shared dependencies (if any app has `shared`)
dist/{rootBase}/importmap.json, importmap.js       # Optional import map
```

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

After the apps, shared dependencies are built into `_shared/` and the import map is written. Missing navigators or shared packages, and apps whose declared range does not accept the shared version, are reported as warnings.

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

| Option                  | Description                                              | Default     |
| ----------------------- | -------------------------------------------------------- | ----------- |
| `-p, --port <port>`     | Server port                                              | `3000`      |
| `-h, --hostname <host>` | Server hostname                                          | `localhost` |
| `-b, --rootBase <base>` | Base path for serving                                    | `''`        |
| `--dist <dir>`          | Build output directory (served from `{dist}/{rootBase}`) | `dist`      |

### Prerequisites

Run `sail build` (with `--ssr` for per-request cargo) before `sail serve`.

### How It Works

At startup:

1. Scans `{dist}/{rootBase}` for app directories with `navigator.js`
2. Reads the app manifests and `_shared/mariner-shared.json` to learn which files are content-hashed
3. Registers `/{appname}/cargo-data.js` for every app with a `cargo.js`

On each request to `/{appname}/cargo-data.js`:

1. Imports and runs the app's `cargo.js` with a cache-busting timestamp
2. Answers `export default {...}` with `Cache-Control: no-store`
3. If cargo fails: answers `export default null` (non-fatal)

Every other request under `/{rootBase}/` is a file from the dist directory, read from disk per request: content-hashed files with `Cache-Control: public, max-age=31536000, immutable`, everything else (pointers, import map, manifests) with `no-cache`. CORS headers are set on every response.

### Independent Deployment

You can rebuild a single app without affecting others:

```bash
sail build --ssr --navigator app1
# Deploy dist/app1/, dist/_shared/ and the import map
# Navigator and cargo changes are served on the next request, without a restart
```

::: tip
Restart the serve server to add `cargo-data.js` for a new app, and to serve newly deployed hashed files as immutable (until then they get `no-cache`).
:::

See [Serve Mode](../guide/serve-mode) for the full guide.

---

## sail map

Write the [import map](../guide/import-maps) for a dist directory.

```bash
sail map [options]
```

| Option                  | Description                                                        | Default |
| ----------------------- | ------------------------------------------------------------------ | ------- |
| `-b, --rootBase <base>` | Base path the navigators are served from                           | `''`    |
| `--public-url <url>`    | Origin the files are served from (`https://cdn.example.com`)       | —       |
| `--dist <dir>`          | Build output directory (the map is written to `{dist}/{rootBase}`) | `dist`  |

`sail build` already writes the map. Use `sail map` when apps are built separately and their outputs merged into one directory afterwards.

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

| Option               | Description                        | Default       |
| -------------------- | ---------------------------------- | ------------- |
| `-m, --mode <mode>`  | Vite mode                          | `development` |
| `--all`              | Generate for all navigators        | `false`       |
| `--navigator <name>` | Generate for specific navigator(s) | —             |
| `--fleet <name>`     | Generate for specific fleet group  | —             |
| `-t, --threads <n>`  | Number of worker threads           | auto          |

### Output

`.mariner/mariner.d.ts` — contains `declare module 'navigator:appname'` blocks for each TypeScript navigator.

### Behavior

- JavaScript navigators (`navigator.js`) are **skipped** — no type declarations generated
- Uses Rolldown with `rolldown-plugin-dts` and your project's TypeScript (5.x, 6.x or 7) to extract types
- Processing is parallelized via the worker pool
- Per-app type files are generated first, then combined into the final declaration file

See [Type Generation](../guide/type-generation) for the full guide.
