# Checking Imports Across Apps

Each app is built and deployed on its own, so a new version of one can break another that nobody touched. `sail check` finds that before your visitors do.

<Diagram label="The orders app that is live imports useCart from the catalog. Your new build of the catalog no longer has it. sail check says so before the deploy.">
  <Flow>
    <Box kind="orders" title="orders" note="live, imports useCart" />
    <Arrow label="useCart?" />
    <Box kind="catalog" title="catalog" note="your new build, without it" />
    <Arrow label="sail check" />
    <Box kind="mariner" title="Error" note="before the deploy" />
  </Flow>
</Diagram>

Build your app, then compare it with what is live:

```bash
sail build -n catalog
sail check --against https://mfe.example.com
```

```text
Error: orders (deployed) imports useCart from navigator:catalog, which catalog does not export
```

Without the check, the orders would stop loading the moment you deploy: the browser refuses a module that imports a name the other one does not have.

## What It Finds

Apps depend on each other in four ways, and a new version can break each of them:

| What broke                                              | For example                                                                             |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| An [import from another app](./virtual-modules)         | `useCart` is gone from the catalog, and the orders import it                            |
| The type of that import, with [`--types`](#types)       | `formatPrice(cents)` now takes an object                                                |
| [State](./lighthouse) the apps share through Lighthouse | The orders call `clear()` on a cart that has no such action ([rules](#lighthouse))      |
| [Links](./helm) between apps, and who owns which URL    | The catalog links to `orders:order`, and the orders renamed that route ([rules](#helm)) |

Each of these is an error, and the exit code is `1`. What only might be wrong is a warning, and the exit code stays `0`.

## Against What Is Deployed

`--against` takes the URL the apps are served from, or a dist dir:

```bash
sail check --against https://mfe.example.com
sail check --against ../production/dist
```

The check runs on the apps as they will be once your build is deployed: the apps you built, and the deployed ones you did not. It goes both ways:

- **Your apps need what the deployed ones have.** A new orders app that uses a new name of the catalog must not go out before the catalog has it.
- **The deployed apps need what yours have.** A new catalog must not drop a name the live orders import.

Two deployed apps are not compared with each other: that is how things are, not what your deploy changes.

From a URL, `sail check` sees the live version of each app. To have it see the canaries and the other releases too, start the server with `sail serve --release-index` ([details](#which-versions-are-compared)).

## Running It

Without `--against` it compares the apps of your dist dir with each other:

```bash
sail check                    # dist/
sail check --rootBase mfe     # dist/mfe/
sail check --json             # the report on stdout, for CI
sail check --types            # the types too
sail check --all-releases     # every release the dir keeps
```

```text
Checking dist
Error: app1 imports useCounter from navigator:shared, which shared does not export
Warning: app2 imports navigator:lazy, which is not here (--against <url> checks a deployed one)
1 import not exported (3 pairs checked). Export the names again, or build and deploy the importing apps without them first; then run sail check again
```

In a terminal the same lines come in the CLI's frame. Two things are warnings, not errors:

- **An app imports an app the dist dir does not have**, because you built only some of them. `--against` brings the deployed one.
- **A manifest records no imports**: it is from a build before Mariner recorded them. Build the app again.

To fix an error, export the name again. Or build and deploy the importing app first, without it.

## In CI

Build, check against production, then deploy:

```bash
sail build -n shared --json > build-report.json
sail check --against "$PRODUCTION_URL" --json > check-report.json
# deploy dist/ only when sail check exited with 0
```

`--json` prints a [report](#the-json-report) for annotations or a dashboard. Leave it out to read the lines in the job's log.

## Types

A name can stay exported and still break its importers: `formatPrice(cents: number)` becoming `formatPrice(price: { cents, currency })` loads fine and fails at run time. Build and check with `--types`, and the check catches it:

```bash
sail build -n shared --types
sail check --types --against https://mfe.example.com
```

```text
Error: app1 imports formatPrice from navigator:shared, whose type in shared is not the one it was built against:
  Type '(price: { cents: number; currency: string; }) => string' is not assignable to type '(cents: number) => string'.
  Types of parameters 'price' and 'cents' are incompatible.
```

It compares each name with the type its importer was built against, with your workspace's own TypeScript. It also compares the props an app gives another one's navigator, and the types of the [state](#lighthouse-types) they share.

Every app has to be built with `--types`, so that its declarations are there to compare. It is opt-in because it costs a type generation, about half a second for a workspace of seven apps ([measured](./building#declarations-types)). An app in plain JavaScript has no types, and is left out with a warning.

## In `sail build` and `sail doctor`

You do not have to remember the command while you work: `sail build` compares the apps of its dist dir too, and warns under the app's row:

```text
▲ no longer exports gone, which app1 imports (sail check)
```

It is a warning, so the build succeeds: the other app may be rebuilt next. [`breaking-export`](./building#breaking-export) lists these warnings. `sail doctor`'s `exports` check (in its Build group) looks at the dist dir in the same way.

## Advanced

### What a Build Records

Every build writes the names each app imports from the other apps into its `mariner-manifest.json`, next to the names it exports:

```json
{
  "name": "app1",
  "exports": ["navigator"],
  "imports": {
    "shared": ["pinia", "useCounter"],
    "lazy": ["*"]
  }
}
```

| Import                                                                                      | Recorded as                          |
| ------------------------------------------------------------------------------------------- | ------------------------------------ |
| `import { useCounter } from 'navigator:shared'`                                             | `useCounter`                         |
| `import shared from 'navigator:shared'`                                                     | `default`                            |
| `import 'navigator:shared'`                                                                 | the app with no name: `"shared": []` |
| `export { pinia } from 'navigator:shared'`                                                  | `pinia`                              |
| `import * as shared from 'navigator:shared'`, `export * from …`, `import('navigator:lazy')` | `*`: every name, so none is checked  |

The names are read from the built code (a shared fleet's chunks included), so what is recorded is what the browser will ask for. Type-only imports are left out: they are gone from the built code.

When a name is gone, the importing app does not load at all. The browser says `The requested module '/shared/navigator.js' does not provide an export named 'useCounter'`. [Type generation](./type-generation) catches it in an editor that has every app. Separate builds and deploys need this check of what is built.

### Which Versions Are Compared

`sail check` compares each app's `imports` with the `exports` of every app it imports from, for every version a page may run:

- **The live one**
- **Its [canary](./releases#canary)**, while one runs (from the release's record)
- **With `--all-releases`, every release the dir keeps** (`_releases/`), which an [override](./releases#overrides) may run. Two of those are not compared with each other: a page runs them together only when it overrides both.

With `--against`, where the deployed versions come from depends on what you give it:

- **A server with a release index.** From a URL it first asks `{url}/_mariner/releases`. A server answers it when it is started with it: `sail serve --release-index`, `createMarinerHandler({ releaseIndex: true })`, the [Nitro module](./nitro)'s `releaseIndex`. It has every app's live release, canary and the releases it keeps, with their manifests' names and declarations, no cargo and no code.
- **Any other URL.** A static host has no index (`_releases/` is never served). Then it reads `{url}/{app}/mariner-manifest.json` for the apps the dist dir has, the apps they import, and the apps the deployed import map lists (`importmap.json`, else `importmap.js`). An app without a manifest there is not deployed, and only the live versions are seen.
- **A dist dir** gives its live apps and their canaries, and with `--all-releases` its releases.

```text
Error: app1 (deployed) imports useCounter from navigator:shared, which shared does not export
```

### The JSON Report

`--json` prints a `CheckReport`, a type `mariner-fe` exports:

| Field        | Meaning                                                                                                                                                      |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ok`         | No problem                                                                                                                                                   |
| `apps`       | The versions compared: `{ app, version, origin }`, `version` being `live`, `canary {id}` or (`--all-releases`) `release {id}`, `origin` `dist` or `deployed` |
| `checked`    | How many importer and provider versions were compared                                                                                                        |
| `problems`   | `{ consumer, consumerVersion, consumerOrigin, provider, providerVersion, providerOrigin, missing }`                                                          |
| `unknown`    | Apps imported that are not there: `{ consumer, version, provider }`                                                                                          |
| `unrecorded` | Versions whose manifest records no imports                                                                                                                   |
| `types`      | `--types` only: `{ typescript, checked, names, problems, skipped }`, see [Types](#types)                                                                     |

[Lighthouse](#lighthouse) and [Helm](#helm) add a field each, when a manifest records any use of them.

### Lighthouse

[Lighthouse](./lighthouse) state is shared by key, not by import, so a deploy can break it without breaking any import. A shared value is called a **beacon**, and an app may own it. Every build records in the manifest what each app does with beacons and events, from its code:

- **Defines**: `defineBeacon`, with the owners, the actions' names, the [tasks](./lighthouse#tasks-actions-that-wait)' as `tasks` when it has any, and the `initial` when it is a JSON literal
- **Reads**: `lighthouse(key)` and `useLighthouse(key)`
- **Calls**: a method called on a beacon is an action (or a task) call
- **Emits and listens**: `emit`, and `on` or `useLighthouseEvent`

```json
{
  "name": "app1",
  "lighthouse": {
    "defines": [{ "key": "cart", "owners": ["app1"], "actions": ["add", "clear"], "literal": true, "initial": [] }],
    "reads": ["cart"],
    "calls": [{ "key": "cart", "action": "add" }],
    "emits": ["cart:add"],
    "listens": []
  }
}
```

`sail check` compares the versions a page may run together (the [same pairs](#which-versions-are-compared) as the imports). These fail the check (exit 1):

- **Owner lists that differ**: two apps define one beacon with other owners (`owners-differ`), or both without owners (`unowned`): on a page with both, the second definition is refused. Apps define a beacon together only as its listed owners, with one list
- **A definer its owners leave out**: an app defines a beacon whose owner list does not name it (`outside-owners`, its definition refused), or whose listed owners never define it (`owners-absent`: no page ever has it defined)
- **An action that is not there**: an app calls an action or a task (`lighthouse('cart').empty()`) that an app defining the beacon does not have (`unknown-action`): on a page with both, the call does nothing

These are warnings:

- **A beacon read or called that no app defines** (`not-defined`) and **an event listened to that no app emits** (`not-emitted`): fine when the host page does it. An app whose keys the build could not read (a key computed at run time) is `dynamic` in its manifest and silences these warnings
- **Definitions with other actions or tasks** (`actions-differ`): a call runs the definition loaded first, so one the other lacks may do nothing

```text
✓ Every import is exported: 6 pairs of 11 apps checked; Lighthouse: 1 beacon and 1 event of 2 apps, their definitions and action calls in agreement
```

```text
Error: app1 defines the Lighthouse beacon "cart" with the owners (app1), app2 with the owners (app2): on a page with both, the second definition is refused (every app defining a beacon lists the same owners)
Error: app3 calls empty() of the Lighthouse beacon "cart", which app1 defines without it (its actions: add(), clear()): on a page with both the call does nothing
Warning: app3 reads the Lighthouse beacon "user", which no app defines (fine if the host page defines it)
```

`--json` adds `lighthouse` (when a manifest records any):

| Field      | Meaning                                                                                                                                                                                                                                                             |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps`     | `{ app, version, origin }` of each version whose manifest records Lighthouse usage                                                                                                                                                                                  |
| `beacons`  | How many beacons they name                                                                                                                                                                                                                                          |
| `events`   | How many events they name                                                                                                                                                                                                                                           |
| `problems` | `{ kind: 'owners-differ' \| 'unowned', key, definers: [definer, definer] }`, `{ kind: 'outside-owners' \| 'owners-absent', key, ...definer }`, `{ kind: 'unknown-action', key, action, caller, definer }`; a definer is `{ app, version, origin, owners, actions }` |
| `warnings` | `{ kind: 'not-defined', app, version, origin, key, actions }` (`actions`: the ones it calls), `{ kind: 'not-emitted', app, version, origin, key }`, `{ kind: 'actions-differ', key, definers }`                                                                     |
| `dynamic`  | Versions with keys the build could not read                                                                                                                                                                                                                         |

`sail build` warns about the same things on the apps it built:

- `lighthouse-owner`: its definition is one a page with another app of the dir would refuse (`▲ defines the Lighthouse beacon "cart" with other owners than app1: …`)
- `lighthouse-action`: it calls an action a definer lacks, or defines a beacon without an action another app calls (`▲ calls empty() of the Lighthouse beacon "cart", which app1 defines without it: …`)
- `lighthouse-initial`: its `initial` is no JSON literal, so the import maps cannot carry it

With `--types`, the [declarations of each beacon and event](#lighthouse-types) two apps both declare are compared too.

### Helm

The apps on [Helm](./helm), the page router, link to each other by name (`helm('orders:order').href({ id })`), and each claims URLs with its routes. So a deploy can drop a route another app links to, or claim another app's URLs, without breaking any import. Every build records three things in the manifest's `helm`:

- **`tables`**: the routes the app declares, as the build read them from its router or `defineRoutes`, under the router's base, with the [types of their params](./helm#typed-params)
- **`query`**: the [query keys](./helm#query-keys) it owns
- **`links`**: the links it makes by name. Each target has the params the app gives, and what they held when the link was built. It is `null` for a route the app follows or names without params (`useHelm('orders:order')`): the name is checked, the params are not

```json
{
  "name": "catalog",
  "helm": {
    "tables": [
      { "kind": "vue-router", "file": "src/router.ts", "routes": { "list": "/catalog", "item": "/catalog/:id" } }
    ],
    "links": {
      "targets": [
        { "to": "help:topic", "params": ["topic"] },
        { "to": "orders:order", "params": ["id"] }
      ]
    }
  }
}
```

`sail check` compares the versions a page may run together (the [same pairs](#which-versions-are-compared) as the imports). A link is checked against each version of its target it may share a page with: a kept release without the route is a rollback that breaks the link.

| Exit 1                                                                                                 | Warnings                                                                                                     |
| ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| Two apps' routes match the same URLs (`/shop/:id` and `/shop/:pid`, `/docs/:a/:b*` and `/docs/:path+`) | Two apps' routes both match some URLs (`/shop/:id` and `/shop/new`)                                          |
| A link to a route the target's version does not have (`href` throws there)                             | A link to a route the target does not declare where the build could read it (it may register it at run time) |
| A link without a param the route's pattern requires                                                    | A link with a param the pattern does not have (left out of the URL)                                          |
| A link whose param holds something else now: it was any text and is a number, or a list lost a value   |                                                                                                              |
| Two apps own one [query key](./helm#query-keys), and a page may show both                              | Two apps own one query key, and the build could not read all the routes of one                               |
| A link to an app that is not there (`--against <url>` checks a deployed one)                           |                                                                                                              |

```text
✓ Every import is exported: 6 pairs of 11 apps checked; …; Helm: 7 routes of 3 apps and 2 query keys, no URL two apps claim, 9 links by name to routes there with their params
```

```text
Error: catalog's route item (/catalog/:id) and deals's item (/catalog/:slug) match the same URLs: on a page with both, both apps render there
Error: help links to orders:order without id, which orders's /orders/:id requires
Error: help was built when orders:order's id was any text: it is a number in orders's /orders/:id
Error: catalog and deals both own the query key sort: on a page with both, each changes the other's (what both need is a Lighthouse beacon)
```

A change of a param's type breaks a link only where a value the old type allowed no longer fits: text to a number does, a list that gains a value does not. An app that reads the route's match (`useHelm('orders:order')`) also breaks when the value turns from text into a number, or back: its code gets another type. Build and deploy the linking app again, and the check passes.

A link whose target the build could not read (a computed name) is counted in `dynamic`, not checked. Routes are compared by their patterns and the types in the manifest, without `--types`. The generated [`MarinerRoutes`](./helm#typed-names-marinerroutes) types each link in the editor.

`--json` adds `helm` (when a manifest records any):

| Field                          | Meaning                                                                                                   |
| ------------------------------ | --------------------------------------------------------------------------------------------------------- |
| `apps`                         | `{ app, version, origin }` of each version that declares routes or query keys, or links to routes by name |
| `routes`, `queryKeys`, `links` | How many of each                                                                                          |
| `problems`                     | `kind`: `conflict`, `query-keys`, `no-app`, `no-route`, `missing-params`, `param-type`                    |
| `warnings`                     | `kind`: `overlap`, `query-keys`, `unread-route`, `extra-params`                                           |
| `dynamic`                      | Versions with links the build could not read                                                              |

`sail build` warns about the same things on the apps it built:

- `helm-conflict`: it claims another app's URLs
- `helm-query`: it owns another app's query key
- `helm-link`: its link breaks. Or another app links to a route that it no longer has, that requires a param more, or whose param holds something else now (`▲ links to vr-app:item without id, which vr-app's /vr/item/:id requires (sail check)`)

### How Types Are Compared

#### What a build records

`sail build --types` writes each TypeScript app's declarations next to its code, and the declarations of the apps it imports, and of the ones their types come from, as its build saw them:

```text
dist/app1/
├── navigator.js
├── navigator-Hq3kD9xZ.d.ts    # app1's own declarations (what sail generate writes for it)
├── imports-p1Lm0aQw.d.ts      # navigator:shared's, as app1 was built against them
└── mariner-manifest.json
```

```json
{
  "name": "app1",
  "types": {
    "file": "navigator-Hq3kD9xZ.d.ts",
    "against": { "file": "imports-p1Lm0aQw.d.ts", "apps": ["shared"] }
  }
}
```

"Built against" is the provider's source in the workspace at the moment the importer was built: the declarations [type generation](./type-generation) writes. The build generates them for the apps it builds and for the TypeScript apps they import or take types from, built now or not.

The files are named by their content and listed in the manifest's `files`. So every release keeps its own, `sail link --prune` keeps them while a release lists them, and `sail serve` sends them as immutable. A page never imports them. See [Building](./building#declarations-types) for what the step costs.

#### The comparison

For each importer version and provider version a page may run together (the [pairs above](#which-versions-are-compared)), and each name the importer imports, `sail check --types` asks TypeScript one question: is the provider's type now assignable to the type the importer was built against?

- A parameter more with a default passes, and so does a field more.
- A parameter whose type changed fails, and so does a field removed.
- For `navigator`, it also checks the props the other way: the importer's props must be assignable to the ones the provider's navigator takes now. So a new required prop fails.

```text
Error: app1 imports formatPrice from navigator:shared, whose type in shared is not the one it was built against:
  Type '(price: { cents: number; currency: string; }) => string' is not assignable to type '(cents: number) => string'.
  Types of parameters 'price' and 'cents' are incompatible.
  Type 'number' is not assignable to type '{ cents: number; currency: string; }'.
Error: app1 mounts navigator:card's navigator with props card does not take:
  Property 'price' is missing in type 'Props' but required in type 'Props'.
2 types changed (2 pairs checked). Export the names again (with their types), or build and deploy the importing apps without them first; then run sail check again
```

**Types from a third app.** `shared` exports `getTheme(): Theme`, and `Theme` is `navigator:theme`'s. Each side is compared with the `Theme` its own build saw, which its `imports-[hash].d.ts` keeps. So when `theme` changes `Theme` and `shared` is built again with it, `app1`, built against the old one, fails the check although `shared`'s own source did not change:

```text
Error: app1 imports getTheme from navigator:shared, whose type in shared is not the one it was built against:
  …
```

**Classes and symbols** are compared by their shape. TypeScript takes two declarations of a class with a private or protected member, or of a `unique symbol`, for two types even when nothing changed, and here there are always two declarations. So a private member is left out (no other app can use it), a protected one counts as public, and a `unique symbol` as a `symbol`.

**Methods** are compared strictly. TypeScript checks a method's parameters both ways (`strictFunctionTypes` covers function properties, not methods), so the plain assignment lets a narrower parameter through. Built against `cart.add(item: { id: string })`, with `add(item: { id: string; size: number })` now, the importer's calls without `size` would break.

So each name is assigned a second time with its methods turned into function properties, whose parameters TypeScript compares one way. That covers its members' methods and theirs too, three levels deep, and a class's instance methods through its `prototype`. A narrower parameter fails, a wider one (`item: { id: string } | string`) passes. Such a problem says so (`methods: true` in `--json`):

```text
Error: app1 imports cart from navigator:shared, whose methods in shared take other parameters than it was built against (methods compared strictly):
  Type '__MarinerStrict<…>' is not assignable to type '__MarinerStrict<…>'.
  …
```

A name whose plain assignment already failed gets one problem, not two. `navigator` is compared through its props, not again.

**How it runs.** It writes the declarations into a temp dir, with a file per provider that assigns each name (`declare const now: (typeof Now)['formatPrice']` then `const c: (typeof Against)['formatPrice'] = now`). It runs the workspace's own TypeScript on it once (`tsc -p … --pretty false`, no output: tsgo for TypeScript 7, about 0.1 s), and maps each error back to its pair and name. Packages the declarations import (`vue`, `pinia`) resolve from the provider's folder in the workspace (its nearest `node_modules`).

A workspace without TypeScript fails with a message. An error TypeScript reports outside the statements asked (a declaration file that does not parse) fails the check, naming `sail build --types` again.

What it cannot compare is a warning (`skipped` in `--json`), never a failure:

- a version with no `types` in its manifest: a JavaScript app, or a build without `--types`
- an importer built without the provider's declarations (the provider is JavaScript, or its declarations failed)
- a name not in one side's declarations (a JavaScript re-export, say)
- a type from a third app whose declarations that version's build did not keep (built by an older mariner-fe, or the third app's declarations failed): that type alone is taken as `any`, the rest is compared. Build the app again with `--types`

`--json` adds `types` to the report:

| Field        | Meaning                                                                                                                                                                                                                |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `typescript` | The version that compared them                                                                                                                                                                                         |
| `checked`    | Importer and provider versions compared                                                                                                                                                                                |
| `names`      | Names compared                                                                                                                                                                                                         |
| `problems`   | `{ consumer, consumerVersion, consumerOrigin, provider, providerVersion, providerOrigin, name, props?, methods?, message }`: `message` is TypeScript's, whole; `methods`: only the strict comparison of methods failed |
| `skipped`    | `{ app, version, origin, reason, provider?, name? }`, `reason` being `no-declarations`, `not-built-against`, `not-declared` or `not-followed` (a third app's types, `provider` the third app)                          |

With `--against` a URL, the declarations are fetched from `{url}/{app}/{file}` as the manifest names them (the release index gives each release's).

#### Lighthouse Types

Apps type [Lighthouse](./lighthouse#types) beacons and events with `declare global { interface MarinerState { … } interface MarinerEvents { … } }`, which the declarations carry. `--types` looks at each beacon or event that two apps' versions both declare, and checks that each declaration is assignable to the other. For a beacon declared as `typeof cart` that is its value and its actions.

So app1's `cart: { items: string[] }` and app2's `cart: { items: number[] }` fail, naming both apps and the key:

```text
Error: app2 and app1 declare the Lighthouse beacon "cart" (MarinerState) with types not assignable to each other:
  Type '{ items: number[]; }' is not assignable to type '{ items: string[]; }'.
    Types of property 'items' are incompatible.
      Type 'number[]' is not assignable to type 'string[]'.
        Type 'number' is not assignable to type 'string'.
```

`--json`'s `types` has `lighthouse: { checked, keys }`. Such a problem has `lighthouse: 'MarinerState' | 'MarinerEvents'` with the key as `name`, and `sail build --types` warns `breaking-type`.

#### In `sail build --types`

After the `breaking-export` check, `sail build --types` runs the same comparison on its dist dir. An app it built that changed the type of a name another app imports gets a `breaking-type` warning. Else the importer it built gets it (`imports … whose type in … is another`):

```text
▲ changed the type of formatPrice, which app1 imports (sail check --types): Type '(price: { cents: number; currency: string; }) => string' is not assignable to type '(cents: number) => string'.
```

It is a warning, as `breaking-export` is: the build succeeds.

### Limits

- **Names only, without `--types`.** A name that is still exported with another type or meaning is caught only by `--types`, and only its type: not what it does.
- **`*` imports** (a namespace, `export *`, `import()`) check no name. With `--types`, a namespace import compares every name the provider exports that its declarations had when the importer was built.
- **Two releases only an override runs** are never compared with each other, even with `--all-releases`. Two deployed versions are not either.
- **With a URL, `--against` sees the deployed live apps only**, unless the server answers its release index (`sail serve --release-index`). Against a dist dir it sees the live versions, the canaries and (`--all-releases`) the releases.

With `--types`:

- "Built against" is the workspace at build time: an importer built in a checkout with another version of the provider's source records that version.
- A type that comes from a JavaScript app (`navigator:*` inside a provider's declarations) is `any`: it has no declarations.
- Two apps are compared when one's code imports from the other. An app that imports only types (`import type`) from another one is not checked against it.
- Props are compared as declared, not as the importer passes them.
- The strict comparison of methods cannot see everything, by how TypeScript infers a signature:
  - An overloaded method's other signatures than its last (the plain assignment still compares them all, both ways)
  - A generic method's type parameters (its parameters are compared as their constraints, `unknown` without one)
  - A constructor's parameters (`new (…)`, compared both ways as a method's)
  - Methods deeper than three levels down (a framework's types, say, a component's)
  - `any` anywhere, which passes either way
