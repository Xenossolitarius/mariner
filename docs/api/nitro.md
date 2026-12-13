# Nitro API

`mariner-fe/nitro` is a [Nitro](https://nitro.build) 3 module. It puts what `sail build` wrote into a Nitro server, on any Nitro preset, and answers as [`sail serve`](./cli/serve) does. [Nitro, Route Rules and Deploy](../guide/nitro) is the guide.

```ts
// nitro.config.ts
import { defineConfig } from 'nitro'
import { mariner } from 'mariner-fe/nitro'

export default defineConfig({
  modules: [mariner({ dist: './dist', rootBase: 'cdn', overrides: true })],
})
```

::: warning Experimental
Its options and how it answers under route rules may change in a minor release. Tested with Nitro `3.0.261211-rc`. `nitro` is an optional peer (`^3.0.261211-rc`).
:::

| Export                                                                                     | What it does                             |
| ------------------------------------------------------------------------------------------ | ---------------------------------------- |
| [`mariner(options?)`](#mariner)                                                            | The module. Also the default export      |
| [`MarinerNitroOptions`](#marinernitrooptions), [`NitroCacheOptions`](#marinernitrooptions) | Its options' types                       |
| [`scanDist`, `routeRuleWarnings`](#for-tools-and-tests)                                    | Parts of the module, for tools and tests |

## mariner

```ts
function mariner(options?: MarinerNitroOptions): NitroModule
```

It runs Mariner's [handler](/api/server/) in the Nitro server. What it does when the server is built: [At Build Time](#at-build-time).

## MarinerNitroOptions

```ts
type MarinerNitroOptions = {
  dist?: string
  rootBase?: string
  overrides?: boolean
  overrideSecret?: string
  canary?: Record<string, CanaryConfig | null>
  preview?: boolean | { template?: string }
  cors?: boolean
  origin?: string
  originHeaders?: Record<string, string>
  releaseTtl?: number
  releaseIndex?: boolean
  render?: boolean | MarinerRenderOptions
  proxy?: string | (Omit<MarinerProxyOptions, 'fetch' | 'cache'> & { cache?: NitroCacheOptions })
  serverModules?: 'all' | 'live'
  renderCache?: NitroCacheOptions
  warm?: 'none' | 'modules' | 'render'
}

type NitroCacheOptions = false | { maxSize?: number; store?: string; storeTimeout?: number }
```

The options have the names of the [handler's](/api/server/), except `originHeaders`, which is its `origin.headers`.

**The build and its releases**

| Option           | `sail serve`              | Default             | What it does                                                                                                                                                        |
| ---------------- | ------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dist`           | `--dist`                  | `dist`              | Where `sail build` wrote, against Nitro's `rootDir`                                                                                                                 |
| `rootBase`       | `--rootBase`              | none                | The dir is `{dist}/{rootBase}`, served under `/{rootBase}/`                                                                                                         |
| `overrides`      | `--overrides`             | `false`             | The `Mariner-Release` header, the `mariner_release` cookie, the override endpoint                                                                                   |
| `overrideSecret` | a variable                | the variable        | Signed overrides only. Left out, the server reads `SAIL_OVERRIDE_SECRET` from its environment when it starts answering, so the secret stays out of the build        |
| `canary`         | (the dir's `canary.json`) | the dir's, as built | Canaries by app: `{ release, share }`, `null` for none                                                                                                              |
| `releaseIndex`   | `--release-index`         | `false`             | The release index at `_mariner/releases`, which [`sail check --against <url>`](../guide/check#against-what-is-deployed) reads (canaries and kept releases included) |
| `preview`        | `--preview`               | `false`             | The preview pages, with `mariner.host.html` from `rootDir` (or `{ template }`). Node-compatible presets only                                                        |
| `cors`           | (always on)               | `true`              | Mariner's CORS on its URLs. `false`: none, for a `cors` route rule to answer                                                                                        |

**The files on a static host** ([guide](../guide/nitro#an-origin-instead-of-the-files))

| Option          | `sail serve` | Default | What it does                                                                                                                                       |
| --------------- | ------------ | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `origin`        | (none)       | none    | The dist dir on a static host, read at run time. The build holds only the cargo modules of the local dir                                           |
| `originHeaders` | (none)       | none    | Headers for every request to the origin, in the build. `SAIL_ORIGIN_AUTHORIZATION` from the server's environment is sent as `Authorization`        |
| `releaseTtl`    | (1 s)        | `1000`  | How long the history and the origin's files that may change are used before they are read again, in ms. Without `origin` the files are the build's |

**Server rendering** (experimental)

| Option          | `sail serve`           | Default         | What it does                                                                                                                                                                                                                                                                                                                                          |
| --------------- | ---------------------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `render`        | `--render`             | `false`         | The render endpoint and the page endpoint ([guide](../guide/nitro#the-render-endpoint)): `true` or `{ origin, timeout, secret }`. The secret left out is `SAIL_RENDER_SECRET`, read at run time                                                                                                                                                       |
| `proxy`         | `--proxy`              | none            | Mariner in front of the page ([guide](../guide/nitro#mariner-in-front-of-the-page)): the site's origin or `{ origin, mode, base, islandRedirects, islandActions, timeout, maxBody, cache }`. Needs `rootBase`                                                                                                                                         |
| `serverModules` | (every one in the dir) | `'all'`         | With `render` or `proxy`: `'all'` every kept release's server module in the build, `'live'` the live and canary ones' ([guide](../guide/nitro#the-server-modules-in-the-build))                                                                                                                                                                       |
| `renderCache`   | `--render-cache`       | 64 MiB or 8 MiB | The cache of the renders that apps with `ssr: { cache }` keep ([guide](../guide/nitro#kept-renders)): `{ maxSize }` in bytes, `false` for none. 64 MiB where the server listens itself, 8 MiB on serverless and edge presets. `store` is the name of a Nitro storage mount the instances share, `storeTimeout` how long a read of it may take (50 ms) |
| `warm`          | `--warm`               | `'modules'`     | What the server imports as it starts, before `_mariner/ready` says ready ([guide](../guide/nitro#health-and-readiness)). Serverless and edge presets warm nothing, and warn when it is set                                                                                                                                                            |

## Advanced

### At Build Time

When the server is built, the module:

- **mounts** a middleware on `/{rootBase}/**`, and Mariner's route handler there (on every path without a `rootBase`, or with `proxy`);
- **reads `{dist}/{rootBase}`** and puts its files in the server build, each a lazy import with its size and content tag, and every `cargo.mjs` as a module of the build. So the server reads no files at run time. The build fails when the dir is not there: run `sail build` first;
- **with `origin`**, takes only the cargo modules (and, when it renders, the server modules) of the local dir, with a warning when there is none. The files are read from the origin at run time;
- **with `render` or `proxy`**, writes `#mariner/server-modules`: one lazy `import()` per `ssr` server module, the handler's `serverModules`. `serverModules` says which: every kept release's, or the live and canary ones';
- **with `proxy`**, turns on Nitro's `features.websocket` unless the config sets it (there or in `experimental.websocket`), so the site's WebSockets reach it ([guide](../guide/nitro#the-site-s-websockets)).

It warns about:

- a `headers` rule over Mariner's URLs whose `Cache-Control` lets caches keep a response, and a `cors` rule while its own CORS is on;
- with `proxy`, over the site's paths: a storable `Cache-Control`, and a cache rule that does not key `mariner_seed` (and with overrides `mariner_release` and `Mariner-Release`);
- more than 10 MiB of server modules;
- `render` or `proxy` on a `cloudflare-*` preset with `cloudflare.nodeCompat: false`;
- a cache's `store` that names no storage mount of the config;
- `preview` on a preset that is not Node-compatible, where it leaves the preview pages out.

**Cache rules.** A rule's keys (`varies`, `allowCookies`, `allowQuery`, `allowAuthorization`, with Nitro's `cache.defaults` merged in as Nitro merges them) go to the handler as its [context](/api/server/#the-context). See [Cache Rules and Mariner's Headers](../guide/nitro#cache-rules-and-mariner-s-headers).

### At Run Time

The server build imports `mariner-fe`'s `dist/nitro/runtime.mjs` (the route handler, the middleware), which imports nothing of Node, Nitro or h3. The rest are lazy chunks, each loaded on first use:

| Module                   | When                                                                                                                                          |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `dist/nitro/preview.mjs` | A Node preset with `preview`                                                                                                                  |
| `dist/nitro/render.mjs`  | `render` or `proxy`: the render service                                                                                                       |
| `dist/nitro/proxy.mjs`   | `proxy`, and `render`'s page endpoint                                                                                                         |
| `dist/nitro/upgrade.mjs` | `proxy` on the `node` and `node-cluster` presets, on the first WebSocket. The one module of these that needs Node (`node:http`, `node:https`) |

### For Tools and Tests

The parts the module is made of are exported too:

- `scanDist(distDir, { serverModules?, canary? })` gives the files, cargo modules and (with `serverModules`) server modules a dist dir gives the server build (`ScannedDist`).
- `routeRuleWarnings(routeRules, { rootBase, cors, proxy, overrides, cacheDefaults })` gives the warnings the module logs for a config's route rules.
