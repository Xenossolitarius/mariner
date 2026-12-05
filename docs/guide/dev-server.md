# Dev Server Architecture

Mariner's dev server is built on raw `node:http` — no Express, Koa, or connect. Each microfrontend gets its own Vite dev server in middleware mode, providing full dependency isolation during development.

## Overview

When you run `sail dev`, the framework:

1. **Discovers** all apps by scanning for `mariner.config.{ts,js}` files
2. **Selects** which apps to run (via CLI flags or interactive prompt)
3. **Groups** apps by fleet configuration (if any)
4. **Creates** a Vite dev server per app (isolated mode) or per fleet (shared mode)
5. **Mounts** each Vite server as middleware on the HTTP server
6. **Routes** requests to the correct app based on URL path

## Isolated Mode Architecture

In isolated mode, each app gets its own Vite dev server instance. This is the default behavior and provides maximum isolation.

```
Browser
  │
  ├─ GET /app1/navigator.js ──► Vite Server (app1) ──► app1/navigator.ts
  ├─ GET /app2/navigator.js ──► Vite Server (app2) ──► app2/navigator.ts
  └─ GET /shared/navigator.js ─► Vite Server (shared) ► shared/navigator.ts
```

Each Vite server:

- Has its own `node_modules` resolution
- Runs its own dependency optimization (`optimizeDeps`)
- Has its own HMR WebSocket connection
- Uses its own `mariner.config.ts` as the Vite config

### Benefits

- **True isolation**: App A using Vue 3.4 doesn't conflict with App B using Vue 3.5
- **Independent crashes**: One app's dev server crashing doesn't affect others
- **Full config independence**: Each app can use completely different Vite plugins

### Trade-offs

- **Higher memory usage**: One Vite instance per app
- **Slower startup**: Multiple servers must initialize and optimize dependencies
- **No shared pre-bundling**: Common packages are pre-bundled separately for each app

## Shared Mode Architecture

In shared mode (configured via `fleet.config.json`), all apps in a fleet share a single Vite dev server.

```
Browser
  │
  ├─ GET /app1/navigator.js ───┐
  ├─ GET /app2/navigator.js ────┼── Single Vite Server (mounted at /_fleet/fleet-name/)
  └─ GET /shared/navigator.js ─┘
```

Fleet apps keep the URL they have in isolated mode and in a build, `/{appname}/navigator.js`, so a page or another app imports them the same way whichever mode they run in.

The shared server:

- Merges plugins from all apps (deduped by plugin name)
- Has a single `optimizeDeps` pass covering all apps
- Uses one HMR WebSocket connection for all apps
- Is mounted at `/_fleet/{fleet-name}/`: its own requests (`@vite/client`, pre-bundled dependencies, the apps' source files) go there

### Benefits

- **Faster startup**: One Vite server instead of many
- **Shared pre-bundling**: Common packages optimized once
- **Lower memory**: Single `node_modules` resolution
- **Shared PostCSS**: Tailwind and other CSS tools configured once

### Trade-offs

- **No dependency isolation**: All apps must use compatible dependency versions
- **Shared plugin config**: Conflicting plugins cause errors
- **Coupled failures**: A bad plugin in one app can break the shared server

## Request Routing

The HTTP server routes requests based on URL path segments.

### Isolated Mode Routing

```
Request: GET /app1/navigator.js
         ↓
Strip base (/app1) → /navigator.js
         ↓
Pass to app1's Vite middleware
         ↓
Vite transforms and returns navigator.ts
```

### Shared Mode Routing

```
Request: GET /app1/navigator.js
         ↓
Match app base (/app1) → app1 is in the shared-vue fleet
         ↓
Rewrite to the app's files on the fleet server → /_fleet/shared-vue/app1/navigator.ts
         ↓
Pass to the fleet's Vite middleware
```

The fleet server's own URLs (`/_fleet/shared-vue/@vite/client`, `/_fleet/shared-vue/node_modules/...`) go to its middleware unchanged. Routes match whole path segments: `/shared` never takes `/shared-vue/...`.

### Special Paths

| Path Pattern                  | Handler                          |
| ----------------------------- | -------------------------------- |
| `/{appname}/navigator.js`     | Navigator entry (transformed)    |
| `/{appname}/@vite/client`     | Vite client runtime (HMR)        |
| `/{appname}/node_modules/...` | Pre-bundled dependencies         |
| `/{appname}/@react-refresh`   | React refresh runtime (if React) |
| `/{appname}/src/...`          | Source files (HMR, source maps)  |
| `/_shared/{name}@{line}/...`  | Shared dependencies (see below)  |
| `/_fleet/{fleet}/...`         | A shared fleet's Vite server     |

## HMR (Hot Module Replacement)

HMR works out of the box for all Vite-supported frameworks (Vue, React, etc.). No manual setup is required — Mariner configures HMR automatically for each dev mode.

### What Triggers HMR

| File changed                 | What happens                                                                   |
| ---------------------------- | ------------------------------------------------------------------------------ |
| Component (`.vue`, `.tsx`)   | Vite hot-updates the component in place — no full reload                       |
| CSS / Tailwind               | Styles are injected instantly via Vite's CSS HMR                               |
| `navigator.ts`               | Full page reload (entry point change)                                          |
| `cargo.ts`                   | Full page reload — cargo function re-executes and fresh data is injected       |
| Shared navigator (cross-app) | Full reload of all consuming apps via the cross-app HMR bridge (isolated mode) |

### Intra-App HMR

Within a single app, Vite's standard HMR works as expected:

- **Vue**: Component-level hot replacement via `@vitejs/plugin-vue`
- **React**: Fast Refresh via `@vitejs/plugin-react`
- **CSS**: Instant style injection without page reload
- **Other files**: Vite's module graph determines whether to hot-update or full-reload

Since each app runs on its own Vite dev server (isolated mode) or shares one (shared mode), the HMR experience is identical to a standard Vite project.

### Cross-App HMR Bridge

In isolated mode, each app has its own Vite server. When `shared/navigator.ts` changes, only the shared app's Vite server detects it. Without intervention, consuming apps like `app1` would keep running with stale imports — the browser has already cached the ES module from `/shared/navigator.js` and won't re-fetch it.

Mariner solves this with a **cross-app HMR bridge**:

1. After all Vite dev servers are created, Mariner connects their file watchers
2. When a navigator file changes in any Vite server, all OTHER servers send a `full-reload` signal to their connected browser clients
3. The consuming apps reload and re-fetch the updated navigator modules

```
shared/navigator.ts saved
       ↓
shared's Vite watcher detects change
       ↓
HMR bridge notifies app1's Vite server + app2's Vite server
       ↓
app1 and app2 send full-reload to their browser clients
       ↓
browsers reload → re-fetch /shared/navigator.js with updated code
```

::: info
In shared fleet mode, cross-app HMR works natively through Vite's module graph — navigators resolve to actual file paths within the same Vite instance, so Vite propagates changes automatically. The bridge is only needed for isolated mode.
:::

### Cargo HMR

When a `cargo.ts` or `cargo.js` file changes, or any file it imports, the cargo plugin's `hotUpdate` hook:

1. Invalidates the `virtual:mariner-cargo` module in Vite's module graph
2. Triggers a full page reload
3. On reload, the cargo runs again through Vite's module runner, so the edited files count
4. The page receives fresh cargo data

This means you can edit your cargo function, or a helper it imports, and see updated server-side data immediately — no manual refresh needed. A manual reload runs the cargo again too, so data that changes on the server shows up on the next load.

### Port Allocation

Each isolated app needs its own WebSocket port for HMR. Mariner calculates unique ports to avoid collisions:

```
hmrPort = basePort + (serverPort - 3000) * 100 + appIndex
```

For example, with the default server port 3000 and base HMR port:

- App 0: port calculated from base + index 0
- App 1: port calculated from base + index 1
- etc.

In shared mode, all apps use a single HMR port since they share one Vite instance.

### HMR Protocol

- **HTTP mode**: Uses `ws://` WebSocket protocol
- **HTTPS mode**: Uses `wss://` WebSocket protocol

The HMR client URL is configured automatically based on the server's hostname and the calculated port.

### HMR Summary by Mode

| Feature                     | Isolated Mode                | Shared Fleet Mode                    |
| --------------------------- | ---------------------------- | ------------------------------------ |
| WebSocket connections       | One per app (unique ports)   | One for all apps in fleet            |
| Intra-app component HMR     | Native Vite HMR              | Native Vite HMR                      |
| Cross-app navigator changes | Full reload via HMR bridge   | Native Vite module graph propagation |
| Cargo file changes          | Full reload via cargo plugin | Full reload via cargo plugin         |
| CSS changes                 | Instant injection            | Instant injection                    |

## HTTPS Support

Enable HTTPS with the `--https` flag:

```bash
sail dev --https
```

Mariner auto-generates a self-signed certificate using `node-forge`:

- Certificate cached at `node_modules/.mariner/_pem.key`
- 30-day validity period
- Automatically renewed when expired
- Uses `node:https` instead of `node:http` for the server

::: warning
Self-signed certificates will trigger browser security warnings. You'll need to accept the certificate or add it to your system's trust store for local development.
:::

## CORS Headers

The dev server sets permissive CORS headers on all responses:

```
Access-Control-Allow-Origin: *
Access-Control-Allow-Methods: *
Access-Control-Allow-Headers: *
```

`OPTIONS` preflight requests return `204 No Content`. This ensures microfrontends can be loaded from any host page during development, regardless of origin.

## Dependency Pre-bundling

Mariner configures Vite's `optimizeDeps.entries` to point at each app's navigator file. This tells Vite which entry points to scan for dependency discovery during pre-bundling.

Virtual module imports (`navigator:*`) are added to `optimizeDeps.exclude` to prevent Vite from trying to pre-bundle cross-app imports (they're resolved at runtime, not at the file system level).

Packages an app lists in [`shared`](./shared-dependencies) are excluded from pre-bundling too: they are served from `/_shared/` instead.

## Shared Dependencies

Apps that list a package in `shared` import it from the same URL in dev as in a build (`/_shared/vue@3/index.js`, under `--rootBase` if one is given). The dev server answers those URLs itself, with development builds of the packages, so every app on the page uses one copy whatever Vite server serves it.

- A package is built when it is first requested, with the entry points the apps have imported so far, and kept in `node_modules/.mariner/shared/`
- When an app imports a new entry point (`react/jsx-dev-runtime`), the package is rebuilt and every open page reloads, as with Vite's own dependency optimizer
- The known entry points are saved in `node_modules/.mariner/shared/specifiers.json`; the next session builds them at startup, so first requests do not wait
- Shared modules are served with `Cache-Control: no-cache`
- Every session builds the packages afresh, so upgrading a package needs only a restart

## Debug Mode

Use the `-d` or `--debug` flag to enable debug logging:

```bash
sail dev --debug
```

This logs request routing information to the console, showing which requests are handled by which Vite server. Useful for diagnosing routing issues in multi-app setups.

## Port and Host Configuration

| Flag                    | Default     | Description                        |
| ----------------------- | ----------- | ---------------------------------- |
| `-p, --port <port>`     | `3000`      | HTTP server port                   |
| `-h, --hostname <host>` | `localhost` | Hostname to bind                   |
| `--https`               | `false`     | Enable HTTPS with self-signed cert |

Example:

```bash
sail dev --port 8080 --hostname 0.0.0.0
```

This makes the dev server accessible on all network interfaces at port 8080.

::: warning
Imports of other apps and of shared dependencies are full URLs built from `--hostname` and `--port` (Vite's `server.origin`), as are Vite's own asset URLs in dev. With `0.0.0.0` those URLs point at `0.0.0.0`, which other devices cannot reach. To test on another device, bind to the machine's network address instead:

```bash
sail dev --hostname 192.168.1.20
```

:::
