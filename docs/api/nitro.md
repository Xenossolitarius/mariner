# Nitro API

::: warning Experimental
`mariner-fe/nitro` is experimental: its options and how it answers under route rules may change in a minor release. Tested with Nitro `3.0.261211-rc`; `nitro` is an optional peer (`^3.0.261211-rc`).
:::

Imported from `mariner-fe/nitro`: a [Nitro](https://nitro.build) 3 module that serves a `sail build` dist dir with Mariner's [handler](/api/server), on any Nitro preset. The guide: [Nitro, Route Rules and Deploy](/guide/nitro).

## mariner

```ts
function mariner(options?: MarinerNitroOptions): NitroModule
```

```ts
// nitro.config.ts
import { defineConfig } from 'nitro'
import { mariner } from 'mariner-fe/nitro'

export default defineConfig({
  modules: [mariner({ dist: './dist', rootBase: 'cdn', overrides: true })],
})
```

When the server is built, the module:

- mounts a middleware on `/{rootBase}/**` and Mariner's route handler there (every path without a `rootBase`, or with `proxy`);
- reads `{dist}/{rootBase}` and puts its files in the server build (each a lazy import, with its size and content tag), and every `cargo.mjs` as a module of the build, so the server reads no files at run time (the build fails when the dir is not there: run `sail build` first); with `origin`, only the cargo modules (and a warning when there is no local dir), the files read from the origin at run time;
- with `render` or `proxy` (experimental), writes `#mariner/server-modules`, one lazy `import()` per `ssr` server module (`serverModules`: every kept release's, or the live and canary ones'), the handler's `serverModules`; warns past 10 MiB of them, and on a `cloudflare-*` preset with `cloudflare.nodeCompat: false`;
- with `proxy`, turns on Nitro's `features.websocket` unless the config sets it (there or in `experimental.websocket`), so the site's WebSockets reach it ([guide](/guide/nitro#the-site-s-websockets));
- warns about route rules over Mariner's URLs that undo what it sends: a `headers` rule whose `Cache-Control` lets caches keep a response, a `cors` rule while its own CORS is on; with `proxy`, over the site's paths: a storable `Cache-Control`, a cache rule that does not key `mariner_seed` (and with overrides `mariner_release` and `Mariner-Release`);
- with `preview` on a preset that is not Node-compatible, warns and leaves the preview pages out.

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
  proxy?: string | Omit<MarinerProxyOptions, 'fetch'>
  serverModules?: 'all' | 'live'
}
```

| Option           | `sail serve`              | Handler option   | Default                                         | What it does                                                                                                                                                                                                |
| ---------------- | ------------------------- | ---------------- | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dist`           | `--dist`                  | `dist`           | `dist`                                          | Where `sail build` wrote, against Nitro's `rootDir`                                                                                                                                                         |
| `rootBase`       | `--rootBase`              | `rootBase`       | none                                            | The dir is `{dist}/{rootBase}`, served under `/{rootBase}/`                                                                                                                                                 |
| `overrides`      | `--overrides`             | `overrides`      | `false`                                         | The `Mariner-Release` header, the `mariner_release` cookie, the override endpoint                                                                                                                           |
| `overrideSecret` | `SAIL_OVERRIDE_SECRET`    | `overrideSecret` | `SAIL_OVERRIDE_SECRET`, read at run time        | Signed overrides only. Left out, the server reads the variable from its environment when it starts answering, so the secret stays out of the build                                                          |
| `canary`         | (the dir's `canary.json`) | `canary`         | the dir's, as built                             | Canaries by app: `{ release, share }`, `null` for none                                                                                                                                                      |
| `preview`        | `--preview`               | `preview`        | `false`                                         | The preview pages, with `mariner.host.html` from `rootDir` (or `{ template }`). Node-compatible presets only                                                                                                |
| `cors`           | (always on)               | `cors`           | `true`                                          | Mariner's CORS on its URLs. `false`: none, for a `cors` route rule to answer                                                                                                                                |
| `origin`         | (none)                    | `origin`         | none                                            | The dist dir on a static host, read at run time: the build holds only the cargo modules of the local dir ([guide](/guide/nitro#an-origin-instead-of-the-files))                                             |
| `originHeaders`  | (none)                    | `origin.headers` | none                                            | Headers for every request to the origin, in the build; `SAIL_ORIGIN_AUTHORIZATION` from the server's environment is sent as `Authorization`                                                                 |
| `releaseTtl`     | (1 s)                     | `releaseTtl`     | `1000` with `origin`; the build's files without | How long the history and the origin's files that may change are used before they are read again, in ms                                                                                                      |
| `releaseIndex`   | `--release-index`         | `releaseIndex`   | `false`                                         | `/{rootBase}/_mariner/releases`, the release index [`sail check --against <url>`](/guide/check#against-what-is-deployed) reads (canaries and kept releases included)                                        |
| `render`         | `--render`                | `render`         | `false`                                         | The render endpoint ([guide](/guide/nitro#the-render-endpoint)): `true` or `{ origin, timeout, secret }`; the secret left out is `SAIL_RENDER_SECRET`, read at run time                                     |
| `proxy`          | `--proxy`                 | `proxy`          | none                                            | Mariner in front of the page ([guide](/guide/nitro#mariner-in-front-of-the-page)): the site's origin or `{ origin, mode, base, islandRedirects, islandActions, timeout, maxBody, cache }`. Needs `rootBase` |
| `serverModules`  | (every one in the dir)    | `serverModules`  | `'all'`                                         | With `render` or `proxy`: `'all'` every kept release's server module in the build, `'live'` the live and canary ones' ([guide](/guide/nitro#the-server-modules-in-the-build))                               |

A cache rule's keys (`varies`, `allowCookies`, `allowQuery`, `allowAuthorization`, with Nitro's `cache.defaults` merged in as Nitro merges them) go to the handler as its [context](/api/server#the-context): see [Cache Rules and Mariner's Headers](/guide/nitro#cache-rules-and-mariner-s-headers).

## Also exported

For tooling and tests, the parts the module is made of:

- `scanDist(distDir, { serverModules?, canary? })`: the files, cargo modules and (with `serverModules`) server modules a dist dir gives the server build (`ScannedDist`).
- `routeRuleWarnings(routeRules, { rootBase, cors, proxy, overrides, cacheDefaults })`: the warnings the module logs for a config's route rules.

At run time the server build imports `mariner-fe`'s `dist/nitro/runtime.mjs` (the route handler, the middleware), which imports nothing of Node, Nitro or h3; a Node preset with `preview` also imports `dist/nitro/preview.mjs`, a build with `render` or `proxy` `dist/nitro/render.mjs` (the render service) and with `proxy` `dist/nitro/proxy.mjs`, each a lazy chunk loaded on first use. With `proxy` on the `node` and `node-cluster` presets it imports `dist/nitro/upgrade.mjs` on the first WebSocket: the one module of the four that needs Node (`node:http`, `node:https`).
