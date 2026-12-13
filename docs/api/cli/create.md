# sail create

`sail create` writes a new app from a template, in Vue, React, Preact, Svelte, Solid, Lit or plain JavaScript (`vanilla`). Use it to start an app, or to add one to a workspace that has some.

```bash
sail create                               # asks everything
sail create my-app --framework vue        # asks what is left
sail create my-app --framework vue --yes  # asks nothing
```

Then install, and run the app with `sail dev -n my-app`.

## Options

```bash
sail create [name] [options]
```

| Option                | What it does                                                                                          | Default                |
| --------------------- | ----------------------------------------------------------------------------------------------------- | ---------------------- |
| `--framework <name>`  | `vue`, `react`, `preact`, `svelte`, `solid`, `lit` or `vanilla`                                       | asked                  |
| `--ts`, `--js`        | TypeScript or JavaScript (the same as `--language ts` and `--language js`)                            | `ts`                   |
| `--dir <path>`        | The app's folder                                                                                      | next to the other apps |
| `--fleet <fleet>`     | Join a [fleet](../../guide/fleets) of the fleet config                                                | no fleet               |
| `--new-fleet <fleet>` | Start a new fleet with the app in it. Not with `--fleet`                                              |                        |
| `--fleet-mode <mode>` | With `--new-fleet`: the new fleet's mode, `isolated` or `shared`                                      | `isolated`             |
| `--shared <packages>` | [Dependencies to share by URL](../../guide/shared-dependencies) instead of bundling them: `vue,pinia` | none                   |
| `--cargo`             | Add a sample `cargo` file ([data from the server](../../guide/cargo)), and use it in the component    | no cargo               |
| `--ssr`               | [Render the app on the server](#with-ssr): `ssr: true` in its `mariner.config` (experimental)         | no                     |
| `-y, --yes`           | Never ask: the defaults for what the options leave out                                                |                        |

More examples:

```bash
sail create shop --framework react --js --fleet standalone --yes
sail create panel --framework vue --shared vue,pinia --cargo --yes
sail create feed --framework svelte --ssr --yes
sail create widget --framework vanilla --yes \
  --new-fleet widgets --fleet-mode shared
```

## What It Asks

In a terminal, `sail create` asks for what the options leave out, in this order:

1. **Name**: lowercase letters, digits, `-` and `_`. It becomes the folder, the package name, the URL `/{name}/navigator.js` and the import `navigator:{name}`. A name another app has is refused
2. **Where**: next to most of the other apps, unless you say otherwise. The folder must be new or empty, inside the directory you run `sail` from, not inside another app and not in `node_modules` or `dist`
3. **Framework**, then **language**. The ones you picked last are selected
4. **Fleet**: none, one of the fleet config's, or a new one (its name, then its mode)
5. **Shared dependencies**: `vue` and `pinia` for Vue, `react` and `react-dom` for React, `preact` for Preact. It does not ask for Svelte, Solid and Lit, which each app bundles ([Svelte](../../guide/svelte#sharing-svelte), [Solid](../../guide/solid#sharing-solid) and [Lit](../../guide/lit#sharing-lit) say why)
6. **Cargo**: whether to add the sample `cargo.ts`
7. **Server rendering**: whether the app renders on the server too

Without a terminal, or with `--yes`, nothing is asked. The name and `--framework` are then required, and everything else takes its default. A missing one fails, naming the option:

```
Error: Pick a framework
Run sail create <name> --framework vue|react|preact|svelte|solid|lit|vanilla …
```

## What It Writes

Every app has the same few files. Each one takes a `title` prop and has a button that counts, so you can see new props arrive while the count stays.

| File                                 | What is in it                                                                                                                                       |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `package.json`                       | The app's name and [its packages](#versions)                                                                                                        |
| `mariner.config.ts`                  | `defineMarinerConfig()` with the name and the framework's Vite plugin                                                                               |
| `navigator.ts`                       | How a page starts the app. A comment at the top shows it as an [island](../../guide/islands) and with `navigator.mount('#my-app', { title: 'Hi' })` |
| `src/App.…`                          | The component                                                                                                                                       |
| `cargo.ts`                           | With `--cargo`: sample data, which the component reads with `useCargo()`                                                                            |
| `tsconfig.json`, `src/vite-env.d.ts` | TypeScript only: the settings and Vite's types. `tsconfig.json` includes the workspace's `.mariner/mariner.d.ts`, which types `navigator:` imports  |
| `golar.config.ts`                    | Vue on TypeScript 7 only: [type checking](#type-checking) of `.vue` files                                                                           |

JavaScript apps get `.js` files and nothing of TypeScript's.

What differs by framework:

| Framework | Component                                          | Packages                      | Vite plugin                             |
| --------- | -------------------------------------------------- | ----------------------------- | --------------------------------------- |
| Vue       | `src/App.vue`                                      | `vue`                         | `@vitejs/plugin-vue`                    |
| React     | `src/App.tsx`                                      | `react`, `react-dom`          | `@vitejs/plugin-react`                  |
| Preact    | `src/App.tsx`                                      | `preact`                      | `@preact/preset-vite` (+ `@babel/core`) |
| Svelte    | `src/App.svelte`                                   | `svelte`                      | `@sveltejs/vite-plugin-svelte`          |
| Solid     | `src/App.tsx`                                      | `solid-js`, `@solidjs/web`    | `@solidjs/vite-plugin`                  |
| Lit       | `src/App.ts`, a `LitElement` the navigator defines | `lit`, `@lit-labs/ssr-client` | none                                    |
| Vanilla   | `src/app.ts`, a function `render(target, props)`   | none                          | none                                    |

The navigator is one line, such as `createVueNavigator(App)` from `mariner-fe/navigator/vue`. The others are `createReactNavigator`, `createPreactNavigator`, `createSvelteNavigator`, `createSolidNavigator` and `createLitNavigator`. A vanilla app has no adapter, so its `navigator.ts` has the mounting written out, with `defineNavigator({ mount })`.

### With `--ssr`

Server rendering is experimental. `--ssr` sets `ssr: true` in the app's config, with a comment on what it does:

- `sail build` also writes the app's server module
- `sail dev`'s preview pages render the app on the server, then start it on that HTML in the browser
- A backend can ask for its HTML through the [render endpoint](./serve#render-endpoint)

The same component renders in both places: the templates touch no `window` or `document` while they render. With `--cargo`, the data is read inside the component and not at the top of the file, as the server runs a module's top-level code once for all visitors.

| Framework | What else changes                                                                                                                                                                                                                                  |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Preact    | The package `preact-render-to-string`, which renders it on the server                                                                                                                                                                              |
| Solid     | The plugin is made with `solid({ ssr: true })`, so the components compile with what hydration needs                                                                                                                                                |
| Lit       | The package `@lit-labs/ssr`, which renders it on the server (experimental itself)                                                                                                                                                                  |
| Vanilla   | A navigator with a `render` and a `hydrate` of its own. `src/html.ts` returns the HTML as a string, with every value through [`escapeHtml`](../navigator#escapehtml). `src/app.ts` builds the same nodes for `mount`, and starts the app on either |

[Plain JavaScript apps](../../guide/ssr-apps#plain-javascript-apps) has the vanilla navigator explained. The rest is in [Server Rendering](../../guide/server-rendering).

## Output

In a terminal you get a box with the files, what to run next, and the command line that creates the same app without questions:

```
└  Created playground/created-vue (Vue · TypeScript)

╭─ created-vue ────────────────────────────────────────────────────────────────────────╮
│  playground/created-vue                                                              │
│    + package.json                                                                    │
│    + mariner.config.ts                                                               │
│    + navigator.ts                                                                    │
│    + src/App.vue                                                                     │
│    + cargo.ts                                                                        │
│    + tsconfig.json                                                                   │
│    + src/vite-env.d.ts                                                               │
│    + golar.config.ts                                                                 │
│                                                                                      │
│  fleet.config.json: created-vue joins test                                           │
│                                                                                      │
│  Next:                                                                               │
│    pnpm install                                                                      │
│    sail dev -n created-vue                                                           │
│                                                                                      │
│  Without prompts:                                                                    │
│    sail create created-vue --framework vue --fleet test --shared vue --cargo --yes   │
╰──────────────────────────────────────────────────────────────────────────────────────╯
```

Without a terminal it is the same as plain lines (`Created playground/my-app (Vue · TypeScript): package.json, …`, then `Next: pnpm install, then sail dev -n my-app`). An app made with `--ssr` says `Vue · TypeScript · server-rendered`.

Install from the workspace's root when the workspace lists the app's folder, in `pnpm-workspace.yaml`'s `packages` or `package.json`'s `workspaces`. Otherwise install in the folder itself. `sail create` says which, and warns when `pnpm-workspace.yaml` does not list the folder.

## Advanced

### Versions

A new app installs the versions your other apps run. For each package, the first of these that exists:

1. The range most apps declare, `catalog:` and `workspace:*` included
2. The range in the workspace root's `package.json`
3. `catalog:`, when pnpm's catalog has the package
4. The version this `mariner-fe` is tested with

When none of these has `mariner-fe` itself, it is `^` and the version you run (`workspace:*` inside Mariner's own repository). A shared package brings the peers it needs: `pinia` brings `@vue/devtools-api`.

### The Fleet Config File

With `--fleet` or `--new-fleet`, `sail create` edits the fleet config as text, so the rest of the file stays as you wrote it. The app is added to the fleet's `apps` in the list's own style, on one line or one name per line. A new fleet goes last. Without a fleet config, `sail create` starts a `fleet.config.json`.

The result is checked before the app is created, and a file that is not valid already is never changed ([`sail doctor`](./check#sail-doctor) shows what is wrong with it). A `fleet.config.ts` or `.js` whose code makes the list some other way than writing it out is left alone, and the summary says what to add.

### Nothing Is Overwritten

A file in the way stops `sail create`. On any error, every file it wrote is removed again and the fleet config is put back.

### Type Checking

A TypeScript app has `typescript` and a `typecheck` script:

| Framework                | Script               | Good to know                                                                                                          |
| ------------------------ | -------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Vue on TypeScript 7      | `golar tsc --noEmit` | With a `golar.config.ts`                                                                                              |
| Vue on TypeScript 5 or 6 | `vue-tsc --noEmit`   |                                                                                                                       |
| Svelte                   | `tsc --noEmit`       | Checks no `.svelte` file ([Type Checking](../../guide/svelte#type-checking)). `src/vite-env.d.ts` references `svelte` |
| Preact                   | `tsc --noEmit`       | `jsxImportSource: 'preact'`                                                                                           |
| Solid                    | `tsc --noEmit`       | `jsx: 'preserve'` and `jsxImportSource: '@solidjs/web'`                                                               |
| React, Lit, Vanilla      | `tsc --noEmit`       |                                                                                                                       |

The navigator needs no types of its own: other apps get the component's props from [type generation](../../guide/type-generation). They are `defineProps<{ title?: string }>()` in Vue, the function's props in React, Preact and Solid, `$props()` in Svelte, and `static properties` with `declare`d fields in Lit. A vanilla app exports them (`export type Props = { title?: string }`).
