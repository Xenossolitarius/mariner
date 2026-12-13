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

- `setup.ts` — `getMarinerSetup()`, `getMarinerProjects()`, `getMarinerConfigPaths()`, `MarinerProject` type. `getMarinerGlobals()` returns `{ fleet, fleetProblem?, fleetFile? }`: why a `fleet.config.json` of fleets alone is ignored, for the caller to report (the CLI warns), never printed here; it throws when the fleet config stops a command (`Workspace.stops`)
- `workspace.ts` — the workspace's config read (`FLEET_FILES`: `fleet.config.ts`, `.js`, `.json`; two at once: a problem that stops). `readWorkspace(cwd)` → `Workspace` `{ file?, config?, fleet, problem?, stops? }`, never throws, cached per cwd until the file or one it imports changes (mtime and size). A script through Vite's loader (`load-config.ts`), or Node's own `import()` without Vite installed (a server that only runs `sail serve`). JSON: `holdsWorkspace(raw)` tells the workspace's config (`$schema`, or a known key whose value no fleet has) from the fleets alone (the older shape, still read: Ajv, an invalid one ignored with a warning; everything else invalid stops). `workspaceProblems(raw)`: `schema.ts` over `fleet.schema.json`, then what a schema cannot say (`defaults.plugins` a function, `mariner`/`mountId` each app's own); an unknown key says where it belongs (`goes at the top of the file`, `it goes in "defaults"`), that a secret goes in the environment, or the closest key. `readFleetConfig(cwd?)`, `getFleetConfig()`, `parseFleetConfig(text)`; `fleetDefaultsOf(config, app)`: the first fleet that lists the app and has defaults, whatever fleet runs (an app's build must not depend on the command)
- `fleet.schema.json` — every key with its description, for editors (copied to `dist/`, export `mariner-fe/fleet.schema.json`; the bundles hold it without descriptions, `build.config.ts` `bundledSchema`). `schema.ts` — `schemaProblems`, a small validator of the keywords it uses, with messages that name the key (Ajv stays a chunk for the older shape). `schema.test.ts` compares the schema with the types in `config/fleet.ts` and with the commands' options: a new option of `dev`, `build` or `serve` goes in all three and in `docs/api/fleet-config.md`
- `defaults.ts` (a chunk only a workspace with defaults loads) — `withDefaults(own, layers)`: the workspace's `defaults`, then the fleet's, then the app's config (Vite's `mergeConfig`; `shared` a union, `cargo` the app's mode, `ssr: true` keeps the options below, a plugin replaces one of its name below). `fleetViteOptions(config, fleet)`: what a shared fleet's one Vite gets. `ignoredInFleet(own)`: the options of an app's own config such a fleet does not take (doctor)
- `fleet.ts` — the normalized fleets and the old shape's Ajv schema (`describeFleetErrors()` reports only the errors of the shape each fleet has: `"shared-vue.mode" must be one of: shared, isolated`), `resolveFleetGroups()`
- `spans.ts` — `fleet.config.json`'s or a script's fleets with their offsets, for `sail create`'s edit and completion
- `utils.ts` — `normalizeMode()`, `loadMarinerConfigFile()` (an app's config with the workspace's defaults under it; `loadOwnConfig()` without them, for doctor; Vite's `loadConfigFromFile` when the nearest `package.json` says `"type": "module"`, else `config-module.ts`), `loadMarinerEnv()`
- `config-module.ts` — `loadConfigModule(env, file, root)`: a config loaded as an ES module in a workspace without `"type": "module"` (Vite's loader takes it for CommonJS there, and `mariner-fe` has no CommonJS entry), through Vite's `runnerImport`, as the cargo; `__dirname`/`__filename` the file's. CommonJS syntax (`module.exports`) is not taken. A chunk of its own, loaded only then
- `types.ts` — `MarinerOptions`, `ResolvedFleetGroup` types
- `names.ts` — the workspace read as text, without loading a config or starting Vite (not exported from `setup/index.ts`): `scanApps(cwd)` (every app with a config, sorted by folder: name, folder, root, `configPath`, `hasNavigator`; what `sail create` and `sail doctor` start from), `scanAppNames(cwd)` (what shell completion offers: apps with a navigator: the config's `mariner` string literal via `configuredName`, else package.json name, else `mariner-fe`; with their folder), `scanWorkspace(cwd)` (completion: the fleet config's fleets, `rootBase` and `dist`; JSON validated, a script's as written out in its text), `scanModes(folders, cwd)` (`DEFAULT_MODES` + `.env.<mode>[.local]` files, `envFileMode`). Discovery and it share `DISCOVERY` (glob pattern and ignores, `constants/`)

## Environment Variables

- `loadMarinerEnv(mode, root)` loads vars with `MARINER_` prefix from `.env` files
- Mode-specific overrides (`.env.test` overrides `.env` for test mode)
