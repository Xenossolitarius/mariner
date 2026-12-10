# Constraints & Rules

This page documents all the rules, restrictions, and validation that Mariner enforces. Understanding these constraints will help you avoid common pitfalls.

## File Naming

### Config File

The config file **must** be named exactly `mariner.config.ts` or `mariner.config.js`. No other names are recognized:

```
mariner.config.ts   ✅
mariner.config.js   ✅
vite.config.ts      ❌  (not discovered by Mariner)
mariner.config.mts  ❌  (not supported)
```

Mariner scans the workspace by globbing for `mariner.config.{ts,js}` files (excluding `node_modules` and `dist` directories). If your file uses a different name, the app will not be discovered.

### Navigator File

Every app **must** have a `navigator.ts` or `navigator.js` file in the same directory as `mariner.config.ts`. This is the entry point for the microfrontend.

```
my-app/
  mariner.config.ts
  navigator.ts       ✅  required — app is valid
```

If the navigator file is missing, the app is still discovered but marked as **invalid** (`isValid: false`). Invalid apps appear in the CLI's app picker but are disabled and cannot be selected (`app (missing navigator)`), and the CLI notes which folder needs a `navigator.ts` or `navigator.js`.

### Cargo File

The cargo file must be named `cargo.ts` or `cargo.js` and placed alongside `navigator.ts`. It is optional — apps without a cargo file simply have `useCargo()` return `null`.

## App Naming

### Slugification

The app name (from the `mariner` field in `mariner.config.ts`) is **slugified** before use:

- Converted to lowercase
- Special characters removed
- Spaces replaced with hyphens

This slugified name is used for:

- URL routing: `/{slugified-name}/navigator.js`
- Virtual module imports: `navigator:{slugified-name}`
- Build output: `dist/{slugified-name}/`

### Name Fallback Chain

If the `mariner` field is not set, the framework falls back:

1. `mariner` field in `mariner.config.ts` (preferred)
2. `name` field in `package.json`
3. `mariner-fe` (last resort default)

::: warning
Using the default fallback name `mariner-fe` will cause conflicts if multiple apps omit the `mariner` field. Always set an explicit name.
:::

### Name Uniqueness

App names must be unique across the workspace. If two apps share the same slugified name, URL routing and virtual module resolution will be ambiguous. Mariner does not enforce uniqueness at discovery time — it's your responsibility to ensure names don't collide (`sail doctor` fails a workspace where they do).

### Reserved Names

Mariner keeps these segments under `/{rootBase}/` for itself, so no app may be named after them (`sail doctor` fails one that is):

| Name        | What it is                                                                          |
| ----------- | ----------------------------------------------------------------------------------- |
| `_shared`   | [Shared dependencies](./shared-dependencies), in dev and in a build                 |
| `_fleet`    | A shared fleet's Vite server in `sail dev`                                          |
| `_preview`  | The [preview pages](./preview)                                                      |
| `_releases` | The [release records](./releases) of a build (never served by `sail serve`)         |
| `_mariner`  | `sail serve`'s own endpoints, such as the [override endpoint](./releases#overrides) |

## Navigator Exports

### Required Export

An app that a page mounts exports a named `navigator` binding conforming to the `Navigator` type (contract v2, from `mariner-fe/navigator`):

```ts
type Navigator<Props extends object = AnyProps> = {
  mount(target: string | Element, props?: Props): MountedNavigator<Props>
}

type MountedNavigator<Props extends object = AnyProps> = {
  update(props: Props): void
  unmount(): void
}
```

- `target` is a CSS selector (`'#app1'`) or an element. A string is never a bare element id: `mount('app1')` looks for an `<app1>` element. A selector that matches nothing throws `mariner: no element matches the mount target "…"`
- Each `mount` is a new instance of the app; `unmount` is on the handle it returns, not on the navigator
- A hand-written navigator's `mount` must return `{ update, unmount }`. One that returns nothing (contract v1) still mounts in an [island](./islands#navigators-of-contract-v1), which then cannot update or unmount it

An app that only shares code with the others (a store, utilities) may leave `navigator` out: nothing can mount it then. See [Navigators](./navigators).

### Additional Exports

Any other named exports from `navigator.ts` become available to other apps via `navigator:appname` imports. These are the only values other apps can consume — nothing from `src/` or other files is directly importable cross-app.

```ts
// shared/navigator.ts
export const pinia = createPinia()       // ✅ importable via navigator:shared
export const useCounter = defineStore()  // ✅ importable via navigator:shared
export const navigator = ...             // ✅ what a page mounts
```

### Star Re-exports

While `export * from './src'` works, be aware that it exposes your entire module surface. Prefer explicit named exports for a cleaner API contract.

## Virtual Module Imports

### Naming Rules

Virtual module imports follow the pattern `navigator:{appname}` where `appname` matches the slugified Mariner name:

```ts
import { pinia } from 'navigator:shared' // ✅
import { pinia } from 'navigator:Shared' // ❌ case-sensitive
import { pinia } from 'navigator:my app' // ❌ use slugified name
import { pinia } from 'navigator:my-app' // ✅ slugified
```

### No Self-Imports

An app cannot import from its own navigator. The import `navigator:self` has no special meaning — it would try to resolve an app literally named `"self"`.

### No Circular Dependencies

While Mariner doesn't explicitly detect circular dependencies between navigators, they will cause runtime errors. If `app1` imports from `navigator:app2` and `app2` imports from `navigator:app1`, the browser will encounter a circular module dependency.

## Config Constraints

### Immutable Defaults

The following build settings are applied by Mariner and **cannot be overridden**, even if you set them in your config (`sail build` applies them whether or not the config uses `defineMarinerConfig()`):

| Setting                                         | Value            | Why                                                 |
| ----------------------------------------------- | ---------------- | --------------------------------------------------- |
| `build.manifest`                                | `true`           | Required for asset manifest generation              |
| `build.modulePreload.polyfill`                  | `false`          | Navigators are loaded dynamically, not via `<link>` |
| `build.rolldownOptions.input`                   | `'navigator'`    | Entry point is always the navigator file            |
| `build.rolldownOptions.preserveEntrySignatures` | `'exports-only'` | Preserves the export shape of navigator files       |

A navigator must export something: an entry without exports fails the app's build, naming the app.

### Deep Merge Behavior

User config is merged with Mariner defaults using `defu`:

- **Objects** are recursively merged (your values take precedence)
- **Arrays** are concatenated (your plugins are added alongside Mariner's internal plugins)
- **Primitives** from your config override defaults (except the immutable defaults above)

## Cargo Constraints

### Return Value

The cargo function must return **JSON-serializable data**. Functions, symbols, circular references, `Map`, `Set`, and other non-serializable values will cause errors or be silently dropped.

```ts
// cargo.ts
export const cargo = async () => {
  return {
    greeting: 'Hello', // ✅ string
    count: 42, // ✅ number
    features: { a: true }, // ✅ nested object
    items: [1, 2, 3], // ✅ array
    handler: () => {}, // ❌ functions are not serializable
    users: new Map(), // ❌ Map is not serializable
  }
}
```

### Export Format

The cargo file must export the function as either a named `cargo` export or a default export:

```ts
// Named export
export const cargo = async () => ({ ... })

// Default export
export default async () => ({ ... })
```

### Execution Timing

| Mode                         | When it runs                                                           | Node.js APIs available? |
| ---------------------------- | ---------------------------------------------------------------------- | ----------------------- |
| Dev                          | Per page load                                                          | Yes                     |
| Build, `build` cargo         | Once at build time                                                     | Yes                     |
| Build, `runtime` or `inline` | Not at build time                                                      | N/A                     |
| Serve, `runtime` or `inline` | Per HTTP request (`cargo-data.js`, or the inline app's `navigator.js`) | Yes                     |

In dev and `build` cargo, the cargo function runs in the Vite process, through Vite's module runner. With `runtime` and `inline` cargo, it runs in the serve server's Node.js process. It takes no arguments: it never sees the request. See [Cargo Modes](./cargo#cargo-modes).

### Failure Behavior

If the cargo function throws an error:

- **Dev/Build**: The build plugin catches the error and `useCargo()` returns `null`
- **Serve**: `cargo-data.js` answers `export default null` (`runtime`), or `navigator.js` starts `const __MARINER_CARGO__=null;` (`inline`); the navigator still loads, and `useCargo()` returns `null` in the browser.

Design your app to handle missing cargo gracefully:

```ts
const cargo = useCargo<MyData>()
const greeting = cargo?.greeting ?? 'Default greeting'
```

## Project Validity

Mariner uses a validity check to determine which discovered apps can be used:

| Condition                   | Valid? | Behavior                                  |
| --------------------------- | ------ | ----------------------------------------- |
| Has `navigator.ts` or `.js` | Yes    | Available for dev, build, type generation |
| Missing navigator file      | No     | Appears in CLI but disabled for selection |
| Missing `mariner.config`    | —      | Not discovered at all                     |

## Fleet Constraints

### Schema Validation

Fleet config (`fleet.config.json`) is validated using an AJV JSON schema. The config must match:

```json
{
  "fleet-name": {
    "apps": ["app1", "app2"],
    "mode": "isolated" | "shared"
  }
}
```

- `apps` must be an array of strings
- `mode` must be either `"isolated"` or `"shared"`
- Validation errors are logged as warnings but are non-fatal (the fleet is ignored)

### Legacy Format

A legacy shorthand format is auto-normalized:

```json
{
  "fleet-name": ["app1", "app2"]
}
```

This is equivalent to `{ "apps": ["app1", "app2"], "mode": "isolated" }`.

### Shared Mode Compatibility

In shared mode, all apps in the fleet share a single Vite dev server. This means:

- All apps must be compatible with a single Vite configuration
- Conflicting plugins will cause errors
- Different plugin versions for the same purpose will conflict
- Use isolated mode when apps have incompatible configurations

### App Membership

- An app can appear in **multiple fleets** (useful for testing different groupings)
- App names in the fleet must match the slugified Mariner names from each app's config
- Apps not assigned to any fleet get their own isolated group when using `--all`

## TypeScript Constraints

### Type Generation

- Only TypeScript navigators (`navigator.ts`) get type definitions generated
- JavaScript navigators (`navigator.js`) are skipped — they appear in the workspace but produce no `declare module` block
- The `.mariner/` directory is auto-generated and must not be edited manually
- Re-run `sail generate` after adding apps or changing navigator exports

### tsconfig.json

Your `tsconfig.json` must include the generated type file for virtual module imports to have type safety:

```json
{
  "include": ["src/**/*.ts", "src/**/*.vue", "../.mariner/mariner.d.ts"]
}
```

The relative path depends on your project structure — adjust it to point to the `.mariner/mariner.d.ts` file at the workspace root.

## Build Constraints

### Entry Point

The build entry is always `navigator.ts` or `navigator.js`. You cannot change the entry point — it is hardcoded by Mariner's immutable defaults.

### Output Structure

Builds always output to `dist/{rootBase}/{appname}/`:

```
dist/
  mariner-island.js         # The <mariner-island> runtime
  importmap.js              # navigator:<app> names → navigator.js (names only)
  _shared/                  # Dependencies apps share by URL (only with `shared`)
  _releases/                # Release records and index (never served)
  app1/
    navigator.js            # The navigator (main bundle), at a stable URL
    navigator-[hash].js     # The same code, kept for its release (rollback)
    mariner-manifest.json   # Entry, files, integrity, navigators, shared deps, release
    .vite/manifest.json     # Vite asset manifest
    cargo.mjs               # Only for runtime and inline cargo
    logo-[hash].png         # Hashed static assets
    vite.svg                # public/ files, copied unhashed
  app2/
    ...
```

Import navigators by `/app1/navigator.js`, which every build keeps, or mount them with [islands](./islands) (`/mariner-island.js`, a stable URL too). With [`--import-map`](./import-maps), `navigator.js` is a pointer to a hashed `navigator-[hash].js`, and `importmap.json`/`importmap.js` are written next to the apps: still import `navigator.js`, never the hashed name, which changes with every build. A linked build's `navigator-[hash].js` is its [release's](./releases) copy, there for a rollback: pages import `navigator.js`.

### CSS Handling

In production builds, CSS is injected into the DOM by `vite-plugin-css-injected-by-js`. There are no separate CSS files — styles are embedded in the navigator bundle. This ensures a single-file deployment model.

### Assets

Vite emits static assets (images, fonts, etc.) as `[name]-[hash].[ext]` and inlines files under 4 KiB. `public/` files are copied unhashed. Asset URLs in JavaScript are relative to the module. Asset URLs in CSS are `/{rootBase}/{app}/…`, prefixed with the `--public-url` origin when one is given. See [Assets](./building#assets).

## Shared Dependency Constraints

- Only packages listed in an app's `shared` are shared, and only for that app; everything else stays bundled
- Only JavaScript entry points are shared: CSS, JSON and asset subpaths of a shared package stay bundled
- The URL is chosen by the installed version's compatibility line (`vue@3`, `lib@0.4`), not by the range in `shared` or `package.json`; a range that does not accept the shared version is a warning, not an error
- A package can be shared and external at once only by mistake: the build warns, and the external setting wins
- `_shared/` must be served from the same origin and `--rootBase` as the apps, since apps import it by root-relative URL
- A build needs each shared package installed for at least one app in the workspace

See [Shared Dependencies](./shared-dependencies).

## Dev Server Constraints

### Port Allocation

Each app in isolated mode gets its own Vite dev server with a unique HMR WebSocket port. The port is calculated as:

```
hmrPort = basePort + (serverPort - 3000) * 100 + appIndex
```

This prevents HMR port collisions when running multiple apps. In shared mode, all apps share a single HMR port.

### URL Routing

All navigator requests follow the pattern `/{appname}/navigator.js`. You cannot customize the URL structure — it is derived from the slugified app name.

### CORS

The dev server sets CORS headers to allow all origins (`*`), all methods, and all headers. OPTIONS requests return `204 No Content`. This cannot be customized — it ensures microfrontends can be loaded from any host page during development.

## Node.js Version

Mariner requires **Node.js 22.19+, 24.11+ or 26+** (`^22.19.0 || ^24.11.0 || >=26.0.0`). This is enforced in `package.json` via the `engines` field; the repository itself develops on the version in `.nvmrc`. Older Node.js versions are not supported.
