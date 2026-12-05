# packages/mariner (mariner-fe)

Core framework package — provides the CLI, dev server, build system, and navigator adapters.

## Architecture

- `src/cli/` — CLI commands using Commander.js (dev, build, serve, map, generate)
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

- obuild keeps every `#…` import external; the `rolldownConfig` hook drops that rule so chalk's internal `#ansi-styles` / `#supports-color` are bundled (left external they crash the CLI with `ERR_PACKAGE_IMPORT_NOT_DEFINED`). `package-build.integration.test.ts` runs the built CLI to guard this.
- obuild strips comments from bundled code, so bundled licenses ship in `dist/THIRD-PARTY-LICENSES.md` (kept uncompressed via `license: { gzip: false }`).

## Key Exports

- `mariner-fe` — Config helpers (`defineMarinerConfig`), setup functions
- `mariner-fe/navigator` — `createVueNavigator`, `createReactNavigator`, `useCargo`
- `mariner-fe/plugins` — Vite plugins for virtual module resolution

## Server

- **Dev**: Raw `node:http` + Vite middleware per app (or one per shared fleet, mounted at `/_fleet/{fleet}/`), each app at `/appname/` base path in every mode. Virtual `navigator:*` and shared-dependency imports resolve to full URLs on the dev server's origin (`server.origin`). `optimizeDeps.entries` used for pre-bundling. No framework deps (Koa/Express removed). Shared dependencies served as development builds from `/_shared/`.
- **Build**: Worker pool for parallel builds. Each navigator becomes a stable `navigator.js` pointer + immutable `navigator-[hash].js`, with `mariner-manifest.json`. Then shared dependencies are built into `dist/{rootBase}/_shared/` and the optional import map is written. SSR mode (`--ssr`) imports cargo from `/{app}/cargo-data.js` for the serve server.
- **Serve**: Production `node:http` server for the build: `immutable` cache headers for hashed files, `no-cache` for pointers and the import map, and per-request cargo as the `cargo-data.js` module.
- **Type Generation**: Worker-based. Each TS navigator's declarations are bundled with `rolldown` + `rolldown-plugin-dts` using the app's own TypeScript (tsc on 5/6, tsgo on 7), then combined into a single `.mariner/mariner.d.ts`.

## Testing

```bash
pnpm test                  # Unit tests (434 tests, 46 files)
pnpm test:coverage         # With V8 coverage
pnpm test:integration      # Build integration tests (154 tests, 12 files)
pnpm test:e2e              # Playwright E2E (119 tests, 8 projects, Chromium; CI runs 5 of them)
pnpm test:e2e:browsers     # Opt-in: shared deps + import map E2E in Firefox and WebKit (E2E_BROWSERS=1)
pnpm test:all              # All vitest tests combined
```

### Test Structure

- `src/**/*.test.ts` — Unit tests (co-located with source)
- `src/server/plugins/__integration__/`, `src/server/shared/__integration__/` — Vite plugin and shared-dependency integration tests (temp dirs, fake packages + real vite.build); part of `pnpm test`
- `src/__build-integration__/` — Build pipeline integration tests (real playground builds, snapshots, perf). They share the repo's `dist/` with `sail build` (rebuilt only when `_shared/mariner-shared.json` is missing), so every file that builds imports `./production-env` first: builds must match the CLI's whoever made them
- `e2e/` — Playwright E2E tests (dev server, built output, screenshots, HTML snapshots, dev/build sync, shared fleet, cargo/serve, tailwind-vue, shared dependencies, import map). `built-client` reads `dist/` as `sail build --all` writes it: a `dist/` the integration tests rebuilt has no import map

### Coverage Exclusions

Excluded from coverage (untestable without subprocess): CLI commands, workers, worker-pool, type-only files.

## Dependencies

- `vite` — peer dependency (`^8`; the code relies on Vite 8's `rolldownOptions`)
- `typescript` — optional peer (`>=5`), used by type generation
- Runtime dependencies: `defu` (used in `defineMarinerConfig`), `ajv`, `glob`, `rolldown` and `rolldown-plugin-dts` (type generation; pinned `~0.30` because its next minor drops the TS 7.0 tsgo fallback)
- CLI deps (commander, chalk, boxen, ora, inquirer, node-forge, semver) — devDependencies, bundled into the CLI by obuild
- `engines.node`: `^22.18.0 || ^24.11.0 || >=26.0.0`
- No HTTP framework deps (raw `node:http`)

## Dev Workflow

```bash
pnpm dev          # nodemon watches src/ and restarts CLI
pnpm build        # obuild production build (3 bundle entries)
pnpm start        # run CLI directly via tsx (build/generate still run their workers from the built dist/, so `pnpm build` first)
```
