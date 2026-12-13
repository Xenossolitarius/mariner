# Constraints & Rules

Mariner has a few rules about names, files and imports. Most people read about them when something does not work, so this page starts with what you see and then says what to do. What people run into most comes first.

Try this first. It checks the whole workspace and says how to fix what it finds:

```bash
npx sail doctor
```

## An App Is Not There

### `sail` Does Not List the App

Mariner finds an app by its config file, and the name must be exact:

```
mariner.config.ts   ✅
mariner.config.js   ✅
vite.config.ts      ❌  (not discovered by Mariner)
mariner.config.mts  ❌  (not supported)
```

Rename the file. Run `sail` at the root of the workspace too: it looks in the folder you are in and below, except in `node_modules` and `dist`.

### The App Is Listed as "Missing Navigator"

The app has a config file but no `navigator.ts` (or `navigator.js`) next to it. In the list it is `my-app (missing navigator)`, and you cannot select it. Every command skips it: `Skipping my-app: Missing navigator`. Add the file, in the same folder as the config:

```
my-app/
  mariner.config.ts
  navigator.ts       ✅  required
```

See [Navigators](./navigators).

### The App's URL Is Not What You Wrote

Mariner turns the name in `mariner.config.ts` into one that fits a URL: lowercase, without special characters, with hyphens for spaces. `My App` is `my-app`, in its URL (`/my-app/navigator.js`), in imports (`navigator:my-app`) and in the build (`dist/my-app/`). Use that form everywhere.

### Two Apps Answer Under One Name

Names must be unique in the workspace. Mariner does not stop you, but the two apps then share one URL. `sail doctor` finds them.

It also happens when the `mariner` field is missing. The app is then named after its `package.json`, and without a name there, `mariner-fe`. Set the field in every app.

### The App's Name Is One of Mariner's

These names are taken, and `sail doctor` fails an app that has one:

| Name        | What it is                                                                          |
| ----------- | ----------------------------------------------------------------------------------- |
| `_shared`   | [Shared dependencies](./shared-dependencies), in dev and in a build                 |
| `_fleet`    | A shared fleet's Vite server in `sail dev`                                          |
| `_preview`  | The [preview pages](./preview)                                                      |
| `_releases` | The [release records](./releases) of a build (never served by `sail serve`)         |
| `_mariner`  | `sail serve`'s own endpoints, such as the [override endpoint](./releases#overrides) |

## The App Does Not Show on the Page

### A React App Does Not Start in Development

The page does not load the dev server's `importmap.js`, which brings what React needs for hot updates. Add it as the first script in `<head>`:

```html
<script src="http://localhost:3000/importmap.js"></script>
```

See [The Dev Import Map](./dev-server#the-dev-import-map).

### `no element matches the mount target`

The whole message is `mariner: no element matches the mount target "app1"`. `navigator.mount()` takes a CSS selector or an element, and a name alone is a selector for a tag: `mount('app1')` looks for an `<app1>` element. Write `mount('#app1')`, and call it when the element is on the page.

### The App Does Not Update or Go Away

A navigator you wrote by hand must return `{ update, unmount }` from `mount`:

```ts
type Navigator<Props extends object = AnyProps> = {
  mount(target: string | Element, props?: Props): MountedNavigator<Props>
}

type MountedNavigator<Props extends object = AnyProps> = {
  update(props: Props): void
  unmount(): void
}
```

Each `mount` starts a new instance of the app, and `unmount` is on what it returns, not on the navigator. One that returns nothing, as in Mariner 1 and 2, still mounts in an [island](./islands#navigators-of-contract-v1), which then cannot update or remove it.

### `navigator.ts exports nothing`

The build fails with this when a navigator has no exports, because pages and other apps load the app for what it exports. Export a `navigator`:

```ts
export const navigator = createVueNavigator(App)
```

An app that only shares code with the others may leave `navigator` out, and export its stores or helpers. Nothing can mount it then.

## A Setting Has No Effect

### `import.meta.env.VITE_…` Is `undefined`

Only variables that start with `MARINER_` reach an app's code. Rename the variable, and read `import.meta.env.MARINER_…`. The `.env` file belongs in the app's folder. See [Environment Variables](./environment).

### A Config or `.env` Change Does Nothing in `sail dev`

Press <kbd>r</kbd> in the console. It loads every config and `.env` file again.

### A Vite Option Is Ignored

Some options are Mariner's, whatever an app's config says:

| Setting                                         | Value            | Why                                                 |
| ----------------------------------------------- | ---------------- | --------------------------------------------------- |
| `build.manifest`                                | `true`           | Required for the asset manifest                     |
| `build.modulePreload.polyfill`                  | `false`          | Navigators are loaded dynamically, not via `<link>` |
| `build.rolldownOptions.input`                   | `'navigator'`    | The navigator is always the entry                   |
| `build.rolldownOptions.preserveEntrySignatures` | `'exports-only'` | Keeps what the navigator exports                    |

Where an app is and how it is served are Mariner's too: [What Mariner Sets](./configuration#what-mariner-sets). Anything else you set is kept, and your plugins are added to Mariner's: [How Your Config Is Merged](./configuration#how-your-config-is-merged).

In a **shared fleet**, one Vite runs all the apps, so most options in an app's own config have no effect. `sail doctor` names them. Put them in the fleet's `defaults`: [Which Config Options Apply](./fleets#which-config-options-apply).

## An Import From Another App Fails

### `navigator:…` Cannot Be Resolved

The name after `navigator:` must be the app's, exactly:

```ts
import { pinia } from 'navigator:shared' // ✅
import { pinia } from 'navigator:Shared' // ❌ case-sensitive
import { pinia } from 'navigator:my app' // ❌ use slugified name
import { pinia } from 'navigator:my-app' // ✅ slugified
```

### The Other App Does Not Export It

Another app can import only what `navigator.ts` exports. Nothing in `src/` or in another file can be reached directly. Export it from the navigator:

```ts
// shared/navigator.ts
export const pinia = createPinia()       // ✅ importable via navigator:shared
export const useCounter = defineStore()  // ✅ importable via navigator:shared
export const navigator = ...             // ✅ what a page mounts
```

`export * from './src'` works, but it makes everything in there part of what others may use. Prefer names you choose. [`sail check`](./check) tells you before a deploy when an app imports a name that is gone.

### TypeScript Does Not Know the Import

Run `sail generate`, and include the file it writes in the app's `tsconfig.json`:

```json
{
  "include": ["src/**/*.ts", "src/**/*.vue", "../.mariner/mariner.d.ts"]
}
```

Adjust the path: it points at `.mariner/mariner.d.ts` in the root of the workspace. Run `sail generate` again after you add an app or change what a navigator exports, or let `sail dev` do it. Never edit the file by hand.

Only a `navigator.ts` gets types. An app with a `navigator.js` can be imported without them. See [Type Generation](./type-generation).

### Two Apps That Import Each Other

When `app1` imports from `navigator:app2` and `app2` from `navigator:app1`, the browser gets a circle of modules, and one of them reads an export that is not there yet. Mariner does not detect it, and it fails when the page runs. Move what both need into a third app, such as `shared`.

An app cannot import from its own navigator either. `navigator:self` has no special meaning: it is an app named `self`.

## The Cargo Is Empty or Out of Date

[Cargo](./cargo) is an app's data from the server: a function in `cargo.ts`, read with `useCargo()`.

### `useCargo()` Returns `null`

Look for one of these:

- **There is no cargo file**, or it has another name. It must be `cargo.ts` or `cargo.js`, next to `navigator.ts`.
- **The function is not exported** as `cargo` or as the default:

  ```ts
  // Named export
  export const cargo = async () => ({ ... })

  // Default export
  export default async () => ({ ... })
  ```

- **The function threw.** The console of `sail dev` or `sail build` has a warning with the error. `sail serve` goes on as well: `cargo-data.js` answers `export default null` (cargo mode `runtime`), or `navigator.js` starts `const __MARINER_CARGO__=null;` (`inline`).
- **The build is on a static host** and the cargo mode is `inline`. That needs [a server](./cargo#static-hosting), and so does `runtime`, whose app does not load without one.

The app loads all the same, so write it to work without the data:

```ts
const cargo = useCargo<MyData>()
const greeting = cargo?.greeting ?? 'Default greeting'
```

### Part of the Data Is Missing

The data travels as JSON. What JSON has no form for is dropped or changed. A `BigInt`, or an object that contains itself, is an error: it fails the build, and `sail serve` answers `null`.

```ts
// cargo.ts
export const cargo = async () => {
  return {
    greeting: 'Hello', // ✅ string
    count: 42, // ✅ number
    features: { a: true }, // ✅ nested object
    items: [1, 2, 3], // ✅ array
    handler: () => {}, // ❌ a function is dropped
    users: new Map(), // ❌ a Map arrives as {}
  }
}
```

### The Data Never Changes

By default the function runs once, in the build. For data on each request, choose the cargo mode `runtime` or `inline`:

| Where                        | When it runs                                                           |
| ---------------------------- | ---------------------------------------------------------------------- |
| `sail dev`                   | On every page load                                                     |
| Build, `build` cargo         | Once, in the build                                                     |
| Build, `runtime` or `inline` | Not in the build                                                       |
| Serve, `runtime` or `inline` | Per HTTP request (`cargo-data.js`, or the inline app's `navigator.js`) |

It runs on the server each time, with Node.js's APIs, and takes no arguments: it never sees the visitor's request. See [Cargo Modes](./cargo#cargo-modes).

## A Build Does Not Work on the Page

### The Page Shows an Old Version, or a File Is Gone

The page loads a file with a hash in its name, such as `navigator-[hash].js`. That is the code of one build, and the next build has another. Always load `/app1/navigator.js`, which every build has, or use [islands](./islands) with `/mariner-island.js`. The hashed file is there for a [rollback](./releases), and with [`--import-map`](./import-maps) it is what `navigator.js` points to.

### `/_shared/…` Is Not Found

Apps load [shared dependencies](./shared-dependencies) by a path on their own origin. Deploy `_shared/` with the apps, on the same origin and under the same `--rootBase`.

### Images From CSS Are Missing on Another Origin

An asset's URL in JavaScript is relative to the app's module, so it works everywhere. In CSS it is `/{rootBase}/{app}/…`, a path on the page's own origin. Build with [`--public-url`](./building#public-url) when the page is on another one. See [Assets](./building#assets).

### There Is No CSS File

That is how it is meant to be. The app's JavaScript adds its CSS to the page, so there is one module per app to load. Only an app with [`ssr: true`](./ssr-apps#the-css-file) (experimental) also has a CSS file, for pages rendered on a server.

### What a Build Looks Like

The entry is always `navigator.ts` or `navigator.js`, and each app is in `dist/{rootBase}/{appname}/`. You cannot change either:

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

Assets under 4 KiB are put into the code instead of a file. With [`--import-map`](./import-maps) there is an `importmap.json` too, and `importmap.js` maps the hashed files.

## Sharing a Dependency

### A Package Is Still Loaded Twice

- **Not every app lists it.** Only packages in an app's [`shared`](./shared-dependencies) are shared, and only for that app. All others are bundled.
- **The apps have different major versions.** The URL names the line of the installed version (`vue@3`, or `lib@0.4` below 1.0), not the range in `shared` or `package.json`. Two lines are two copies.
- **The app imports its CSS, JSON or an asset.** Only a package's JavaScript is shared.

### The Build Warns About a Shared Package

- **A range that does not accept the shared version** is a warning, not an error. Update the app's range or the package.
- **A package that is both shared and `external`** is a mistake. The external setting wins.
- **A package that no app has installed** cannot be built. Install it in at least one app of the workspace.

## Fleets

A [fleet](./fleets) is a group of apps you run and build together.

### Every Command Stops at the Fleet Config

A key or value Mariner does not know stops the command, and the message names it. So do two files: a workspace has one of `fleet.config.ts`, `.js` or `.json`. Only a `fleet.config.json` that holds nothing but fleets is ignored when it has a mistake, with a warning. See [Fleet Config](../api/fleet-config).

### `defaults.plugins` Must Be a Function

A Vite plugin belongs to one Vite, and each app has its own. So `plugins` is a function that makes them, called once for each app: `plugins: () => [vue()]`. It cannot be in a JSON file.

### A Fleet Does Not Find an App

The names in a fleet are the apps' own, in the form their URLs have (`my-app`, not `My App`). An app may be in several fleets. One that is in none runs on its own with `--all`.

### The Apps of a Shared Fleet Break Each Other

They have one Vite server and one build, so they must agree on it. Plugins that conflict, or two versions of a plugin, cause errors. Put an app that needs its own in an isolated fleet. See [Fleets](./fleets).

## The Dev Server

### Hot Updates Do Not Arrive

Each app's Vite server has a port of its own for them, from 10001 on when the dev server is on port 3000. A firewall, proxy or tunnel must let those ports through. See [Port Allocation](./dev-server#port-allocation).

### You Cannot Change the URLs or CORS

An app is always at `/{appname}/navigator.js`, with the name from its config (and under `--rootBase`). The dev server lets every origin load it (`*`) with every method and header, and answers `OPTIONS` with `204 No Content`, so that any page can use the apps while you develop.

## Node.js

### Mariner Does Not Run on Your Node.js

Mariner needs **Node.js 22.19+, 24.11+ or 26+** (`^22.19.0 || ^24.11.0 || >=26.0.0`, the `engines` field of its `package.json`). Older versions are not supported. It also runs on [Bun and Deno](./runtimes).
