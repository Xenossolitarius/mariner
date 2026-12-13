# Shared Dependencies

By default every app brings its own copy of what it uses. Two Vue apps on one page load Vue twice. That keeps them independent, and for small packages it is fine.

When the copies cost too much, or the apps must use the very same one, **share** the package: it is built once, and every app loads it from the same address.

<Diagram label="Bundled, the default: catalog and orders each contain a copy of Vue. Shared: both load one Vue from /_shared/vue@3.">
  <div class="m-fleets">
    <div class="m-group">
      <p class="title">Bundled (the default)</p>
      <div class="m-row">
        <Box kind="catalog" title="catalog"><Box note="Vue" /></Box>
        <Box kind="orders" title="orders"><Box note="Vue" /></Box>
      </div>
      <p class="note">Two copies. Each app picks its version</p>
    </div>
    <div class="m-group">
      <p class="title">Shared</p>
      <div class="m-row">
        <Box kind="catalog" title="catalog" />
        <Box kind="orders" title="orders" />
      </div>
      <Box kind="mariner" title="/_shared/vue@3" note="one copy for the page" />
    </div>
  </div>
</Diagram>

List the packages in the `mariner.config` of each app that shares them:

```ts
// mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'
import vue from '@vitejs/plugin-vue'

export default defineMarinerConfig({
  mariner: 'catalog',
  plugins: [vue()],
  shared: ['vue', 'pinia'],
})
```

Your code stays the same: `import { ref } from 'vue'` goes on working, in `sail dev` and in a build.

## Three Ways to Load a Dependency

| How          | Config                           | Who provides it                          | Use when                                             |
| ------------ | -------------------------------- | ---------------------------------------- | ---------------------------------------------------- |
| **Bundled**  | nothing (the default)            | Each app, inside its own code            | Apps must stay independent, or the package is small  |
| **Shared**   | `shared: ['vue']`                | Mariner builds it once into `/_shared/`  | Several apps use it, or they need the very same copy |
| **External** | `build.rolldownOptions.external` | Your page (its own import map or script) | The page already loads the package itself            |

You can mix them: one app can share `vue`, bundle `lodash-es` and leave `analytics` to the page.

Apps need the very same copy when something lives inside the package: a Pinia store, a Vue plugin, `provide` and `inject`, a React context.

## Share for Every App

Say it once for the whole workspace, in the [fleet config](./fleets#configure-the-whole-workspace):

```ts
// fleet.config.ts
import { defineFleetConfig } from 'mariner-fe'

export default defineFleetConfig({
  defaults: { shared: ['vue', 'pinia'] },
})
```

Each app can still decide for itself. An app that needs its own Vue leaves it out with `shared: { vue: false }`, and bundles it as before.

## Different Versions

Apps on Vue 3.4 and Vue 3.5 share one copy: the higher of the two. An app on Vue 2 gets a copy of its own. In other words, apps share when their versions are compatible by the usual rules (the same major version).

If an app's `package.json` does not accept the shared version, the build tells you:

```
warning: app2 accepts vue "~3.4.0", but the shared vue@3 is 3.5.47: install a version the range accepts for every app sharing it, or widen the range
```

The page still works, but that app runs on a version it was not built against.

## Deploying

The build writes shared packages into `_shared/`, next to the apps:

```
dist/
  _shared/vue@3/index-muxI2Ppv.js
  catalog/navigator.js
  orders/navigator.js
```

- Deploy `_shared/` together with the app directories. Apps load it by root-relative URL (`/_shared/...`, or `/{rootBase}/_shared/...` with `--rootBase`).
- Files with a hash in their name never change, so serve them with a long cache lifetime. Serve `navigator.js` with `no-cache`, and with `--import-map` the pointers `_shared/*/index.js` too. [`sail serve`](./serve-mode#caching) does both.
- When you deploy over an earlier version, keep the old hashed files for a while: a page that loaded an old `navigator.js` may still ask for them.

You can [roll a package back](#releases-of-shared-packages) as you can an app.

## Advanced

### Ranges

With `shared: ['vue']`, the range an app accepts comes from its `package.json` (`dependencies`, `devDependencies` or `peerDependencies`). You can also write it yourself:

```ts
shared: { vue: '^3.5.0', pinia: '^4.0.0' },
```

The range is recorded in the app's [`mariner-manifest.json`](./building#app-manifest) and [checked](#version-checks) after the build. Which copy the app loads depends on the **installed** version ([Compatibility Lines](#compatibility-lines)).

### What the Build Does

#### 1. App code imports a URL

When an app that shares `vue` is built, its imports of `vue` become imports of the package's URL on its compatibility line, which the [link step](#_4-the-link-step-pins-the-imports) then pins to the hashed module:

```js
// your code
import { ref } from 'vue'

// dist/app1/navigator.js, as built
import { ref } from '/_shared/vue@3/index.js'

// dist/app1/navigator.js, as linked
import { ref } from '/_shared/vue@3/index-muxI2Ppv.js'
```

Subpaths are shared too: `react/jsx-runtime` becomes `/_shared/react@19/jsx-runtime.js`. Only JavaScript is shared: CSS, JSON and asset subpaths of a package (`some-lib/style.css`) stay bundled.

#### 2. Each package is built once

After the apps are built, `sail build` builds every shared package once into `dist/{rootBase}/_shared/`, with every entry point any app imported:

```
dist/
  _shared/
    mariner-shared.json         # index of every package: what was built, for which apps, with integrity
    vue@3/
      index-muxI2Ppv.js         # the code (immutable)
      mariner-package.json      # this package's build: version, entries, files, integrity
    react@19/
      index-Cz47Malp.js
      jsx-runtime-D4gxufzx.js
  app1/
    navigator.js
```

Every module of `_shared/` is content-hashed: it never changes. With [`--import-map`](./import-maps), each entry also gets a stable **pointer** (`vue@3/index.js`: `export * from "./index-muxI2Ppv.js"`) that the code imports and the import map maps.

#### 3. Shared packages share each other

When a shared package imports another shared package (Pinia imports Vue, `react-dom` imports React), it imports it from `/_shared/` too, so there is still one Vue on the page. If a shared package needs a peer dependency that an app bundles instead (sharing `pinia` but bundling `vue`), the build warns: share both.

#### 4. The link step pins the imports

Last, `sail build` links the whole dist dir: every import of a shared package, in the apps, the shared fleets' chunks and the shared packages themselves, is rewritten to name the package's hashed module (`/_shared/vue@3/index-muxI2Ppv.js`). Pinia is linked to Vue before the apps are linked to Pinia, since linking changes Pinia's hash. A page loads no pointer on its way to Vue, and needs no import map. See [`navigator.js` and the Link Step](./building#navigator-js-and-the-link-step).

### Compatibility Lines

The URL names a **compatibility line**, not an exact version:

| Installed version | Line    | URL                         |
| ----------------- | ------- | --------------------------- |
| `3.5.47`          | `3`     | `/_shared/vue@3/index.js`   |
| `0.4.2`           | `0.4`   | `/_shared/lib@0.4/index.js` |
| `0.0.3`           | `0.0.3` | `/_shared/lib@0.0.3/...`    |

This matches how semver carets treat versions: from 1.0 on the major version decides, below 1.0 the minor version, below 0.1 the patch.

- Apps on Vue 3.4 and 3.5 both load `vue@3`. It is built from the highest version installed for those apps (3.5).
- An app on Vue 2 and an app on Vue 3 load `vue@2` and `vue@3`, side by side.
- Upgrading Vue from 3.5.1 to 3.5.2 keeps the line. The next `sail build` builds the new version (a new hash) and links every module of the dist dir to it, the apps built earlier included, without rebuilding them. With `--import-map`, it moves the pointer instead. The build of 3.5.1 stays a [release](#releases-of-shared-packages) of `vue@3`: `sail rollback vue@3` puts it back.

### Version Checks

Apps on one compatibility line share one build: the highest version installed for any of them. When an app's declared range does not accept that version, `sail build`, `sail link` and `sail map` warn:

```
warning: app2 accepts vue "~3.4.0", but the shared vue@3 is 3.5.47: install a version the range accepts for every app sharing it, or widen the range
```

The page still works, but `app2` runs a version it was not built against. Align the versions installed for the apps that share the package, or widen the range. Ranges that name no versions (`workspace:*`, `catalog:`, git and file URLs, dist-tags) are not checked.

### Building Some Apps

`sail build --navigator app1` rebuilds `_shared/` for every app in `dist/{rootBase}/`, not just `app1`: it reads which packages each app loads from their `mariner-manifest.json`. Each package is built from an app in your workspace that has it installed. If none has it (the apps that use it are not in the workspace), the build stops and names the apps to rebuild. Then it links the whole dist dir, so the apps it did not build import the rebuilt packages too.

#### Merging Separate Builds

When each app is built by its own job and the outputs are copied into one directory, each job's `_shared/mariner-shared.json` overwrites the previous one, but every package keeps its own `mariner-package.json`. Run [`sail link`](./building#sail-link) on the merged directory: it rebuilds the index from the package manifests, then links everything to the packages the directory now has. (With `--import-map` builds, run [`sail map`](./import-maps#sail-map) instead: it writes the import map.)

If two jobs build the same package line, the one copied last wins: its `mariner-package.json` (and pointer, with `--import-map`) replaces the other's, `sail link` points the other job's apps at it, and the [version check](#version-checks) names any app the winning version does not suit. Apps that go on one page should come from one linked directory: two builds of Vue on a page are two Vues.

### Releases of Shared Packages

Each build of a package's line that goes live is recorded as a [release](./releases#shared-packages) of it (`_releases/_shared/vue@3/{id}/`), as an app's builds are, and its modules stay in `_shared/vue@3/` under their hashed names:

```bash
sail releases _shared        # each package's releases: id, version, build time, the live one
sail rollback vue@3          # the build before this one, for every app (every module relinked to it)
sail promote vue@3 v1.4.0    # a release by id
```

A rollback of a package changes what every app on a page runs, at once, and lasts until the next `sail build`, which builds what is installed: pin the version (`pnpm add vue@3.5.1`) to stay on it. An app's rollback keeps the dir's packages, so the page keeps one copy of each; `sail rollback app1 <id> --with-shared` runs that release on the packages of its own build (a second copy for app1 alone), for an app that cannot run on the new ones. A package has no canary: a page loads one build of it.

### Dev Mode

`sail dev` uses the same paths, as full URLs on the dev server (`http://localhost:3000/_shared/vue@3/index.js`). So apps on a page share one copy while you develop too. The packages there are development builds.

- A package is built when it is first requested and kept in `node_modules/.mariner/shared/`.
- When an app imports a part of a package the build does not have yet (say `react/jsx-dev-runtime`), the package is rebuilt and open pages reload, as with Vite's own dependency optimizer.
- The entry points apps imported are remembered for the next session, which builds them at startup, so first requests do not wait.

Shared packages are kept out of Vite's dependency pre-bundling for the apps that share them.

### Lighthouse

One package is shared without being listed: the core of [Lighthouse](./lighthouse), `mariner-fe/lighthouse`. There must be one store per page, so every app that imports it loads it from `/{rootBase}/_shared/mariner-fe@{major}/lighthouse.js` (`mariner-fe@4/lighthouse-[hash].js` once linked). It is built once for the directory from the workspace's installed `mariner-fe`, as any shared package:

- It is in the manifest's `shared` (`mariner-fe@4`), pinned by the link step, recorded in releases and kept by `sail link --prune`. With `--import-map` it has a pointer and a map entry.
- Only that entry is shared. The bindings for your framework and the rest of `mariner-fe` stay in each app's bundle. An app that does not import the core loads nothing.
- Listing `mariner-fe` in `shared` changes nothing (the build warns).
- Every `importmap.js` also maps the name `mariner-fe/lighthouse` to it, for [host pages](./lighthouse#on-the-host-page).
- `sail dev` serves a development build of it (values frozen, a refused write thrown), `sail build` a production one.

The core of [Helm](./helm), `mariner-fe/helm`, is shared the same way: `/{rootBase}/_shared/mariner-fe@{major}/helm.js`. It is in the same build as Lighthouse's core, which it imports, so a page loads Lighthouse's code once whether its apps use one, the other or both. The bindings and the histories (`mariner-fe/helm/vue-router`, `/react-router`) stay in each app's bundle, with the app's own router. Every `importmap.js` maps `mariner-fe/helm` too, for [host pages](./helm#on-the-host-page).

### CommonJS Packages

Packages published as CommonJS (React, for example) work too. Mariner builds an ES module for them that exposes the package's named exports as well as `default`, so both `import React from 'react'` and `import { useState } from 'react'` work in every app.
