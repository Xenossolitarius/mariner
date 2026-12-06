# packages/mariner (mariner-fe)

Core framework package — provides the CLI, dev server, build system, and navigator adapters.

## Architecture

- `src/cli/` — CLI commands using Commander.js (create, dev, build, serve, link, map, generate, doctor, completion), the guided flow of plain `sail`, the app templates and scaffolding (`create/`), the workspace checks (`doctor/`), the build/generate task lists (`progress/`), shell completion (`completion/`), and reusable prompt/UI helpers (`prompt/`, `ui/`) on `@clack/prompts`
- `src/server/` — Raw `node:http` dev server, build system, and serve server
- `src/navigator/` — Framework adapters (Vue, React), navigator config, and `useCargo()`
- `src/config/` — Configuration schema and defaults (merged with `defu`)
- `src/setup/` — Project discovery, scanning for `mariner.config` files
- `src/constants/` — File names, prefixes, and framework constants
- `src/utils/` — Shared utility functions
- `bin/index.mjs` — CLI executable entry point

## Build

Uses **obuild** (Rolldown-based, `build.config.ts`). Three bundle entries:

1. **Library entries** (`src/index`, `src/navigator/index`, `src/server/plugins/index`) — with `.d.mts` declarations, externals: vite, defu, vue, react
2. **Workers** (`src/server/build/worker`, `src/server/generate-types/worker`) — no declarations, externals include rolldown and rolldown-plugin-dts
3. **CLI** (`src/cli/index`) — inlined dependencies, no declarations, standalone bundle

Output is ESM (`.mjs`) via package.json `exports` field. Uses `rolldownOptions` (Vite 8).

- obuild keeps every `#…` import external; the `rolldownConfig` hook drops that rule so a bundled dependency's internal `#…` imports are resolved (left external they crash the CLI with `ERR_PACKAGE_IMPORT_NOT_DEFINED`, as chalk's `#ansi-styles` once did). `package-build.integration.test.ts` checks dist for them and runs the built CLI.
- `selfsigned` (with its `@peculiar/*` X.509 libraries, about half of `_chunks/libs/`) is a dynamic import in `server/dev/https.ts`: a lazy chunk loaded only for `sail dev --https`.
- The build and generate task lists (`cli/progress/`), shell completion (`cli/completion/tab.ts`, with the bundled `@bomb.sh/tab`), `sail create` (`cli/create/`, its templates and messages), `sail doctor` (`cli/doctor/`) and the link step (`server/link/link.ts`, imported dynamically by `sail build`, `sail link` and `sail map`; Rolldown's parser in it loads on first use) are dynamic imports too: lazy chunks loaded only by their commands. `package-build.integration.test.ts` checks they stay out of the CLI's static graph, and limits `cli/index.mjs` (160 KiB) and the first-party code loaded at startup (180 KiB; Rolldown puts what the main graph shares with the lazy chunks, such as the UI, messages, prompts and fleet parsing, in chunks of their own). A lazy chunk that imports a server module drags it out of `cli/index.mjs` into a shared chunk: the doctor reads the HMR and certificate constants from `server/dev/defaults.ts`, not `dev.ts`/`https.ts`, for that reason
- obuild strips comments from bundled code, so bundled licenses ship in `dist/THIRD-PARTY-LICENSES.md` (kept uncompressed via `license: { gzip: false }`).

## Key Exports

- `mariner-fe` — Config helpers (`defineMarinerConfig`), setup functions, and the types of `sail build --json`'s report (`BuildReport`, `AppBuildReport`, `BuildWarning`, …) and `sail doctor --json`'s (`DoctorReport`, `DoctorCheck`, `DoctorGroup`, `DoctorStatus`), type-only
- `mariner-fe/navigator` — `createVueNavigator`, `createReactNavigator`, `useCargo`
- `mariner-fe/plugins` — Vite plugins for virtual module resolution

## Server

- **Dev**: Raw `node:http` + Vite middleware per app (or one per shared fleet, mounted at `/_fleet/{fleet}/`), each app at `/appname/` base path in every mode. Virtual `navigator:*` and shared-dependency imports resolve to full URLs on the dev server's origin (`server.origin`). `optimizeDeps.entries` used for pre-bundling. No framework deps (Koa/Express removed). Shared dependencies served as development builds from `/_shared/`. `createDevServer` returns a handle (URLs, apps, request log, `restart`, `close`) and reports events (labeled logs, requests, cargo runs, shared builds) that the CLI's live console (`src/cli/live/`) prints; `/{rootBase}/` answers a dev index page.
- **Build**: Worker pool for parallel builds. `createBuildServer` reports `BuildEvent`s (`onEvent`) and resolves with the `BuildReport`; the CLI draws its task list from them. Each navigator is `navigator.js` (the code, at a stable URL) with `mariner-manifest.json`. Then shared dependencies are built into `dist/{rootBase}/_shared/` (content-hashed, no pointers) and the link step (`server/link/`) rewrites every import of a shared package in the whole dist dir to its hashed URL, so one script loads an app with no import map. `--import-map` instead keeps the pointer layout (`navigator.js` → `navigator-[hash].js`, `_shared/*/index.js` → hashed) and writes the import map. SSR mode (`--ssr`) imports cargo from `/{app}/cargo-data.js` for the serve server.
- **Serve**: Production `node:http` server for the build: `immutable` cache headers for hashed files, `no-cache` for `navigator.js` (never immutable), pointers and the import map, and per-request cargo as the `cargo-data.js` module.
- **Type Generation**: Worker-based. Each TS navigator's declarations are bundled with `rolldown` + `rolldown-plugin-dts` using the app's own TypeScript (tsc on 5/6, tsgo on 7), then combined into a single `.mariner/mariner.d.ts`.

## Testing

```bash
pnpm test                  # Unit tests (810 tests, 84 files)
pnpm test:coverage         # With V8 coverage
pnpm test:integration      # Build integration tests (205 tests, 15 files)
pnpm test:e2e              # Playwright E2E (125 tests, 8 projects, Chromium; CI runs 5 of them)
pnpm test:e2e:browsers     # Opt-in: shared deps + import map E2E in Firefox and WebKit (E2E_BROWSERS=1)
pnpm test:all              # All vitest tests combined
```

### Test Structure

- `src/**/*.test.ts` — Unit tests (co-located with source)
- `src/server/plugins/__integration__/`, `src/server/shared/__integration__/` — Vite plugin and shared-dependency integration tests (temp dirs, fake packages + real vite.build); part of `pnpm test`
- `src/__build-integration__/` — Build pipeline integration tests (real playground builds, snapshots, perf). They share the repo's `dist/` with `sail build` (rebuilt only when `_shared/mariner-shared.json` is missing), so every file that builds imports `./production-env` first: builds must match the CLI's whoever made them. `build-events` builds a tiny workspace of its own in a temp dir (a failing app, a failing cargo) to check `createBuildServer`'s events and report; `package-build` runs the built CLI (`completion zsh`, `complete -- …`, `build --all --json`, `create` and `doctor --json` in temp workspaces); `link` runs it too (a linked build, an `--import-map` build with `sail map`, and merged dirs with `sail link`, each under an `it-*` rootBase it removes); the files that read `dist/` link it after `buildSharedDeps` (`linkDist`), as `sail build` does; `create` writes an app of each framework and language with `sail create`'s code into a temp workspace (the frameworks linked from the playground's installs) and builds them for real
- `e2e/` — Playwright E2E tests (dev server, built output, screenshots, HTML snapshots, dev/build sync, shared fleet, cargo/serve, tailwind-vue, shared dependencies, linked output and one script tag, import map). `built-client` reads `dist/` as `sail build --all` writes it (linked) and `dist/live` as `sail build --all --import-map --rootBase live` writes it (pointers + import map; its tests fail at once, naming the command, without it). From the root: `node packages/mariner/bin/index.mjs build --all` then `node packages/mariner/bin/index.mjs build --all --import-map --rootBase live`

### Coverage Exclusions

Excluded from coverage (untestable without subprocess): CLI commands, workers, worker-pool, type-only files.

## Dependencies

- `vite` — peer dependency (`^8`; the code relies on Vite 8's `rolldownOptions`)
- `typescript` — optional peer (`>=5`), used by type generation
- Runtime dependencies: `defu` (used in `defineMarinerConfig`), `ajv`, `glob`, `rolldown` and `rolldown-plugin-dts` (type generation; pinned `~0.30` because its next minor drops the TS 7.0 tsgo fallback)
- CLI deps (`commander`, `@clack/prompts`, `selfsigned`, `semver`, `@bomb.sh/tab`) — devDependencies, bundled into the CLI by obuild; colors come from Node's `util.styleText`
- `engines.node`: `^22.18.0 || ^24.11.0 || >=26.0.0`
- No HTTP framework deps (raw `node:http`)

## Dev Workflow

```bash
pnpm dev          # nodemon watches src/ and restarts CLI
pnpm build        # obuild production build (3 bundle entries)
pnpm start        # run CLI directly via tsx (build/generate still run their workers from the built dist/, so `pnpm build` first)
```
