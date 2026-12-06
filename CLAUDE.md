# Mariner

Open-source microfrontend framework built on Vite 8 (Rolldown). Framework-agnostic, supports Vue, React, and plain JS microfrontends with backend template integration and app islands.

## Monorepo Structure

- `packages/mariner` — Core framework library & CLI (`mariner-fe` on npm; the CLI binary is `sail`, alias `sail-cli`)
- `playground/` — Example apps and test environment
- `fleet.config.json` — Fleet mode app grouping config

**Package manager**: pnpm (workspaces defined in `pnpm-workspace.yaml`)
**Root `package.json` is `private: true`** — never published.

## Key Concepts

- **Navigator**: Each microfrontend exports a `navigator` object via `navigator.ts/js` — the entry point for the app
- **Mariner Config**: Each microfrontend has a `mariner.config.ts/js` defining its settings via `defineMarinerConfig()`
- **Virtual Modules**: Apps import from other apps using `navigator:<appname>` syntax (e.g., `import { pinia } from 'navigator:shared'`)
- **Fleet**: Groups of apps configured together in `fleet.config.json`
- **Dep Isolation**: Each app gets its own Vite dev server, isolating dependencies so different apps can use different versions of the same dep
- **Cargo**: Server-side data injection via `useCargo()` and `cargo.ts` files. Dev runs the cargo on every page load, a build bakes the data into navigator bundles, or (SSR builds) imported from `/{app}/cargo-data.js`, which the serve server answers per request
- **Linked build**: A built navigator is `navigator.js`, the app's code at a stable URL, described by `mariner-manifest.json`. `sail build` ends with the link step (`src/server/link/`): every import of a shared package in the dist dir (apps, fleet chunks, `_shared/` itself) is rewritten to its content-hashed URL (`/_shared/vue@3/index-[hash].js`), so one `<script type=module>` loads an app with no pointers and no import map. App-to-app imports stay on `navigator.js`. `sail link` does it for a dist dir merged from separate builds
- **Shared Dependencies**: `shared: ['vue']` in a `mariner.config` loads the package from `/_shared/vue@3/index.js` (one build per compatibility line, in dev and build) instead of bundling it. Bundling stays the default; `build.rolldownOptions.external` still means host-provided
- **CLI (`sail`)**: `sail create` scaffolds an app (Vue/React/vanilla, TS/JS, joins a fleet; versions from the workspace), `sail doctor` checks the workspace (`--json`, exit 1 on a failed check). Plain `sail` in an interactive terminal is a guided setup (what to do, which apps, the options; prints `↳ next time: sail …` and remembers answers in `node_modules/.mariner/sail-choices.json`); without a TTY (or with `CI`) it runs `sail dev`, and no command ever prompts. `-y/--yes` takes the last choices; `SAIL_*` env vars set option defaults (not `MARINER_*`, which Vite exposes to apps). Prompts/UI: `@clack/prompts` + `util.styleText`
- **Import Map (opt-in, `sail build --import-map`)**: the pointer layout: `navigator.js` and `_shared/*/index.js` are pointers (`export * from "./navigator-[hash].js"`) to immutable hashed modules, and `importmap.json`/`importmap.js` map them (pointer URL → hashed URL, `navigator:*` names, integrity). Nothing requires the map; `sail map` rewrites it for a merged `--import-map` dist dir and refuses a linked one

## Commands

```bash
# Root scripts
pnpm dev                   # Start Mariner dev server with all playground apps
pnpm check                 # lint + format check + typecheck + unit tests
pnpm check:full            # check + integration tests + E2E tests
pnpm lint                  # oxlint (type-aware) across entire project
pnpm format                # oxfmt (format:check to verify only)
pnpm typecheck             # TypeScript 7 check of mariner-fe and every playground app (Golar for Vue apps)
pnpm test                  # Unit tests (fast, 810 tests)
pnpm test:coverage         # Unit tests with V8 coverage
pnpm test:integration      # Build integration tests (needs `pnpm build` first)
pnpm test:e2e              # Playwright E2E tests (auto-starts servers; Chromium only)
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
- **obuild** (Rolldown) — package bundling (3 entry groups: library, workers, CLI)
- **TypeScript 7** everywhere; the Vue playground apps type-check `.vue` files with **Golar** (`golar tsc --noEmit`), since `vue-tsc` needs the JS compiler API that TS 7 removed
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
- URL routing: `/{appname}/navigator.js` → app's navigator entry, in every mode (a shared fleet's apps too, as in a build); `/_fleet/{fleet}/…` → a shared fleet's own Vite server; `/_shared/…` → development builds of shared dependencies (one for all apps)
- CORS headers set inline, HTTPS via `node:https` with auto-generated certs
- `optimizeDeps.entries` pointed at navigator files for proper pre-bundling

## HMR (Hot Module Replacement)

- Works out of the box for Vue, React, and CSS — no manual setup required
- **Cargo HMR**: `resolve-cargo` runs cargo through Vite's module runner (`runnerImport`) and watches every file it ran; its `hotUpdate` hook invalidates the virtual module and triggers a full page reload when `cargo.ts/js` or a file it imports changes, so the cargo runs again with the new code
- **Cross-App HMR Bridge** (`src/server/dev/hmr-bridge.ts`): In isolated mode, connects all Vite dev servers via file watchers. When a navigator file changes in one server, all other servers send `full-reload` to their browser clients so consuming apps pick up updated cross-app imports
- Shared fleet mode: Vite's native module graph handles cross-app HMR automatically (navigators resolve to actual file paths within one Vite instance)

## Publishing

Uses GitHub Actions (`.github/workflows/publish.yml`). Triggered by creating a GitHub Release:

1. Create a git tag: `git tag v2.1.0 && git push --tags`
2. Create a GitHub Release from that tag (via UI or `gh release create v2.1.0`)
3. The workflow runs: lint → typecheck → unit tests → integration tests → build → publish
4. Version in `package.json` is overwritten by the release tag (`v2.1.0` → `2.1.0`)
5. Requires `NPM_TOKEN` secret configured in repo settings

## Roadmap

`ROADMAP.md` lists the planned work after 3.0 (A + B follow-ups, 3.0 loose ends, navigator contract v2 and islands, DX, production hardening, SSR/edge) and the open 3.0-or-4.0 question for the contract change.

## Documentation

- VitePress site in `docs/` — deploy via `.github/workflows/docs.yml`
- Sidebar config: `docs/.vitepress/config.ts`
- Sections: Getting Started, Guide (Core Concepts, Framework Guides, Advanced), API Reference, Examples
