# Mariner

Open-source microfrontend framework built on Vite 8 (Rolldown). Framework-agnostic, supports Vue, React, and plain JS microfrontends with backend template integration and app islands.

## Monorepo Structure

- `packages/mariner` — Core framework library & CLI (`mariner-fe` on npm; the CLI binary is `sail`, alias `sail-cli`)
- `playground/` — Example apps and test environment
- `fleet.config.json` — Fleet mode app grouping config

**Package manager**: pnpm (workspaces defined in `pnpm-workspace.yaml`)
**Root `package.json` is `private: true`** — never published.

## Key Concepts

- **Navigator** (contract v2): Each microfrontend exports a `navigator` object via `navigator.ts/js` — the entry point for the app. `navigator.mount(target, props?)` (a CSS selector or an element) mounts one instance and returns `{ update(props), unmount(), ready? }` (`ready`: React's first commit, which islands wait for); a page may mount it several times. Adapters: `createVueNavigator(Component, { setup, name })` from `mariner-fe/navigator/vue`, `createReactNavigator(Component, { root, name })` from `mariner-fe/navigator/react` (vue/react/react-dom are optional peers). They never take the page down: an app's error is a bubbling `mariner:error` event on the target (`{ app, instance, phase: mount|render|update|unmount, error, info }`), a failed first render puts back what the target held, and `mount` throws only for a target that matches nothing; they measure `mariner:{app}:mount|update|unmount` (`performance.measure`); errors and measures carry `release` when `importmap.js` noted it (`window.__MARINER__.releases`, `MarinerPage`); `defineNavigator`, `useCargo`, `resolveTarget` and the types (`Navigator<Props>`, `MountedNavigator`, `NavigatorProps`) from `mariner-fe/navigator`
- **Islands**: `<mariner-island name="app1" props='{…}' loading="eager|visible|idle" timeout="ms">fallback</mariner-island>` mounts `{dir of the runtime}/{name}/navigator.js` in place (light DOM). Props: the `props` attribute or property, else `props-from="id"` (a bare id: a `<script type="application/json">` anywhere in the island's document, shared by islands and watched with a `MutationObserver`, looked up when the island starts, after `DOMContentLoaded`), else a direct `<script type="application/json">` child (server templates; `data-mariner="cargo"` is not props); the Islands guide has Twig, Blade, Razor, Django, Jinja/Flask and Rails examples with their documented escaping. The runtime (`src/island/`, self-contained) is `mariner-fe/island` (readable) and `mariner-island.js`: served readable by `sail dev` at `/{rootBase}/mariner-island.js`; `sail build` writes it minified (`build.config.ts` `minifyIsland`: `dist/island/mariner-island.js` + `.map`) to `dist/{rootBase}/mariner-island.js` (`no-cache`), `mariner-island-[hash].js` (+ `.map`, `immutable` in `sail serve`/Nitro) and the record `mariner-island.json`; every build's `importmap.js` names the hashed copy as `window.__MARINER__.island`. `sail link`/`sail map` keep the newest runtime by the banner's version; build, link and doctor warn about apps built by a newer mariner-fe (manifest `mariner`). It relays the adapters' `mariner:error` as `mariner-island:error` and measures `mariner:{app}:import` (detail with the island's `id`); `mountIsland(target, options)` mounts one from a script and never throws
- **Mariner Config**: Each microfrontend has a `mariner.config.ts/js` defining its settings via `defineMarinerConfig()`
- **Virtual Modules**: Apps import from other apps using `navigator:<appname>` syntax (e.g., `import { pinia } from 'navigator:shared'`)
- **Fleet**: Groups of apps configured together in `fleet.config.json`
- **Dep Isolation**: Each app gets its own Vite dev server, isolating dependencies so different apps can use different versions of the same dep
- **Cargo**: Server-side data injection via `useCargo()` and `cargo.ts` files. Dev runs the cargo on every page load. A build delivers it by the app's cargo mode (`cargo: { mode }` in its `mariner.config`, else `sail build --cargo <mode>`/`SAIL_CARGO`, else `build`): `build` puts the data in the code; `runtime` imports `/{app}/cargo-data.js`, which `sail serve` answers per request (`--ssr` was its 2.x name: it fails, naming it); `inline` makes `navigator.js` start with `const __MARINER_CARGO__=/*mariner:cargo*/null;`, which `sail serve` fills in per request (`no-store`, no integrity anywhere, no pointer with `--import-map`). A static host gives `runtime` apps no `cargo-data.js` and inline cargo `null`. Islands preload a `runtime` app's `cargo-data.js` when the build's `importmap.js` notes the modes (`window.__MARINER__.cargo`). The cargo function never sees the request. The server imports each `cargo.js` once per version of the file and calls its function per request (top-level code runs once per version)
- **Lighthouse** (`mariner-fe/lighthouse`, `/vue`, `/react`; `src/lighthouse/`): the page-wide store and event hub every app on a page shares, one reactive graph per page across bundles (the first copy used installs `globalThis[Symbol.for('mariner.lighthouse')]` `{ protocol: 1, version, forApp, inspect }`, later copies delegate; another protocol warns and keeps its own). `lighthouse(key, init?, { owner? })` → a slice (`get`, `peek`, `set`, `update`, `subscribe`): one shallow value compared with `Object.is` (no deep reactivity, no proxies; Immer's `produce` in `update()` for mutable-style writes), deep-frozen in development (`process.env.NODE_ENV`); the first `init` wins; an `owner` app's slice refuses another app's writes. `computed`, `effect`, `batch`, `untracked`, `emit`/`on` (`{ app, at }`), `persist` (local/session storage), `sync` (`BroadcastChannel`, no echo), `inspect()` (slices, a 100-entry log; costs nothing until called). Keys and events are typed by augmenting the global `MarinerState`/`MarinerEvents`. Engine: alien-signals 3.2.1's `alien-signals/system`, bundled (the core imports nothing). A callback's error never reaches another app: a `mariner:error` on `document` with `phase: 'lighthouse'` (`LighthouseErrorDetail`). `forApp(app)` attributes what an app does; the bindings (`useLighthouse`, `useLighthouseEvent`) are attributed through the adapters (`createVueNavigator` provides `Symbol.for('mariner.app')`, `createReactNavigator` an `AppContext`), which never import the core. Mariner shares the core without listing it: an app's `mariner-fe/lighthouse` loads `/{rootBase}/_shared/mariner-fe@{line}/lighthouse.js` in dev and builds (pinned, released, pruned like any shared package; nothing for an app that never imports it; `shared: ['mariner-fe']` warns and changes nothing), through a per-app facade (`\0mariner-lighthouse:{app}`: every export bound to `forApp(app)`; a binding or library in `node_modules` gets the plain URL). Each manifest records `lighthouse: { creates, reads, owns, emits, listens, dynamic? }` (Rolldown's parser over the app's sources); `sail check` reports a slice two apps own (exit 1) and warns about a slice no app creates or an event no app emits (the host page may), `sail build` warns `lighthouse-owner`; with `--types` the `MarinerState`/`MarinerEvents` keys two apps declare are compared (`declare global` blocks reach `.mariner/mariner.d.ts`). The overlay shows the slices and the log (dev: set a slice's JSON); `sail dev`'s `importmap.js` sets `window.__MARINER__.lighthouse.record`. Details and what phase 3 leaves (guide, playground): `src/lighthouse/CLAUDE.md`
- **Serve handler**: `sail serve` is Mariner's fetch handler (`(Request) => Promise<Response>`, `src/server/serve/handler.ts`) behind a hand-written `node:http` adapter (`node-adapter.ts`). It reads the dist dir through `MarinerFiles` (`read`, `stat`, `list`: disk, or a bundled table) and is exported as `mariner-fe/server` (`createMarinerHandler({ dist, rootBase, … })`, `toNodeListener`; Node, Bun, Deno). `mariner-fe/nitro` (**experimental**, Nitro `3.0.261103-rc` pinned, optional peer) is a Nitro 3 module, `modules: [mariner({ dist, rootBase })]`, that bundles the dist dir and every cargo into the server build and mounts the handler on any preset (Workers too), with Nitro's route rules (cache, headers, redirect, proxy, CORS) over Mariner's URLs. Guide: `docs/guide/nitro.md`
- **Linked build**: A built navigator is `navigator.js`, the app's code at a stable URL, described by `mariner-manifest.json`. `sail build` ends with the link step (`src/server/link/`): every import of a shared package in the dist dir (apps, fleet chunks, `_shared/` itself) is rewritten to its content-hashed URL (`/_shared/vue@3/index-[hash].js`), so one `<script type=module>` loads an app with no pointers and no import map. App-to-app imports stay on `navigator.js`. `sail link` does it for a dist dir merged from separate builds. A linked build also writes a names-only `importmap.js` (`navigator:<app>` → `{app}/navigator.js`, URLs from the script's `src`), so the dev tag works against builds; `sail link --prune` deletes what no kept release needs (`--keep`, `--grace`, `--dry-run`)
- **Releases**: every `sail build` records a release per app in `{dist}/{rootBase}/_releases/` (`--release <id>`, `--no-promote`, `--no-release`; index `_releases/mariner-releases.json`; a linked build keeps `navigator-[hash].js` for it). `sail releases`, `sail rollback <app> [id]`, `sail promote <app> <id> [--canary <percent>]` rewrite the live files from the record (no build, any static host). `sail serve` applies a canary (sticky `mariner_seed` cookie) and, with `--overrides` (off by default), overrides (`Mariner-Release` header, `mariner_release` cookie from `/{rootBase}/_mariner/override?app1=pr-123&return=…`; only values signed with `SAIL_OVERRIDE_SECRET` when it is set: `sail releases sign`); an `importmap.js` built with `sail build --overrides` (`// mariner-overrides: on`, kept by `sail link`/`sail map`) applies `?mariner=app1@pr-123` in the browser. "Preview" means the dev preview pages only: a per-request choice of a build is an **override**. Guide: `docs/guide/releases.md`
- **Shared Dependencies**: `shared: ['vue']` in a `mariner.config` loads the package from `/_shared/vue@3/index.js` (one build per compatibility line, in dev and build) instead of bundling it. Bundling stays the default; `build.rolldownOptions.external` still means host-provided
- **Lighthouse** (`mariner-fe/lighthouse`, `/vue`, `/react`; `src/lighthouse/`, design in its `CLAUDE.md`): the page-wide store and event hub every app (any framework) and the host page share. Slices are shallow signals (`lighthouse(key, init?, { owner })`: `get`/`peek`/`set`/`update`/`subscribe`, `Object.is`; replace values, never mutate: no deep reactivity or proxies, by decision), `computed`, `effect`, `batch`, `emit`/`on`, `persist`, `sync`, `inspect`, `forApp`. One runtime per page on `globalThis[Symbol.for('mariner.lighthouse')]`; Mariner shares the core without a `shared` entry (`/_shared/mariner-fe@{major}/lighthouse.js`, dev build in `sail dev`, production in builds) and binds each app's import to its name (the bindings take it from the adapter's `name`, else the island's, else `navigator`). A write to a slice another app owns: `mariner:error` (`phase: 'lighthouse'`, `info: 'owner'`) in every mode, also thrown in dev (values deep-frozen there). Typed by the apps' `declare global { interface MarinerState / MarinerEvents }` (carried to `.mariner/mariner.d.ts`); manifests record usage (`lighthouse`), `sail check` fails on two owners; every `importmap.js` maps `mariner-fe/lighthouse` for host pages; the overlay has a section. Playground: app1's cart, read by app3. Guide: `docs/guide/lighthouse.md`
- **CLI (`sail`)**: `sail create` scaffolds an app (Vue/React/vanilla, TS/JS, joins a fleet; versions from the workspace), `sail releases`/`rollback`/`promote` manage releases, `sail doctor` checks the workspace (`--json`, exit 1 on a failed check), `sail check` compares what the built apps import from each other (`imports` in `mariner-manifest.json`) with what they export (live and canary, every kept release with `--all-releases`; `--against` a deployed dir or URL, both ways, a server's `/_mariner/releases` with `sail serve --release-index`; exit 1 on a missing export; `sail build` warns `breaking-export`). `sail build --types` writes each TS app's declarations and what it was built against (`navigator-[hash].d.ts`, `imports-[hash].d.ts`, manifest `types`); `sail check --types` compares each imported name's type (and a navigator's props) with the workspace's TypeScript, `sail build --types` warns `breaking-type`. Plain `sail` in an interactive terminal is a guided setup (what to do, which apps, the options; prints `↳ next time: sail …` and remembers answers in `node_modules/.mariner/sail-choices.json`); without a TTY (or with `CI`) it runs `sail dev`, and no command ever prompts. `-y/--yes` takes the last choices; `SAIL_*` env vars set option defaults (not `MARINER_*`, which Vite exposes to apps). Prompts/UI: `@clack/prompts` + `util.styleText`
- **Import Map (opt-in, `sail build --import-map`)**: the pointer layout: `navigator.js` and `_shared/*/index.js` are pointers (`export * from "./navigator-[hash].js"`) to immutable hashed modules, and `importmap.json`/`importmap.js` map them (pointer URL → hashed URL, `navigator:*` names, integrity). Nothing requires the map; `sail map` rewrites it for a merged `--import-map` dist dir and refuses a linked one
- **CSP**: everything Mariner adds to a page (the import map scripts, the dev refresh preamble, each built app's `<style>` via `cssInjectedByJs`'s `injectCode`, the preview pages' scripts and panel style) carries the page's nonce: `<meta property="csp-nonce" nonce>` (Vite's convention), else `window.__MARINER__.nonce` (set by the page), else the script's own tag (a module: the `<script>` whose `src` is its URL), else the first `script[nonce]`; `sail dev`'s `importmap.js` adds the meta tag for Vite's dev client when there is none. Trusted Types: every script text Mariner inserts goes through the `mariner` policy (`server/utils/csp.ts` `trustedScriptLines`); the overlay loads with `import()`. Apps run under `script-src 'nonce-…' 'strict-dynamic'; style-src 'nonce-…'; require-trusted-types-for 'script'; trusted-types mariner` (plus `vue` for Vue apps). Guide: `docs/guide/csp.md`
- **Dev import map**: `sail dev` answers `/{rootBase}/importmap.js`, a classic script a host page loads first (any origin): it adds an import map of the running apps' `navigator:` names (built from its own `src`) and, when React apps run, React Fast Refresh's preamble for each of them. No hand-written preamble. It also records errors, islands and navigator loads for the dev overlay (Alt+Shift+M or `?mariner-overlay`; `src/overlay/`, built self-contained, served as `/{rootBase}/mariner-overlay.js`). A build has the overlay only with `sail build --overlay` (`mariner-overlay.js` in the dist dir, the map's `// mariner-overlay: on` line kept by link/map/rollback/promote/prune like `--overrides`), showing each app's releases in place of the cargo. Every `importmap.js` inserts an `importmap-shim` instead when es-module-shims runs in shim mode (`esmsInitOptions.shimMode` or a `module-shim`/`importmap-shim` script)
- **Preview pages**: `/{rootBase}/_preview/{app}` (or `/_preview?apps=app1,app3`, `/_preview` for all) shows apps as islands with a panel (props editor, add/unmount/remount instances, each instance's last import/mount/update/unmount times, last cargo run, errors). A `mariner.host.html` next to `fleet.config.json` is the host page (`<!-- mariner -->` marks where the islands go; its CSS and images served from `/_preview/@host/`; previews reload when it changes). `sail serve --preview` serves the same pages for a build (off by default)

## Commands

```bash
# Root scripts
pnpm dev                   # Start Mariner dev server with all playground apps
pnpm check                 # lint + format check + typecheck + unit tests
pnpm check:full            # check + integration tests + E2E tests
pnpm lint                  # oxlint (type-aware) across entire project
pnpm format                # oxfmt (format:check to verify only)
pnpm typecheck             # TypeScript 7 check of mariner-fe and every playground app (Golar for Vue apps)
pnpm test                  # Unit tests (fast, 1531 tests)
pnpm test:coverage         # Unit tests with V8 coverage
pnpm test:integration      # Build integration tests (needs `pnpm build` first)
pnpm test:e2e              # Playwright E2E tests (235 tests, 18 projects; auto-starts servers; Chromium only; needs `pnpm build` and both playground builds)
pnpm test:e2e:browsers     # Shared deps + import map E2E in Firefox and WebKit (opt-in)
pnpm test:all              # All vitest tests
pnpm client:index          # Serve static test client
pnpm client:build          # Serve built playground on port 3000
```

## Code Style

- oxfmt (`.oxfmtrc.json`): 120 char width, single quotes, no semicolons
- oxlint (`.oxlintrc.json`): type-aware rules via `oxlint-tsgolint` (e.g. no floating promises, no unbound methods), no unused vars (underscore-prefixed allowed), prefer `type` over `interface`, no explicit `any`
- 2-space indentation (`.editorconfig`)
- TypeScript 7 (`tsgo`) with `ESNext` target, `Bundler` module resolution, strict mode

## Tech Stack

- **Vite 8** (Rolldown) — build tool and dev server
- **Vitest 5** — unit + integration testing
- **Playwright** — E2E testing
- **obuild** (Rolldown) — package bundling (5 bundles: library, workers, preview panel, dev overlay, CLI)
- **Nitro 3** (`3.0.261103-rc`, devDependency and optional peer) — only for `mariner-fe/nitro` (experimental); Mariner's own server stays on `node:http`
- **TypeScript 7** everywhere; the Vue playground apps type-check `.vue` files with **Golar** (`golar tsc --noEmit`), since `vue-tsc` needs the JS compiler API that TS 7 removed; `sail generate` writes their declarations with it too (`golar tsc --declaration`), so `.vue` props reach `.mariner/mariner.d.ts`
- **pnpm 12** (`packageManager`), **Node.js 26** for development (`.nvmrc`); mariner-fe supports `^22.18.0 || ^24.11.0 || >=26.0.0` (`engines`)

## Environment

- Node version specified in `.nvmrc`
- Env vars prefixed with `MARINER_` are framework-level
- App env vars prefixed with `VITE_` are exposed to client code

## Generated Files

- `.mariner/` directories contain generated type definitions — do not edit manually
- `playground/client/files/` contains built navigator assets
- Tests use `.mariner-test-gen/` and `.mariner-test-snap/` as temp dirs (never touch real `.mariner/`)

## Dev Server Architecture

- Raw `node:http` server (no Koa/Express/connect — zero HTTP framework deps)
- One Vite dev server per app in middleware mode (dep isolation)
- URL routing: `/{appname}/navigator.js` → app's navigator entry, in every mode (a shared fleet's apps too, as in a build); `/_fleet/{fleet}/…` → a shared fleet's own Vite server; `/_shared/…` → development builds of shared dependencies (one for all apps); `/importmap.js` → the dev import map; `/mariner-island.js`, `/mariner-overlay.js` → the island runtime and the dev overlay (from the package's `dist/`); `/_preview/…` → preview pages
- CORS headers set inline, HTTPS via `node:https` with auto-generated certs (reused while valid for more than two more days)
- Dev URLs (`navigator:*`, shared packages, Vite's assets, the printed URLs) are full URLs on the dev server's origin: `--origin <url>` (`SAIL_ORIGIN`), else `--hostname`/`--port`, with the machine's network address for `--hostname 0.0.0.0` or `::`
- `r` in the dev console finds the apps again (new, removed, `fleet.config.json`), applies the started selection and restarts the Vite servers on the same port, saying what changed
- `optimizeDeps.entries` pointed at navigator files for proper pre-bundling
- Types follow the navigators (`src/server/dev/types-watch.ts`): a change to a TypeScript app's navigator or a script or `.vue` component its relative imports reach regenerates that app's block of `.mariner/mariner.d.ts` (300 ms debounce, one run at a time, coalesced; `keep` merges with the other apps' blocks); one `types` event, one console line. `--no-types` turns it off; `t` generates all

## HMR (Hot Module Replacement)

- Works out of the box for Vue, React, and CSS — no manual setup required
- **Cargo HMR**: `resolve-cargo` runs cargo through Vite's module runner (`runnerImport`) and watches every file it ran; its `hotUpdate` hook invalidates the virtual module and triggers a full page reload when `cargo.ts/js` or a file it imports changes, so the cargo runs again with the new code
- **Cross-App HMR Bridge** (`src/server/dev/hmr-bridge.ts`): In isolated mode, connects all Vite dev servers via file watchers. When a navigator file changes in one server, all other servers send `full-reload` to their browser clients so consuming apps pick up updated cross-app imports
- Shared fleet mode: Vite's native module graph handles cross-app HMR automatically (navigators resolve to actual file paths within one Vite instance)

## Publishing

Uses GitHub Actions (`.github/workflows/publish.yml`). Triggered by creating a GitHub Release:

1. Create a git tag: `git tag v2.1.0 && git push --tags`
2. Create a GitHub Release from that tag (via UI or `gh release create v2.1.0`)
3. The workflow runs: lint → typecheck → unit tests → integration tests → version → build → publish
4. Version in `package.json` is overwritten by the release tag (`v2.1.0` → `2.1.0`), before the build: the build writes it into the Lighthouse core
5. Requires `NPM_TOKEN` secret configured in repo settings

## Roadmap

`ROADMAP.md` lists the planned work after 3.0 (A + B follow-ups, 3.0 loose ends, what is left of C (the Svelte, Solid, Preact and Lit adapters; contract v2 and islands shipped in 3.0), Lighthouse's follow-ups (the bindings' app name from the build) and what it deliberately does not do, DX, production hardening, and the SSR plan: the contract's `render`/`hydrate`, `ssr` islands, edge/proxy composition, dev SSR through Vite's module runner, a per-request Lighthouse graph with its state embedded for the browser).

## Documentation

- VitePress site in `docs/` — deploy via `.github/workflows/docs.yml`
- Sidebar config: `docs/.vitepress/config.ts`
- Sections: Getting Started, Guide (Core Concepts, Framework Guides, Advanced), API Reference, Examples
