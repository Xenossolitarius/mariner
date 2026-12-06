# Roadmap

Work planned after 3.0. Directions A (import maps) and B (shared dependencies) shipped in 3.0: see the [CHANGELOG](CHANGELOG.md). Everything below is open, roughly in the order it should be done.

Two principles from A + B carry forward: import maps stay **optional** (built apps always work by plain URL: by default `sail build` links them, so one script loads an app and everything it imports; `--import-map` is the opt-in layout with pointers and a map), and **bundling stays the default** for dependencies.

## Open question: 3.0 or 4.0

Direction C changes how `mount` works, which breaks every host page. Decide whether it goes into 3.0 before release (3.0 already breaks: Node, Vite peer, the `sail` binary, SSR cargo delivery) or waits for 4.0.

## A + B follow-ups

- **Rollback, canary and preview from `sail serve`.** The output already allows them by hand: deploy an earlier `navigator.js` (linked builds, while the hashed files it names are kept), or swap `importmap.json` or a pointer (`--import-map`). Missing: a registry of builds ("app1 → this manifest", in storage or a `sail serve` endpoint), a different map or pointer for a share of requests (canary), and an override such as `?mariner=app1@pr-123` or a cookie to test one PR build against production apps.
- **Import map in dev.** `sail dev` shares dependencies by URL but serves no map, so host pages can only use `navigator:app1` names with a built map. Serve `/importmap.js` in dev mapping `navigator:<app>` to `/{app}/navigator.js`, so the same host page code works in dev and production. Host pages in dev are often on another origin: build absolute URLs from the script's own `src`.
- **Older browsers.** Document (and test) es-module-shims for browsers without import maps or import-map `integrity`.
- **Safari and integrity.** WebKit bug 326340: an `Integrity-Policy` header combined with an import map blocks modules. Recheck before recommending integrity to Safari users.

Done in 3.0: hiding the pointer request. `sail build` links its output by default: `navigator.js` is the app's code, and every import of a shared package names its content-hashed module, so a page fetches no pointer and needs no map (`sail link` does the same for a dist dir merged from separate builds). `--import-map` keeps the pointer layout. `modulepreload` hints from `mariner-manifest.json` could still flatten the request waterfall of apps that import other apps.

## 3.0 loose ends

Found while building 3.0; small, and worth doing before or soon after the release.

- **Fail the build when an app's entry has no exports.** An app whose `mariner.config` does not use `defineMarinerConfig()` (so `build.rolldownOptions.preserveEntrySignatures` is unset) builds an empty entry module (`navigator.js`, or `navigator-[hash].js` with `--import-map`) with no exports. `sail doctor` reports it; `sail build` should fail with that message, or set the option itself.
- **Dev imports with `--hostname 0.0.0.0`.** Imports of other apps and of shared dependencies are full URLs built from `server.origin` (`--hostname` and `--port`), so binding to `0.0.0.0` gives URLs other devices cannot reach. Map `0.0.0.0`/`::` to the machine's network address, or add an `--origin` option. The docs show the workaround (bind to the network address).
- **E2E screenshots change on every run.** app1's cargo puts the current time on the page, so each `pnpm test:e2e` rewrites the tracked `e2e/screenshots/main-page.jpeg` and `shared-fleet-page.jpeg`. Freeze or mask the time in the screenshot test.
- **Dev console restart.** <kbd>r</kbd> recreates the Vite servers with reloaded configs, but does not pick up added or removed apps or changes to `fleet.config.json`; those still need a new `sail dev`.
- **One frame for the guided flow.** After plain `sail` hands over, the command opens a second frame; for `create`, `↳ next time: sail create` prints before create's own questions.
- Smaller:
  - A shared fleet build reports the whole fleet's build time for each of its apps.
  - Each shell completion request loads Vite's module, because the CLI entry imports it at the top; nothing is configured or started.
  - `sail dev --https` reuses its cached certificate by the file's age, not the certificate's dates (`sail doctor` warns when an expired one would be served).
  - `sail doctor`'s HMR port check counts every app; shared fleets need fewer ports.

## C. Navigator contract v2 and islands

- `mount(target: string | Element, props)`, `update(props)`, `unmount()`. Today Vue's `mount` takes a selector (`'#app1'`) and React's an element id (`'app3'`), and there are no props.
- Typed `defineNavigator<Props>()`, with props carried into the generated `.mariner/mariner.d.ts`. Since 3.0 it keeps the navigator's own type (`mount(id: string)`), but there are no props to type yet.
- New adapters: Svelte, Solid, Preact, Lit.
- `<mariner-island name="app1" props="…" loading="visible">`: a custom element so any backend template (Twig, Blade, Razor, Django) mounts an app with one tag. This makes "backend template integration" a real feature.

## D. Developer experience

- A dev client script served by `sail dev` that sets up host pages (the React refresh preamble, the dev import map), so nothing is copy-pasted into them.
- Re-run type generation for an app when its navigator changes during `sail dev` (a watcher, not a redesign). In 3.0, <kbd>t</kbd> in `sail dev` regenerates `.mariner/mariner.d.ts` for the TypeScript apps it runs, on demand, and `sail doctor` says when it is older than a navigator; what remains is doing it on its own, for the app that changed.
- A small overlay listing loaded navigators, their versions and cargo data.

Done in 3.0: `sail create` scaffolds a new app (Vue, React or plain JavaScript, in TypeScript or JavaScript, joining a fleet), and `sail doctor` checks a workspace.

## E. Production hardening

- A failing navigator renders a fallback instead of breaking the page.
- Performance marks per navigator.
- CSP nonce support.
- `sail check`: compare what consumers import against the deployed manifests (`exports` in `mariner-manifest.json`), to catch breaking export changes before deploying.

Done in 3.0: `immutable` cache headers for content-hashed files in `sail serve`.

## F. Server rendering and edge

- Each adapter server-renders its navigator; islands hydrate on the client.
- Rewrite the serve handler from `node:http` to the standard `(Request) => Response` shape, so serve mode and cargo run on Workers, Deno and Bun too.
