# sail releases, rollback, promote, link and map

These commands work on a directory that `sail build` has written. They say which version of each app is live, put an earlier one back, and join builds that were made apart. Nothing is built again, so they work on the files of any static host.

```bash
sail releases app1                    # what there is to go back to
sail rollback app1                    # back to the release before
sail promote app1 v1.4.1 --canary 10  # 10% of users get v1.4.1
sail link --prune                     # link merged builds, tidy up
```

A **release** is one app's code from one build. Every build records one. [Releases, Rollback and Canary](../../guide/releases) is the guide.

All of these commands take `--rootBase` and `--dist` ([common options](./#common-options)), which say where the build is.

## sail releases

Lists the releases of the built apps, newest first. Each has its id and the time it was built, and says when it is live, a canary, never live yet, or lacks files. The [shared packages'](../../guide/releases#shared-packages) releases come after the apps'.

```bash
sail releases [app] [options]

sail releases          # every app's, and the shared packages'
sail releases app1     # one app's
sail releases _shared  # the shared packages' only
sail releases vue@3    # one package's
```

| Option   | What it does                                                                                                                                                  |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--json` | The list as JSON on stdout: `apps` and `shared`, with the files that releases lack in `missing` (`app@id` → files) and `sharedMissing` (package → id → files) |

It exits with code 1 when there is no app or package of that name, or no release in the directory. With `--json`, a directory without releases is an empty list and exit code 0.

## sail rollback

Puts an earlier release of an app back.

```bash
sail rollback <app> [id] [options]

sail rollback app1         # the release live before this one
sail rollback app1 v1.3.2  # a release by its id
```

| Option          | What it does                                                                                                                                                                                                  |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--with-shared` | Put the app back with the shared packages of its own build, not the ones the directory has now ([why that is not the default](../../guide/releases#an-app-with-the-packages-of-its-build)). Not for a package |

Without an id:

- **While a canary runs**, only the canary stops. The live release stays
- **Otherwise** the release that was live before goes back. One that was never live is skipped

It writes the app's `navigator.js` and `mariner-manifest.json` again (and `cargo.mjs`, for `runtime` and `inline` cargo), then the import map and the list of releases. A canary stops.

It exits with code 1 and changes nothing when there is no release before, or when a file the release needs is not in the directory. The message names the files.

To put a shared package back for every app, see [A Shared Package](#a-shared-package).

## sail promote

Makes a release live, or gives it to some of your users first.

```bash
sail promote <app> <id> [options]

sail promote app1 v1.4.1              # live for everyone
sail promote app1 v1.4.1 --canary 10  # for 10% of users
sail promote app1 v1.4.1 --canary 0   # stop the canary
```

| Option               | What it does                                                                                                     |
| -------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `--canary <percent>` | Give the release to this share of users only, from 0 to 100. It needs [`sail serve`](./serve). Not for a package |
| `--with-shared`      | As `sail rollback --with-shared`. Not with `--canary`                                                            |

Without `--canary` it does the same as `sail rollback <app> <id>`. With it, it writes `_releases/{app}/canary.json`, and `sail serve` follows within a second. It refuses a canary of the live release, and of a release whose files are not all there. See [Canary](../../guide/releases#canary).

## sail releases sign

Signs an [override](../../guide/releases#signed-overrides), which lets one tester load one release. It is for a server started with `sail serve --overrides` and a secret, `SAIL_OVERRIDE_SECRET`.

```bash
sail releases sign <app> <id> [options]

export SAIL_OVERRIDE_SECRET=…
sail releases sign app1 pr-123
sail releases sign app1 pr-123 --expires 2h --json
```

| Option                 | What it does                                                   | Default |
| ---------------------- | -------------------------------------------------------------- | ------- |
| `--expires <duration>` | How long it is good for: `30m`, `12h`, `7d`. At least a minute | `24h`   |
| `--json`               | `{ app, id, expires, value, header, endpoint }` on stdout      | off     |

It prints the signed value (`app1@pr-123.<expires>.<signature>`), the `Mariner-Release` header that carries it, and a link to open in the browser. `--rootBase` is the server's, for the link. It warns when the directory has no such release, and exits with code 1 without `SAIL_OVERRIDE_SECRET`.

## sail link

Links a directory that was put together from separate builds. Use it when each app is built by its own job and the outputs are copied into one place: the apps then import the shared packages that place has now.

```bash
sail link [options]

sail link                       # dist/
sail link --prune --dry-run     # what would be deleted
sail link --prune               # link, then delete it
```

`sail build` does this itself at the end, so a directory from one build needs no `sail link`. In a directory that is linked already it changes nothing, and says so (`nothing to change`).

| Option                          | What it does                                                                                                                 | Default       |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------- |
| `--prune`                       | Then [delete](#prune) old releases, and the files only they need                                                             | off           |
| `--keep <n>`                    | With `--prune`: how many releases to keep per app, newest first                                                              | `5`           |
| `--grace <duration>`            | With `--prune`: keep what was built, live or needed within this long (`12h`, `30m`, `0`)                                     | `7d`          |
| `--dry-run`                     | With `--prune`: list what it would delete, and change nothing (it does not link either)                                      | off           |
| `--json`                        | With `--prune`: print the plan as JSON on stdout                                                                             | off           |
| `--overrides`, `--no-overrides` | Whether `importmap.js` takes `?mariner=` [overrides](../../guide/releases#overrides)                                         | as it did     |
| `--overlay`, `--no-overlay`     | Whether pages can open [the overlay](../../guide/building#the-overlay-on-a-build). It writes or removes `mariner-overlay.js` | as they could |

The options for `--prune` exit with code 1 without it.

It also exits with code 1, and writes nothing, when:

- an app imports an app or a shared module that the directory does not have
- code was built for another `--rootBase` (the error names the one to build with)
- there are no built apps

See [What `sail link` Writes](#what-sail-link-writes), and the guide's [`sail link`](../../guide/building#sail-link).

### Prune

Builds never delete files a page may still load. `--prune` does, once nothing needs them.

**Kept**, for each app and each shared package: the live release, a canary, the newest `--keep`, and any that was built, live or replaced within `--grace`. So is every shared package that a kept release was built with.

**Deleted**: the records of the other releases, the files with a hash in their name that nothing kept needs, once that has been so for longer than `--grace`, and earlier copies of the island runtime (`mariner-island-[hash].js`). It prints each one.

**Never touched**: host pages, `index.html`, static files, `importmap.*`, `mariner-island.js`, `mariner-island.json`, `mariner-overlay.js` and anything else Mariner did not write.

See [Pruning](../../guide/releases#pruning).

## sail map

Writes the [import map](../../guide/import-maps) of a directory built with `--import-map`. Use it when such builds were made apart and copied into one place. `sail build --import-map` writes the map itself.

```bash
sail map [options]

sail map
sail map --rootBase mfe --public-url https://cdn.example.com
```

| Option and variable                       | What it does                         | Default   |
| ----------------------------------------- | ------------------------------------ | --------- |
| `--public-url <url>`<br>`SAIL_PUBLIC_URL` | The origin the files are served from | none      |
| `--overrides`, `--no-overrides`           | As for `sail link`                   | as it did |
| `--overlay`, `--no-overlay`               | As for `sail link`                   | as it did |

A directory built without `--import-map` is linked and needs no map. `sail map` refuses it, and says to run `sail link` or to build with `--import-map`. It exits with code 1 too, and writes no map, when:

- an app imports an app or a shared package that the directory does not have
- `--public-url` is not an origin
- there are no built apps

## Advanced

### A Shared Package

[Shared packages](../../guide/shared-dependencies) have releases too. Their names have a version after an `@`, such as `vue@3` or `@vue/shared@3`:

```bash
sail rollback vue@3        # the build of Vue before this one
sail rollback vue@3 <id>   # a build by its id
sail promote vue@3 <id>    # the same
```

It changes the package for every app. Its manifest is put back and the directory is linked again, so every app imports that build. With `--import-map` the pointers and the map name it. It lasts until the next `sail build`, which builds what is installed. `--with-shared` and `--canary` are refused.

### What `sail link` Writes

- **The apps and shared packages**: each import of a shared package names the file the directory has, whatever an earlier link put there. A file that changes gets a new name, and the files that import it follow. Each manifest records what its app is linked to. Imports between apps (`/app2/navigator.js`) stay as they are
- **The releases** the directory keeps, and their records. An app put back with `--with-shared` is left as it is, and a line names it (`left on the shared packages of its build: app1`). A shared package without a record gets one
- **`_shared/mariner-shared.json`**, from each package's own `mariner-package.json`. The pointers of `_shared/` are removed, as linked code does not use them. One stays where two packages import each other
- **`_releases/mariner-releases.json`** and the `importmap.js` with the apps' names, for every app there. The map of an `--import-map` build is replaced, with a warning
- **The [island runtime](../../guide/islands#versions)**: the newest among the copies the builds brought and the one of the `mariner-fe` you run, with its record `mariner-island.json`. It warns when an app was built by a newer mariner-fe than that

A file it renames stays when a page may have loaded it and it still works. `--prune` deletes it later. An app whose declared range does not accept the shared version is linked all the same, with a warning.

### What `sail map` Writes

- **`importmap.json`** and **`importmap.js`**, from every app's `mariner-manifest.json`. The script also has each app's releases when it takes overrides
- **`_shared/mariner-shared.json`** and the list of releases, so that a merged directory has them all
- **The island runtime**, as `sail link` does, before the map that names it

An app whose declared range does not accept the shared version gets a warning, and the map is written.
