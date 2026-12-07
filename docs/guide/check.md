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

[Lighthouse](./lighthouse) state is shared by key, not by import, so a deploy can break it without breaking any import. Every build records what each app does with it in its manifest (from its code: `lighthouse(key, init)` creates, without an `init` reads, `owner: true` owns, `emit` emits, `on`/`useLighthouseEvent` listen):

```json
{
  "name": "app1",
  "lighthouse": {
    "creates": ["cart"],
    "reads": ["cart"],
    "owns": ["cart"],
    "emits": ["cart:add"],
    "listens": ["cart:clear"]
  }
}
```

`sail check` compares the versions a page may run together (the same pairs as the imports):

- **Two owners of one slice** fail the check (exit 1): on a page with both, the second claim is refused, and its app's writes with it
- **A slice read that no app creates or owns**, and **an event listened to that no app emits**, are warnings: fine when the host page does it. An app whose keys the build could not read (a key computed at run time) is `dynamic` in its manifest and silences these warnings

```text
✓ Every import is exported: 6 pairs of 8 apps checked; Lighthouse: 1 slice and 2 events of 2 apps, one owner at most each
```

```text
Error: app2 and app1 both own the Lighthouse slice "cart": on a page with both, the second claim is refused, and its app's writes with it
Warning: app3 reads the Lighthouse slice "user", which no app creates (fine if the host page creates it)
```

`--json` adds `lighthouse` (when a manifest records any):

| Field      | Meaning                                                                                                 |
| ---------- | ------------------------------------------------------------------------------------------------------- |
| `apps`     | `{ app, version, origin }` of each version whose manifest records Lighthouse usage                      |
| `slices`   | Slices they name                                                                                        |
| `events`   | Events they name                                                                                        |
| `problems` | `{ key, owners: [version, version] }`: a slice two of them own                                          |
| `warnings` | `{ app, version, origin, kind, key }`, `kind` being `not-created` (a slice) or `not-emitted` (an event) |
| `dynamic`  | Versions with keys the build could not read                                                             |

`sail build` warns `lighthouse-owner` on an app it built that owns a slice another app of the dir owns (`▲ owns the Lighthouse slice "cart", which app1 owns too: …`). With `--types` (below), the declarations of each slice and event two apps both declare are compared too.

## Types

A name can stay exported and still break its importers: `formatPrice(cents: number)` becoming `formatPrice(price: { cents, currency })` loads fine and fails at run time. `--types` compares each name imported with the type its importer was built against.

### What a build records

`sail build --types` writes each TypeScript app's declarations next to its code, and the declarations of the apps it imports as its build saw them:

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

"Built against" is the provider's source in the workspace at the moment the importer was built: the declarations [type generation](./type-generation) writes, generated during the build for the apps built and the TypeScript apps they import (built now or not). The files are named by their content and listed in the manifest's `files`, so every release keeps its own, `sail link --prune` keeps them while a release lists them, and `sail serve` sends them as immutable. They are never imported by a page. The cost is a type generation of those apps: about 0.1 s for one app and 0.5 s for the playground's six TypeScript apps, which is why it is opt-in. See [Building](./building#declarations-types).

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

It writes the declarations into a temp dir, with a file per provider that assigns each name (`declare const now: (typeof Now)['formatPrice']` then `const c: (typeof Against)['formatPrice'] = now`), runs the workspace's own TypeScript on it once (`tsc -p … --pretty false`, no output: tsgo for TypeScript 7, about 0.1 s), and maps each error back to its pair and name. Packages the declarations import (`vue`, `pinia`) resolve from the provider's folder in the workspace (its nearest `node_modules`). A workspace without TypeScript fails with a message; an error TypeScript reports outside the statements asked (a declaration file that does not parse) fails the check, naming `sail build --types` again.

What it cannot compare is a warning (`skipped` in `--json`), never a failure:

- a version with no `types` in its manifest: a JavaScript app, or a build without `--types`
- an importer built without the provider's declarations (the provider is JavaScript, or its declarations failed)
- a name not in one side's declarations (a JavaScript re-export, say)

`--json` adds `types` to the report:

| Field        | Meaning                                                                                                                                             |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `typescript` | The version that compared them                                                                                                                      |
| `checked`    | Importer and provider versions compared                                                                                                             |
| `names`      | Names compared                                                                                                                                      |
| `problems`   | `{ consumer, consumerVersion, consumerOrigin, provider, providerVersion, providerOrigin, name, props?, message }`: `message` is TypeScript's, whole |
| `skipped`    | `{ app, version, origin, reason, provider?, name? }`, `reason` being `no-declarations`, `not-built-against` or `not-declared`                       |

With `--against` a URL, the declarations are fetched from `{url}/{app}/{file}` as the manifest names them (the release index gives each release's).

### Lighthouse Types

Apps type [Lighthouse](./lighthouse#types) slices and events with `declare global { interface MarinerState { … } interface MarinerEvents { … } }`, which the declarations carry. For each slice or event two apps' versions both declare (the pairs above), `--types` checks that each declaration is assignable to the other: app1's `cart: { items: string[] }` and app2's `cart: { items: number[] }` fail, naming both apps and the key:

```text
Error: app2 and app1 declare the Lighthouse slice "cart" (MarinerState) with types not assignable to each other:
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
- With `--types`, a type in the declarations that comes from a third app (`navigator:*` inside a provider's declarations) is `any`: only the provider's own types are compared. Method parameters are compared bivariantly, as TypeScript does (`strictFunctionTypes` covers function properties, not methods), so a method whose parameter narrowed passes. Props are compared as declared, not as the importer passes them
- "Built against" is the workspace at build time: an importer built in a checkout with another version of the provider's source records that version
- Two releases only an override runs are never compared with each other, even with `--all-releases`; two deployed versions neither
- With a URL, `--against` sees the deployed live apps only, unless the server answers its release index (`sail serve --release-index`); against a dist dir it sees the live versions, the canaries and (`--all-releases`) the releases
