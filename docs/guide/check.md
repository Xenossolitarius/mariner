# Checking Imports Across Apps

Apps import from each other by URL: `import { useCounter } from 'navigator:shared'` loads `/shared/navigator.js` in the browser, whichever build of `shared` is deployed there. When a deploy of `shared` drops `useCounter`, every app importing it fails to load (`The requested module '/shared/navigator.js' does not provide an export named 'useCounter'`), although nothing about those apps changed. [Type generation](./type-generation) catches it in an editor that has every app; separate builds and deploys need a check of what is built. That is `sail check`, and with `--types` it checks that each name kept its type too.

## What a Build Records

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

Type-only imports are left out: they are gone from the built code. The names are read from the built code (a shared fleet's chunks included), so what is recorded is what the browser will ask for.

## Running It

```bash
sail check                    # dist/
sail check --rootBase mfe     # dist/mfe/
sail check --json             # the report on stdout, for CI
sail check --types            # the types too (apps built with sail build --types)
sail check --all-releases     # every release the dir keeps, not only the live ones and canaries
```

```text
Checking dist
Error: app1 imports useCounter from navigator:shared, which shared does not export
Warning: app2 imports navigator:lazy, which is not here (--against <url> checks a deployed one)
1 import not exported (3 pairs checked). Export the names again, or build and deploy the importing apps without them first; then run sail check again
```

(In a terminal, the same lines in the CLI's frame.)

It compares each app's `imports` with the `exports` of every app it imports from, for every version a page may run: the live one and, while one runs, its [canary](./releases#canary) (from the release's record). `--all-releases` adds every release the dir keeps (`_releases/`), which an [override](./releases#overrides) may run; two of those are not compared with each other (a page runs them together only when it overrides both). The exit code is `1` when an import is not exported. These are warnings, not failures:

- An app imports an app the dist dir does not have (a build of some apps): `--against` brings the deployed one
- A manifest records no imports: a build from before Mariner recorded them. Build the app again

## Against What Is Deployed

A build of some apps checks them against the apps already deployed with `--against`, a dist dir or the URL the apps are served from:

```bash
sail build -n shared
sail check --against https://mfe.example.com
sail check --against ../production/dist
```

From a URL it first asks `{url}/_mariner/releases`, the release index a server answers when it is started with it (`sail serve --release-index`, `createMarinerHandler({ releaseIndex: true })`, the [Nitro module](./nitro)'s `releaseIndex`): every app's live release, canary and the releases it keeps, with their manifests' names and declarations, no cargo and no code. A static host has none (`_releases/` is never served): then it reads `{url}/{app}/mariner-manifest.json` for the apps the dist dir has, the apps they import, and the apps the deployed import map lists (`importmap.json`, else `importmap.js`); an app without a manifest there is not deployed, and only the live versions are seen. A dist dir gives its live apps and their canaries (and with `--all-releases` its releases).

The check then runs on the apps as they will be once the dist dir is deployed over them: the dist dir's apps, and the deployed apps it does not have. It goes both ways:

- the dist dir's apps import only what the deployed apps export (a new app1 that needs a new name of `shared`, deployed before `shared` has it)
- the deployed apps import only what the dist dir's apps export (a new `shared` that dropped a name the deployed app1 imports)

```text
Error: app1 (deployed) imports useCounter from navigator:shared, which shared does not export
```

Two deployed apps are not compared with each other: that is how things are, not what the deploy changes.

## In CI

Build, check against production, then deploy:

```bash
sail build -n shared --json > build-report.json
sail check --against "$PRODUCTION_URL" --json > check-report.json
# deploy dist/ only when sail check exited with 0
```

The JSON report (`CheckReport`, a type `mariner-fe` exports):

| Field        | Meaning                                                                                                                                                      |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ok`         | No problem                                                                                                                                                   |
| `apps`       | The versions compared: `{ app, version, origin }`, `version` being `live`, `canary {id}` or (`--all-releases`) `release {id}`, `origin` `dist` or `deployed` |
| `checked`    | How many importer and provider versions were compared                                                                                                        |
| `problems`   | `{ consumer, consumerVersion, consumerOrigin, provider, providerVersion, providerOrigin, missing }`                                                          |
| `unknown`    | Apps imported that are not there: `{ consumer, version, provider }`                                                                                          |
| `unrecorded` | Versions whose manifest records no imports                                                                                                                   |
| `types`      | `--types` only: `{ typescript, checked, names, problems, skipped }`, see [Types](#types)                                                                     |

## In `sail build` and `sail doctor`

`sail build` runs the same comparison on its dist dir after the link step. An app it built that no longer exports a name another app of the dir imports gets a `breaking-export` warning, and so does an app it built that imports a name another app does not export:

```text
▲ no longer exports gone, which app1 imports (sail check)
```

(under `shared`'s row; in `--json`, `{ "code": "breaking-export", "message": "…" }` in its `warnings`)

It is a warning: the build still succeeds, since the importing app may be rebuilt next. `sail doctor`'s `exports` check (in its Build group) does the same for the dist dir it looks at.

## Lighthouse

[Lighthouse](./lighthouse) state is shared by key, not by import, so a deploy can break it without breaking any import. Every build records what each app does with it in its manifest, from its code: `defineBeacon` defines (the owners, the actions' names, the [tasks](./lighthouse#tasks-actions-that-wait)' as `tasks` when it has any, and the `initial` when it is a JSON literal), `lighthouse(key)`/`useLighthouse(key)` read, a method called on a beacon is an action (or a task) call, `emit` emits, `on`/`useLighthouseEvent` listen:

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

`sail check` compares the versions a page may run together (the same pairs as the imports). These fail the check (exit 1):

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

`sail build` warns `lighthouse-owner` on an app it built whose definition a page with another app of the dir would refuse (`▲ defines the Lighthouse beacon "cart" with other owners than app1: …`), `lighthouse-action` on an app it built that calls an action a definer lacks, or defines a beacon without an action another app calls (`▲ calls empty() of the Lighthouse beacon "cart", which app1 defines without it: …`), and `lighthouse-initial` on a definition whose `initial` is no JSON literal (the maps cannot carry it). With `--types` (below), the declarations of each beacon and event two apps both declare are compared too.

## Helm

The apps on [Helm](./helm), the page router, link to each other by name (`helm('orders:order').href({ id })`), and each claims URLs with its routes: a deploy can drop a route another app links to, or claim another app's URLs, without breaking any import. Every build records, in the manifest's `helm`, the routes each app declares (`tables`, as the build read them from its router or `defineRoutes`, under the router's base, with the [types of their params](./helm#typed-params)), the [query keys](./helm#query-keys) it owns (`query`) and the links it makes by name (`links`: each target with the params it gives, and what they held when the link was built; `null` for a route it follows or names without params, `useHelm('orders:order')`, whose name is checked but not its params):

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

`sail check` compares the versions a page may run together (the same pairs as the imports). A link is checked against each version of its target it may share a page with: a kept release without the route is a rollback that breaks the link.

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

A link whose target the build could not read (a computed name) is counted in `dynamic`, not checked. `--json` adds `helm` (when a manifest records any): `apps`, `routes`, `queryKeys` and `links` (counts), `problems` (`kind`: `conflict`, `query-keys`, `no-app`, `no-route`, `missing-params`, `param-type`), `warnings` (`overlap`, `query-keys`, `unread-route`, `extra-params`) and `dynamic`. Routes are compared by their patterns and the types in the manifest, without `--types`; the generated [`MarinerRoutes`](./helm#typed-names-marinerroutes) types each link in the editor.

`sail build` warns `helm-conflict` on an app it built that claims another app's URLs, `helm-query` on one that owns another app's query key, and `helm-link` on an app it built whose link breaks, or that no longer has (or requires a param more for, or holds something else in a param of) a route another app links to (`▲ links to vr-app:item without id, which vr-app's /vr/item/:id requires (sail check)`).

## Types

A name can stay exported and still break its importers: `formatPrice(cents: number)` becoming `formatPrice(price: { cents, currency })` loads fine and fails at run time. `--types` compares each name imported with the type its importer was built against.

### What a build records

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

"Built against" is the provider's source in the workspace at the moment the importer was built: the declarations [type generation](./type-generation) writes, generated during the build for the apps built and the TypeScript apps they import or take types from (built now or not). The files are named by their content and listed in the manifest's `files`, so every release keeps its own, `sail link --prune` keeps them while a release lists them, and `sail serve` sends them as immutable. They are never imported by a page. The cost is a type generation of those apps: about 0.1 s for one app and 0.5 s for the playground's six TypeScript apps, which is why it is opt-in. See [Building](./building#declarations-types).

### The comparison

For each importer version and provider version a page may run together (the pairs above), and each name the importer imports, `sail check --types` asks TypeScript whether the provider's type now is assignable to the type the importer was built against: a parameter more with a default, or a field more, passes; a parameter whose type changed, or a field removed, fails. For `navigator`, it also checks the props the other way (the importer's props must be assignable to the ones the provider's navigator takes now), so a new required prop fails:

```text
Error: app1 imports formatPrice from navigator:shared, whose type in shared is not the one it was built against:
  Type '(price: { cents: number; currency: string; }) => string' is not assignable to type '(cents: number) => string'.
  Types of parameters 'price' and 'cents' are incompatible.
  Type 'number' is not assignable to type '{ cents: number; currency: string; }'.
Error: app1 mounts navigator:card's navigator with props card does not take:
  Property 'price' is missing in type 'Props' but required in type 'Props'.
2 types changed (2 pairs checked). Export the names again (with their types), or build and deploy the importing apps without them first; then run sail check again
```

A type may come from a third app: `shared` exports `getTheme(): Theme`, and `Theme` is `navigator:theme`'s. Each side is compared with the `Theme` its own build saw, which its `imports-[hash].d.ts` keeps. So when `theme` changes `Theme` and `shared` is built again with it, `app1`, built against the old one, fails the check although `shared`'s own source did not change:

```text
Error: app1 imports getTheme from navigator:shared, whose type in shared is not the one it was built against:
  …
```

Classes and symbols are compared by their shape. TypeScript takes two declarations of a class with a private or protected member, or of a `unique symbol`, for two types even when nothing changed, and here there are always two declarations: a private member is left out (no other app can use it), a protected one counts as public, a `unique symbol` as a `symbol`.

Methods are compared strictly too. TypeScript checks a method's parameters both ways (`strictFunctionTypes` covers function properties, not methods), so the plain assignment lets a method whose parameter narrowed through: `cart.add(item: { id: string })` built against, `add(item: { id: string; size: number })` now, and the importer's calls without `size` break. So each name is assigned a second time with its methods turned into function properties (its members' methods and theirs too, three levels deep; a class's instance methods through its `prototype`), whose parameters TypeScript compares one way: a narrower parameter fails, a wider one (`item: { id: string } | string`) passes. Such a problem says so (`methods: true` in `--json`):

```text
Error: app1 imports cart from navigator:shared, whose methods in shared take other parameters than it was built against (methods compared strictly):
  Type '__MarinerStrict<…>' is not assignable to type '__MarinerStrict<…>'.
  …
```

A name whose plain assignment already failed gets one problem, not two; `navigator` is compared through its props (below), not again.

It writes the declarations into a temp dir, with a file per provider that assigns each name (`declare const now: (typeof Now)['formatPrice']` then `const c: (typeof Against)['formatPrice'] = now`), runs the workspace's own TypeScript on it once (`tsc -p … --pretty false`, no output: tsgo for TypeScript 7, about 0.1 s), and maps each error back to its pair and name. Packages the declarations import (`vue`, `pinia`) resolve from the provider's folder in the workspace (its nearest `node_modules`). A workspace without TypeScript fails with a message; an error TypeScript reports outside the statements asked (a declaration file that does not parse) fails the check, naming `sail build --types` again.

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

### Lighthouse Types

Apps type [Lighthouse](./lighthouse#types) beacons and events with `declare global { interface MarinerState { … } interface MarinerEvents { … } }`, which the declarations carry. For each beacon or event two apps' versions both declare (the pairs above), `--types` checks that each declaration is assignable to the other (a beacon declared as `typeof cart`: its value and its actions): app1's `cart: { items: string[] }` and app2's `cart: { items: number[] }` fail, naming both apps and the key:

```text
Error: app2 and app1 declare the Lighthouse beacon "cart" (MarinerState) with types not assignable to each other:
  Type '{ items: number[]; }' is not assignable to type '{ items: string[]; }'.
    Types of property 'items' are incompatible.
      Type 'number[]' is not assignable to type 'string[]'.
        Type 'number' is not assignable to type 'string'.
```

`--json`'s `types` has `lighthouse: { checked, keys }`, and such a problem has `lighthouse: 'MarinerState' | 'MarinerEvents'` with the key as `name`; `sail build --types` warns `breaking-type`.

### In `sail build --types`

After the `breaking-export` check, `sail build --types` runs the same comparison on its dist dir: an app it built that changed the type of a name another app imports gets a `breaking-type` warning (else the importer it built, `imports … whose type in … is another`):

```text
▲ changed the type of formatPrice, which app1 imports (sail check --types): Type '(price: { cents: number; currency: string; }) => string' is not assignable to type '(cents: number) => string'.
```

A warning, as `breaking-export`: the build succeeds.

## Limits

- Names only without `--types`: a name that is still exported with another type or meaning is caught only by `--types` (and only its type: not what it does)
- `*` imports (a namespace, `export *`, `import()`) check no name; with `--types`, a namespace import compares every name the provider exports that its declarations had when the importer was built
- With `--types`, a type that comes from a JavaScript app (`navigator:*` inside a provider's declarations) is `any`: it has no declarations. Two apps are compared when one's code imports from the other: an app that imports only types (`import type`) from another one is not checked against it. Props are compared as declared, not as the importer passes them
- What the strict comparison of methods cannot see, by how TypeScript infers a signature: an overloaded method's other signatures than its last (the plain assignment still compares them all, both ways); a generic method's type parameters (its parameters are compared as their constraints, `unknown` without one); a constructor's parameters (`new (…)`, compared both ways as a method's); methods deeper than three levels down (a framework's types, say, a component's); and `any` anywhere, which passes either way
- "Built against" is the workspace at build time: an importer built in a checkout with another version of the provider's source records that version
- Two releases only an override runs are never compared with each other, even with `--all-releases`; two deployed versions neither
- With a URL, `--against` sees the deployed live apps only, unless the server answers its release index (`sail serve --release-index`); against a dist dir it sees the live versions, the canaries and (`--all-releases`) the releases
