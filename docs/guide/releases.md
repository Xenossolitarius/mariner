# Releases, Rollback and Canary

Every `sail build` records a **release** of each app it builds: the app's code at that build, kept in the dist dir next to the code that is live; and of each [shared package](#shared-packages) it builds anew. With the history in place, an app (or a shared package) goes back to an earlier build in one command (`sail rollback`), a build can go live for a share of users first (a canary), a tester can load one build of one app against everything else in production (an override, when you turn them on), and `sail link --prune` can clean old files without breaking a page that still runs them. The choice is made by `sail serve`, the [Nitro module](./nitro), or the same handler [at the edge](#at-the-edge) in front of a static host.

```bash
sail build --all --release v1.4.0   # records v1.4.0 of each app; it is live
sail build -n app1 --release v1.4.1 # records v1.4.1 of app1; it is live
sail releases app1                  # app1's releases, the live one marked
sail rollback app1                  # app1 goes back to v1.4.0
sail promote app1 v1.4.1 --canary 10  # 10% of users get v1.4.1 (sail serve)
sail rollback vue@3                 # every app goes back to the build of Vue before this one
```

## What a Release Is

A release is one app's code from one build: its entry module, the chunks and assets its manifest lists, and the manifest itself. Its **id** is `--release <id>` (`SAIL_RELEASE`: a git sha, `pr-123`, `v1.4.0`), or by default the build's time and a hash of the code, such as `20261206-101500-3fa94c1e`. An id is letters, digits, `.`, `_` and `-` (at most 64, starting with a letter or digit).

Recording is **on by default**, for three reasons. A rollback needs the history from before the build that went wrong, so it cannot be turned on afterwards. A prune that is safe needs to know what each kept build still loads. And it is small: per app and build, a JSON record and one module (the app's entry, which a linked build already has as `navigator.js`). Content-hashed files were always meant to stay: `sail serve` sends them as `immutable`. `sail build --no-release` records nothing.

A build whose output is the same as the live release (the same entry module and files) records no new release unless `--release` names one.

## Where It Is Kept

In the dist dir, as files of each app, plus an index rebuilt from them, the way `_shared/` works. Deploys that merge each app's CI output into one bucket never overwrite another app's files:

```
dist/{rootBase}/
  importmap.js                        # linked: the names-only map (see below); --import-map: the full map
  _releases/
    mariner-releases.json             # the index: every app's releases, the live one, a canary
    app1/
      canary.json                     # a canary (sail promote --canary): { "release": "v1.4.1", "share": 10 }
      v1.4.0/release.json             # the record: id, time, the manifest as built
      v1.4.1/release.json
      v1.4.1/cargo.mjs                # runtime and inline cargo: the release's cargo
    _shared/
      vue@3/v1.4.0/release.json       # a build of a shared package: its manifest as built and linked
  app1/
    navigator.js                      # the live release's code (or, --import-map, its pointer)
    navigator-3fa94c1e.js             # each release's entry module, content-hashed
    mariner-manifest.json             # "release": { "id": "v1.4.1" }: which release is live
```

Each release's entry module is in its app's dir under a content-hashed name: in a linked build a copy of `navigator.js` as built, with `--import-map` the hashed module the pointer names. Its relative imports resolve as `navigator.js`'s do, so any release loads from a plain static server by its own URL. The live release is the one `{app}/mariner-manifest.json` names (`release.id`): a build makes its release live, and `sail rollback`/`sail promote` change it.

`sail link` reads the records of a merged dir, links every release with the rest of it (in a linked dir, a release's imports of shared packages name the modules the dir has now, so a page runs one copy of Vue whichever releases it loads), and writes the index and `importmap.js` again.

Builds no longer delete content-hashed files a page may have loaded: an app's dir, `_shared/` and the link step keep what earlier builds wrote, because a page or a release may still load it (a module the link step renames that the same build wrote, and so never served, goes at once). [`sail link --prune`](#pruning) deletes what nothing needs any more.

## Rollback and Promote

```bash
sail rollback app1            # the release live before this one
sail rollback app1 v1.3.2     # a release by id
sail promote app1 v1.4.1      # make a release live
```

Both rewrite the app's own files from the release: `navigator.js` (linked: the release's code; `--import-map`: a pointer to its entry module, then the import map is written again), `mariner-manifest.json`, and the `cargo.mjs` of a release with `runtime` or `inline` cargo. Nothing else changes and nothing is rebuilt, so rollback works on a dir served by any static host: run it where the files are (or on a copy, then upload the app's dir and `_releases/`).

They refuse, and change nothing, when a file the release needs is not in the dir (its entry, a chunk or asset its manifest lists, a shared module it imports), naming the files. Both also stop the app's canary, and so does a build that goes live.

"Previous" is the release that went live before the live one, so `sail rollback app1` twice goes back two releases; a release built with `--no-promote` that never went live is skipped.

`sail releases [app]` lists them (`--json` for scripts): id, build time, whether it is live or a canary, and whether its files are all there; the shared packages' releases come after the apps' (`sail releases _shared` lists only those, `sail releases vue@3` one package's).

A rollback puts the app's code back, on the shared packages the dir has now: a linked dir links every release to them, so a page runs one copy of Vue (and one Pinia store) whichever releases of which apps it loads. When the release must run with the packages it was built with (it broke on the new Vue, say), see [`--with-shared`](#an-app-with-the-packages-of-its-build).

## Building Without Going Live

`sail build --release pr-123 --no-promote` records the release and leaves the live one as it was: `navigator.js` and the manifest stay the live release's (in a dir without one, the build leaves them out, so copying the output into the live bucket changes nothing a page loads). Testers then load it with an [override](#overrides), or ops start a canary with `sail promote`.

## Canary

```bash
sail promote app1 v1.4.1 --canary 10   # 10% of users get v1.4.1
sail promote app1 v1.4.1 --canary 50   # more
sail promote app1 v1.4.1               # everyone: v1.4.1 is live, the canary ends
sail rollback app1                     # or stop: the canary ends, the live release stays
```

`sail rollback app1` without an id while a canary runs only stops the canary: the live release stays (a second `sail rollback app1` then goes back a release). With an id it puts that release live, and the canary stops too.

A canary is a file per app, `_releases/{app}/canary.json`, that [`sail serve`](./serve-mode) reads again on its own (within a second): ops change or stop it without a restart, every serve instance reading the same dir agrees, and a merged deploy never overwrites another app's canary. `--canary 0` stops it. (The [Nitro module](./nitro) bundles the dir into its server build: there a canary change needs a new `nitro build`, or the module's `canary` option.)

`sail serve` puts each user in a bucket from 0 to 99.99 per app, from a random `mariner_seed` cookie it sets on the first response that decides (30 days), and gives the canary to the users whose bucket is under the share: a user stays on one side across page loads, and raising the share keeps the users who already had the canary. A user without the cookie (a request that cannot carry cookies, see below) gets a side per page load.

## Overrides

An override is a tester forcing one release of one app, such as a PR build against everything else in production. Overrides are **off by default**: a link that puts whoever opens it on any release the dir keeps is a choice to make, not a default. Turn them on where testers work:

```bash
sail serve --overrides               # the header, the cookie and the endpoint, and ?mariner= in the map it answers
sail build --all --overrides         # the built importmap.js takes ?mariner= (static hosts)
```

Without them, `sail serve` ignores the `Mariner-Release` header and the `mariner_release` cookie, answers `404` at the endpoint, and the import map it answers carries no release list; a built `importmap.js` carries none either and never reads `?mariner=`. A canary works either way.

The host page belongs to your backend, which `sail serve` never sees, so there are three ways:

| Way                          | How                                                                                                                                                 | Works                                                                              |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `?mariner=app1@pr-123`       | On the host page's own URL; `importmap.js` reads it from `location.search` and keeps it for the tab (`sessionStorage`). `?mariner=` clears it       | Any host, static ones too: needs `importmap.js` on the page                        |
| The override endpoint        | Open `/{rootBase}/_mariner/override?app1=pr-123&return=<page>`: `sail serve` sets a cookie (`mariner_release`, for the browser session) and returns | `sail serve`; the cookie must reach it (see [Cookies](#cookies-and-other-origins)) |
| The `Mariner-Release` header | `Mariner-Release: app1@pr-123, app2@v1.4.0` on the requests, for test tools (Playwright's `extraHTTPHeaders`)                                       | `sail serve`                                                                       |

`app1@current` (or `?app1=current` on the endpoint) drops the override of app1, `?clear` drops all. The endpoint answers a page that lists what is overridden; it redirects to `return` only when `return` is on the origin the tester came from (its `Referer`) or on `sail serve`'s own, so it never redirects elsewhere. An override changes only the browser it is made in, and only to a release in the dir.

### Which Maps Take Overrides

`sail build --overrides` writes `importmap.js` with the releases `?mariner=` picks from, and a line saying so (`// mariner-overrides: on`). The dir keeps that choice: `sail link`, `sail map`, `sail rollback`, `sail promote` and `sail link --prune` write the map again as it was, and `sail link --overrides` / `--no-overrides` (or `sail map --overrides` / `--no-overrides`) change it. `sail doctor` says when a dir's map takes overrides. `sail serve` answers its own map per request, by its own `--overrides`, whatever the file says.

### Signed Overrides

With `SAIL_OVERRIDE_SECRET` set, `sail serve --overrides` takes only overrides **signed** with it, and each signature expires. Mint one where the secret is (CI, a deploy bot):

```bash
SAIL_OVERRIDE_SECRET=… sail releases sign app1 pr-123             # good for 24 hours
SAIL_OVERRIDE_SECRET=… sail releases sign app1 pr-123 --expires 2h --json
```

It prints the value (`app1@pr-123.1767225600.Q2xhdWRl…`: the release, until when it is good, and an HMAC-SHA256 of the app, the release and the time), the `Mariner-Release` header with it, and the endpoint link (`/{rootBase}/_mariner/override?app1=pr-123.1767225600.…`) to open in the browser. The header, the cookie (which keeps the signed value, checked again on every request) and the endpoint then take that value, and nothing else: an unsigned `pr-123`, another secret's signature, another app's or release's, or an expired one is ignored (the endpoint answers `404` saying so). `app1@current` and `?clear` need no signature.

Only a server can check a signature: a static `importmap.js` cannot keep a secret. So with a secret the map `sail serve` answers carries no release list (`?mariner=` does nothing), and a built map should not take overrides (`sail build` without `--overrides`) where signed ones are the rule. `sail serve` warns when the secret is set without `--overrides`.

### How a Choice Is Applied

Within one page a module URL loads once, so whatever a page got for an app, it keeps until the next load: every import of `app1/navigator.js` on the page, cross-app imports included, is the same module.

- **The import map**, in both kinds of build. `sail serve` answers `importmap.js` and `importmap.json` per request: the map points `navigator:app1` and the stable URL `{dir}/app1/navigator.js` at the chosen release's entry module (`app1/navigator-3fa94c1e.js`), so every import of app1 on the page, another app's included, loads that release, by an immutable URL. It names the live release that way too when that is the choice: a module script of another origin fetches without cookies, so a request for the stable `navigator.js` would be decided again, without the browser's seed. With `--import-map` the map also gives the release's integrity (and, for pages of another origin, the build needs `--public-url`, as any `--import-map` map does). This is the cleaner way: one small classic script decides, and the modules it names are cached for good.
- **`navigator.js` itself**, for pages without the map. `sail serve` answers `app1/navigator.js` with the chosen release's code (linked) or a pointer to its entry (`--import-map`).
- **`cargo-data.js`** (`runtime` cargo) runs the chosen release's cargo when the request carries the choice; otherwise the live release's.
- **An `inline` cargo app** has no immutable entry a map could name: `sail serve` answers its `navigator.js` with the chosen release's code and that release's cargo data, per request. The map names `navigator.js` for it with the choice in the URL (`navigator.js?mariner_seed=…` for a canary's side, `navigator.js?mariner=app1@pr-123` for an override, checked as the header and cookie are, and only with `--overrides`), as a module script of another origin sends no cookies. `?mariner=app1@pr-123` on the page does the same. A page without the map, loading `navigator.js` cross-origin without credentials, is assigned a side on each load.

Each of these responses is `Vary: Origin, Cookie, Mariner-Release`; the map, `navigator.js` and pointers are `Cache-Control: no-cache` with an `ETag` per content (a `304` when it did not change), and `cargo-data.js` and an inline app's `navigator.js` `no-store`, so a cache never gives one user's choice to another.

### Caches in Front

Keep these headers through whatever sits in front of `sail serve`: a CDN rule that gives `importmap.js`, `navigator.js` or `cargo-data.js` an edge TTL of its own (many CDNs key by URL alone, ignoring `Vary: Cookie`) hands one browser's release, its canary side or its override, to every other, and a rollback waits for the TTL. Hashed files are `immutable` already: that is where a CDN saves.

To run cargo less often, a cache in front may keep `cargo-data.js` (or an inline app's `navigator.js`) per choice: a [Nitro cache rule](./nitro#cache-rules-and-mariner-s-headers) that keys what the choice reads (with overrides, the `mariner_release` cookie and the `Mariner-Release` header; with a canary, the `mariner_seed` cookie; for an inline app also `?mariner=` and `?mariner_seed=`). Mariner then leaves `Cache-Control` to the rule; a rule that leaves one of them out gets `no-store` (and a warning), and a response that sets the seed cookie is never kept.

### Cookies and Other Origins

Host pages are often on another origin than the apps. What carries the cookie:

| Request                                                                | Cookies sent to `sail serve`                                                                                                                                                   |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `<script src=".../importmap.js">` (a classic script, no `crossorigin`) | Yes: same-site (`www.example.com` → `mfe.example.com`, or two ports of one host) with the default `SameSite=Lax`; cross-site only where the browser allows third-party cookies |
| A module script or `import()` from a page of another origin            | No: modules fetch with credentials `same-origin`                                                                                                                               |
| The same with `crossorigin="use-credentials"` on the module script     | Yes (same rules as above), for that script and everything it imports, dynamic `import()` included                                                                              |
| Same origin                                                            | Yes                                                                                                                                                                            |

So, on a page of another origin:

- **With `importmap.js`**, overrides and canaries work as they are (same-site), because the map decides. This is the setup to use.
- **Without the map**, `navigator.js` decides, and its request carries the cookie only with `crossorigin="use-credentials"`: put it on the module script that imports the app, or on the [island](./islands) runtime's script tag (`<script type="module" src=".../mariner-island.js" crossorigin="use-credentials">`): the navigators an island imports inherit it. Without it, the page gets the live release, and a canary picks a side per page load.
- **Cross-site** (another registrable domain), browsers that block third-party cookies (Safari, Firefox) never send them: use `?mariner=`, which needs no cookie.

`sail serve` answers credentialed requests: a request with an `Origin` gets that origin back in `Access-Control-Allow-Origin` with `Access-Control-Allow-Credentials: true` and `Vary: Origin` (never `*`, which a credentialed request refuses), and a preflight (the `Mariner-Release` header from another origin causes one) gets `GET, HEAD` and the headers it asks for allowed (and private network access when it asks: a public page loading from a server on the local network). Requests without an `Origin` keep `*`. The cookies are `HttpOnly`, `SameSite=Lax`, on `sail serve`'s own path (`/{rootBase}/`), and `Secure` behind a proxy that says HTTPS (`X-Forwarded-Proto: https`).

## The Names-Only Import Map

A linked build (the default) writes `importmap.js` too: a names-only map, `navigator:<app>` → `{app}/navigator.js`, with URLs built from the script's own `src`, no pointers and no integrity. `sail dev` serves the same URL, so one tag works in development and against every build:

```html
<script src="https://mfe.example.com/importmap.js"></script>
<script type="module">
  import { navigator } from 'navigator:app1'
  navigator.mount('#app1')
</script>
```

With `--overrides` it also carries each app's releases, for `?mariner=` overrides on any host (an `--import-map` build's full map the same). The two kinds are told apart by their first line: `sail link` replaces a full map left in a linked dir with the names-only one (`sail build` warns), `sail doctor` flags a full map in a linked dir, and `sail map` refuses a linked dir.

### The Release on the Page

Both maps note the release each app runs as `window.__MARINER__.releases` (`{ app1: 'v1.4.1' }`): the live one, the canary `sail serve` gave this user, or the release an override picked. The adapters' [performance measures](./navigators#performance-measures) and `mariner:error` events, and an island's events, carry it as `release`, so monitoring can compare a canary with live. A page that loads `navigator.js` without the map has no release to report.

## Shared Packages

A [shared package](./shared-dependencies) is one build per compatibility line (`_shared/vue@3/`) for every app of the dir, so its releases are the dir's, not an app's. A build (or `sail link`) that leaves a package with other files than its live release records a release of it, `_releases/_shared/vue@3/{id}/release.json`: its manifest as built and linked, with the build's `--release` id or the time and a hash of its entries. A build of the package as an earlier release was (the same entries and files) makes that release live again under its id. The package's `mariner-package.json` names its live release, as an app's manifest does. Its modules are content-hashed, so earlier builds stay in `_shared/vue@3/` until `sail link --prune`.

```bash
sail releases _shared              # every shared package's releases
sail rollback vue@3                # the build of vue@3 live before this one, for every app
sail rollback vue@3 v1.4.0         # a release by id
sail promote vue@3 v1.5.0          # make one live again
```

A rollback of a package puts its manifest back and links the dir: every app, every release and the other shared packages import that build's modules from then on (renamed where their bytes change; a module a page loaded stays until a prune). The pointers of an `--import-map` dir name its entries again. It refuses, and changes nothing, when a file of that build is gone. A shared package has no canary (`sail promote vue@3 <id> --canary` is refused): the apps on a page load one build of it, pinned in their code, so a share of users cannot get another without a build of every app per side.

The next `sail build` builds the package again from what is installed: a rollback of a package lasts until then. To stay on the earlier version, install it (`pnpm add vue@3.5.12`); its build is the earlier release again, under its id.

### An App With the Packages of Its Build

Each app release also notes, as built, the shared modules it pinned and the shared releases those are (`own` in its record). `sail rollback app1 v1.4.0 --with-shared` (or `sail promote … --with-shared`) puts that build back as it ran: the app's own modules pinned to the shared packages of its build, the other apps unchanged.

```bash
sail rollback app1 v1.4.0 --with-shared   # app1 runs on the Vue it was built with
sail promote app1 v1.4.0                  # back on the dir's Vue
```

It is not the default, because the page then has two builds of each package app1 pinned differently: two copies of Vue, and a Pinia store or a context that another app shares is not shared with app1 any more. It is for an app that cannot run on the new packages, until it is fixed. The app's manifest says so (`ownPins`): `sail link` leaves its modules as they are, `sail doctor` warns while it lasts, `sail serve` runs that build, a `--no-promote` build keeps it, and the next build of the app (or `sail promote` without `--with-shared`) links it to the dir's packages again. A release without shared imports, or one loading them by pointer (`--import-map`), has nothing to put back: `--with-shared` refuses it, and refuses `--canary` (a canary runs on the packages the dir has).

`sail link --prune` keeps, per package, the live release, the last `--keep` and those within `--grace`, and every shared release a kept app release pins as built, with their files.

## At the Edge

The handler that makes the choice (`sail serve`'s) can run in front of the static host the dist dir is uploaded to: [`createMarinerHandler({ origin })`](../api/server#createmarinerhandler) reads the dir over fetch (a bucket, a CDN, any static server), on Workers, Deno, Bun or Node, and the [Nitro module](./nitro)'s `origin` option does the same in a Nitro server. Canaries, overrides, rollbacks and promotes then work against a static deploy: `sail rollback` runs where the dir is (or on a copy, then upload `{app}/`, `_shared/` and `_releases/`), and the edge sees it within its TTL.

```ts
// A Worker in front of the bucket the dist dir is uploaded to
import { createMarinerHandler } from 'mariner-fe/server'

const handler = createMarinerHandler({
  origin: 'https://static.example.com/mfe/', // what sail build wrote to dist/mfe/, uploaded as it is
  rootBase: 'mfe',
})

export default { fetch: (request: Request) => handler(request) }
```

What it reads, and how often: every file once when first asked for. The content-hashed ones the records name are kept (32 MiB by default, the least recently used going first); the rest (manifests, records, `canary.json`, `navigator.js`, the maps) are asked again with `If-None-Match` after `ttl` (1 s by default), so a rollback on the origin shows within a second or two. While the origin cannot be reached, or answers `5xx`, what it has is used. A static host lists no directories: the apps and releases are found from `_releases/mariner-releases.json` (which every build and `sail link` write), the maps and `mariner-island.json`; a dir without them gives the apps in `apps`.

Security, with a remote origin:

- **Code is never read from the origin.** A `cargo.mjs` there is ignored: the handler would run code a static host serves. Runtime and inline cargo run from the cargo modules the server has (`cargo`, which the Nitro module bundles from a local copy of the dir); without them the data is `null`, `cargo-data.js` and an inline `navigator.js` say so with `no-store`, and the handler warns once per app. Apps with `build` cargo need nothing.
- **`_releases/` and `cargo.mjs` are public on a static host.** The handler answers them `404`, but the origin itself serves what was uploaded: release ids, build times and the manifests are readable by anyone who guesses the URL, and so is a `cargo.mjs`, which is server code. Don't upload `cargo.mjs` files (`{app}/cargo.mjs`, `_releases/{app}/{id}/cargo.mjs`; `cargo.js` in a dir an earlier mariner-fe built) to a public origin: keep them where the server is built. If the history must not be public, make the origin private and give the handler its credentials (`headers`: an `Authorization`, a function for a token that rotates; a refused file counts as missing and is said once).
- **Overrides** at the edge are as on `sail serve`: off by default, signed with `overrideSecret`.

## What Works Where

|                                          | Canary                                | Overrides                                 | Rollback / promote                | Runtime / inline cargo               |
| ---------------------------------------- | ------------------------------------- | ----------------------------------------- | --------------------------------- | ------------------------------------ |
| Static host, linked build                | No (needs a server)                   | `?mariner=` with `sail build --overrides` | Yes: rewrites the app's files     | `null` (build cargo works)           |
| Static host, `--import-map`              | No                                    | `?mariner=` with `--overrides`            | Yes, the map written again        | `null`                               |
| `sail serve` (either kind)               | Yes                                   | Header, cookie, endpoint, `?mariner=`     | Yes, within a second              | Yes, per request                     |
| Nitro module                             | Yes (`canary` option, or a new build) | Yes                                       | A new `nitro build` (or `origin`) | Yes, bundled                         |
| Edge, `createMarinerHandler({ origin })` | Yes                                   | Yes                                       | Yes, within `ttl`                 | From the server's cargo modules only |

An `inline` cargo app is a choice per request in every served mode: its `navigator.js` is answered with the data of the release the request runs, and each release's copy (`navigator-[hash].js`) with its own release's data when the request may run it (an override, the live one, the canary's), else `null` (`no-store`); a static host serves them with `null`. An [island page without `importmap.js`](./islands#release-choice-without-a-map) asks the server for its choice; on a static host it loads each app's `navigator.js`.

## Pruning

```bash
sail link --prune --dry-run              # what it would delete
sail link --prune                        # delete it
sail link --prune --keep 10 --grace 14d  # keep more
```

`sail link --prune` links the dir (as `sail link` does), then deletes what Mariner wrote that nothing kept needs:

- **Releases kept**, per app: the live one, a canary, the last `--keep` (default 5) by build time, and any built or live within `--grace` (default `7d`; `12h`, `30m` and `0` work too). Per shared package the same (no canary), and every release of it a kept app release pins as built (`pinned`, for `--with-shared`).
- **Files kept**: what a kept release or a live app needs (its entry, the chunks and assets its manifest lists, and every module of the dir they import, shared packages included), the shared packages' current files, and any file younger than the grace period. A file stops being needed when a build, link or rollback stops listing it, and Mariner then marks it with that time, so a browser still running the code it belonged to keeps loading it for the grace period.
- **Deleted**: the other content-hashed modules (`name-[hash].js`, with their sourcemaps) of the app dirs and of a shared fleet's `chunks/`, the files a manifest or a record listed that nothing kept needs (assets too), the other files of `_shared/` (and package dirs left empty), the record dirs of releases not kept (shared ones too), and the [island runtime](./islands#the-stable-name-or-the-hashed-one)'s earlier `mariner-island-[hash].js` copies (and their sourcemaps; the one `mariner-island.json` names stays). A release whose files are still within the grace period keeps its record until a later prune takes both.
- **Never touched**: anything Mariner did not write: host pages, `index.html`, static assets, a `mariner.host.html`, files with names that are not content-hashed (`public/` files), `.vite/`, `importmap.*`, `mariner-island.js` and `mariner-island.json`, `mariner-overlay.js`, and every directory that is not an app's, `_shared/`, `chunks/` or `_releases/`.

It prints every file and release it deletes; `--dry-run` deletes nothing, and `--json` prints the plan as JSON.

## Limits

- Rolling back an app goes back to its code, on the shared packages the dir has now (one copy per page); `--with-shared` is the exception, for linked builds only. A rollback of a shared package lasts until the next build of it, which builds what is installed. An import that only releases have, of a package the dir no longer has, stays as it is (the link step does not report it: `sail releases` and `sail doctor` say what a release lacks, and `sail rollback` refuses it).
- Shared packages have no canary and no overrides: a page loads one build of each.
- `.vite/manifest.json` and `public/` files are not part of a release: they describe the last build.
- Releases are in the dist dir. A deploy that deletes what its CI job did not output (`aws s3 sync --delete`, `rsync --delete`) deletes the history too: deploy by adding files, run `sail link` on the result, and let `sail link --prune` delete.
- Until `sail link` runs on a merged dir, its index and `importmap.js` list only the apps of the last job copied in.
- Overrides are for testing. Turned on without a secret, nothing checks who makes one: a link can put whoever opens it on any release the dir keeps (`?mariner=` for that tab, the endpoint for that browser's session), an old release or a PR build included. Leave them off in production (the default), sign them (`SAIL_OVERRIDE_SECRET`), or keep builds you would not run in production out of a production dir (`--no-promote` builds of PRs in a staging dir, `sail link --prune` for old releases). A signed value works until it expires for whoever has it: keep `--expires` short.
- An override can run any release the dir keeps next to the live apps, so a release whose imports (or, with `--types`, types) no longer match is reachable: `sail check --all-releases` compares every kept release with the live apps and canaries (two releases with each other only when a page overrides both, which it does not compare). Against a server, it sees the releases only through its release index (`sail serve --release-index`).
- The canary's stickiness rests on the `mariner_seed` cookie: a browser that refuses cookies, or a request that cannot carry them (above), gets a side per page load. Bots and API clients without cookies see the canary at its share.
- `sail serve` reads the releases again at most once a second: a rollback, a promote or a canary change shows within a second, on every instance that serves the dir. A handler over an origin adds its `ttl`.
- An island page without `importmap.js` makes one request (`_mariner/choice`) before its first navigator; a cross-app import of `navigator.js` from that page's apps is decided again, without the cookie (as any import of another origin is): use the map where apps import each other and a canary or override matters.
