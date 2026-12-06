# Checking Imports Across Apps

Apps import from each other by URL: `import { useCounter } from 'navigator:shared'` loads `/shared/navigator.js` in the browser, whichever build of `shared` is deployed there. When a deploy of `shared` drops `useCounter`, every app importing it fails to load (`The requested module '/shared/navigator.js' does not provide an export named 'useCounter'`), although nothing about those apps changed. [Type generation](./type-generation) catches it in an editor that has every app; separate builds and deploys need a check of what is built. That is `sail check`.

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
```

```text
Checking dist
Error: app1 imports useCounter from navigator:shared, which shared does not export
Warning: app2 imports navigator:lazy, which is not here (--against <url> checks a deployed one)
1 import not exported (3 pairs checked). Export the names again, or build and deploy the importing apps without them first; then run sail check again
```

(In a terminal, the same lines in the CLI's frame.)

It compares each app's `imports` with the `exports` of every app it imports from, for every version a page may run: the live one and, while one runs, its [canary](./releases#canary) (from the release's record). The exit code is `1` when an import is not exported. These are warnings, not failures:

- An app imports an app the dist dir does not have (a build of some apps): `--against` brings the deployed one
- A manifest records no imports: a build from before Mariner recorded them. Build the app again

## Against What Is Deployed

A build of some apps checks them against the apps already deployed with `--against`, a dist dir or the URL the apps are served from:

```bash
sail build -n shared
sail check --against https://mfe.example.com
sail check --against ../production/dist
```

From a URL it reads `{url}/{app}/mariner-manifest.json` for the apps the dist dir has, the apps they import, and the apps the deployed import map lists (`importmap.json`, else `importmap.js`); an app without a manifest there is not deployed. A dist dir gives its live apps and their canaries.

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

| Field        | Meaning                                                                                                                   |
| ------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `ok`         | No problem                                                                                                                |
| `apps`       | The versions compared: `{ app, version, origin }`, `version` being `live` or `canary {id}`, `origin` `dist` or `deployed` |
| `checked`    | How many importer and provider versions were compared                                                                     |
| `problems`   | `{ consumer, consumerVersion, consumerOrigin, provider, providerVersion, providerOrigin, missing }`                       |
| `unknown`    | Apps imported that are not there: `{ consumer, version, provider }`                                                       |
| `unrecorded` | Versions whose manifest records no imports                                                                                |

## In `sail build` and `sail doctor`

`sail build` runs the same comparison on its dist dir after the link step. An app it built that no longer exports a name another app of the dir imports gets a `breaking-export` warning, and so does an app it built that imports a name another app does not export:

```text
▲ no longer exports gone, which app1 imports (sail check)
```

(under `shared`'s row; in `--json`, `{ "code": "breaking-export", "message": "…" }` in its `warnings`)

It is a warning: the build still succeeds, since the importing app may be rebuilt next. `sail doctor`'s `exports` check (in its Build group) does the same for the dist dir it looks at.

## Limits

- Names only: a name that is still exported with another type or meaning is not caught. That is what [type generation](./type-generation) is for
- `*` imports (a namespace, `export *`, `import()`) check no name
- Releases served only by an [override](./releases#overrides) are not checked: the live ones and the canaries are what pages get
- With a URL, `--against` sees the deployed live apps, not their canaries (`_releases/` is not served); against a dist dir it sees both
