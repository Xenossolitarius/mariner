# Setup

Project discovery and workspace scanning utilities.

## Purpose

Finds all microfrontend projects in the monorepo by scanning for `mariner.config.ts/js` files. Loads and validates each project's configuration, resolves paths, and builds the project registry used by dev server and build system.

## Key Behavior

- Scans directories via `glob` for `mariner.config.{ts,js}` (excludes `node_modules`, `dist`)
- `resolveFleetGroups()` groups the selected apps by fleet (the named fleet's apps get its mode, every other app is isolated)
- Resolves navigator file paths for each project (TS preferred over JS)
- Identifies JS vs TS projects via `isJs` flag
- Slugifies project names from mariner config, falls back to package.json name, then default `mariner-fe`
- Marks projects as valid only if navigator file exists

## Files

- `setup.ts` — `getMarinerSetup()`, `getMarinerProjects()`, `getMarinerConfigPaths()`, `MarinerProject` type. `getMarinerGlobals()` returns `{ fleet, fleetProblem? }`: why `fleet.config.json` is ignored, for the caller to report (the CLI warns), never printed here
- `fleet.ts` — Fleet config loading and AJV schema validation. `readFleetConfig(cwd?)` → `{ fleet, problem? }` (missing file: no problem; invalid JSON or schema: `fleet: null` and a problem naming the file and failing keys, from `describeFleetErrors()`, which reports only the errors of the shape each fleet has: `"shared-vue.mode" must be one of: shared, isolated`). `parseFleetConfig(text)` does the same for a text (`sail create` validates its edit with it, `sail doctor` the file). `getFleetConfig()` warns the problem and returns the fleets. `resolveFleetGroups()`
- `utils.ts` — `normalizeMode()`, `loadMarinerConfigFile()` (Vite's `loadConfigFromFile` when the nearest `package.json` says `"type": "module"`, else `config-module.ts`), `loadMarinerEnv()`
- `config-module.ts` — `loadConfigModule(env, file, root)`: a config loaded as an ES module in a workspace without `"type": "module"` (Vite's loader takes it for CommonJS there, and `mariner-fe` has no CommonJS entry), through Vite's `runnerImport`, as the cargo; `__dirname`/`__filename` the file's. CommonJS syntax (`module.exports`) is not taken. A chunk of its own, loaded only then
- `types.ts` — `MarinerOptions`, `ResolvedFleetGroup` types
- `names.ts` — the workspace read as text, without loading a config or starting Vite (not exported from `setup/index.ts`): `scanApps(cwd)` (every app with a config, sorted by folder: name, folder, root, `configPath`, `hasNavigator`; what `sail create` and `sail doctor` start from), `scanAppNames(cwd)` (what shell completion offers: apps with a navigator: the config's `mariner` string literal via `configuredName`, else package.json name, else `mariner-fe`; with their folder), `scanFleetNames(cwd)` (validated `fleet.config.json`, normalized), `scanModes(folders, cwd)` (`DEFAULT_MODES` + `.env.<mode>[.local]` files, `envFileMode`). Discovery and it share `DISCOVERY` (glob pattern and ignores, `constants/`)

## Environment Variables

- `loadMarinerEnv(mode, root)` loads vars with `MARINER_` prefix from `.env` files
- Mode-specific overrides (`.env.test` overrides `.env` for test mode)
