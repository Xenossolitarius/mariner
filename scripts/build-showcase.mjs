#!/usr/bin/env node
/**
 * Harbor's showcase: the `harbor` fleet (fleet.config.json) built as a static site, deployed with the docs at
 * https://xenossolitarius.github.io/mariner/showcase/. `pnpm showcase:build`, after `pnpm --filter mariner-fe build`
 * (the CLI) and `pnpm docs:build` (the site it goes into); `pnpm showcase:preview` serves the result as GitHub Pages does.
 *
 * 1. The apps, with the built CLI. `sail build` writes into the working directory's `dist/{rootBase}` (it has no option
 *    for another dir), so it runs in `playground/`: `playground/dist/mariner/showcase/`, never the repo's `dist/` (the
 *    tests' and the gate's). `--rootBase mariner/showcase`: every URL Mariner writes (shared packages, navigators,
 *    `importmap.js`, the island runtime, releases, the overlay) is under `/mariner/showcase/`. `--overrides`: the map
 *    applies `?mariner=` in the browser (a static host has no server to); `--overlay`: Alt+Shift+M. Every app is
 *    release `v1`, then promo again from `.env.v2` as `v2`, not promoted: v1 stays live, v2 is `?mariner=promo@v2` away.
 *    Client-only (`HARBOR_CLIENT_ONLY=1`, which the apps' `ssr` reads): a static host has no server to render on, so no
 *    server module is built or published (checked); `pnpm client:harbor:ssr` shows Harbor rendered on the server
 * 2. The site, in `docs/.vitepress/dist/showcase/` (copied after VitePress built: it never sees it): the build (without
 *    Vite's `.vite/` manifests), the host page with its one setting swapped (`src` of `#harbor-mariner` and its
 *    `data-base`) and its Under the hood panel, and the page again for every route the shop links to
 *    (`{route}/index.html`, the routes from the apps' manifests, the params from their data): GitHub Pages has no
 *    fallback to one page
 * 3. The docs site's `404.html`: any other path under `/mariner/showcase/` (a placed order reloaded, an unknown path)
 *    goes to the showcase with the path kept (`?p=/orders/H1001`, the query after it), which the page puts back with
 *    `history.replaceState` before Helm and the islands start. Other paths keep the docs' own 404
 *
 * `--site <dir>` writes the site into another dir instead of the docs' (no `pnpm docs:build` needed): the showcase in
 * `{dir}/showcase/`, and `{dir}/404.html` patched the same way when there is one, else a minimal 404 page of its own
 * with the same redirect. The E2E tests build it so (`packages/mariner/e2e/showcase-entry.ts`, into a temp dir) and serve
 * it with `scripts/showcase-preview.mjs`'s server. Two builds never run at once: they share
 * `playground/dist/mariner/showcase/` (a lock dir next to it, `playground/dist/.showcase-build.lock`, waited for)
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const root = path.resolve(import.meta.dirname, '..')
const playground = path.join(root, 'playground')
const cli = path.join(root, 'packages/mariner/bin/index.mjs')
const hostPage = path.join(playground, 'client/harbor')
const docsDist = path.join(root, 'docs/.vitepress/dist')

/** `--site <dir>`: the site's dir (what GitHub Pages serves under /mariner/), else the docs' build */
const siteArg = process.argv.indexOf('--site')
if (siteArg !== -1 && !process.argv[siteArg + 1]) {
  console.error('✖ --site needs a dir')
  process.exit(1)
}
const siteDir = siteArg === -1 ? docsDist : path.resolve(process.argv[siteArg + 1])

/** The docs site's base on GitHub Pages (docs/.vitepress/config.ts `base`), and the showcase's dir in it */
const SITE = '/mariner'
const DIR = 'showcase'
/** Mariner's --rootBase, and the page's Helm base: the shop's routes are under the same path as Mariner's files */
const ROOT_BASE = `${SITE.slice(1)}/${DIR}`
const BASE = `/${ROOT_BASE}`
const FLEET = 'harbor'
/** promo's other campaign: its `.env.v2`, built as this release */
const PROMO = { app: 'promo', mode: 'v2', release: 'v2' }

const buildDir = path.join(playground, 'dist', ROOT_BASE)
const out = path.join(siteDir, DIR)
const MARKER = '<!-- harbor-showcase: 404 -->'
/** Held while this script writes `buildDir` (see `holdBuildDir`) */
const lock = path.join(playground, 'dist', '.showcase-build.lock')

const step = (text) => console.log(`\n⚓ ${text}`)

const fail = (message) => {
  console.error(`\n✖ ${message}`)
  process.exit(1)
}

const sail = (...args) => {
  console.log(`$ sail ${args.join(' ')}   (in playground/)`)
  // Client-only: the apps' configs turn `ssr` off with HARBOR_CLIENT_ONLY (a static host has no server to render on,
  // and no server module is published with the site; `pnpm client:harbor:ssr` renders Harbor on the server)
  const run = spawnSync(process.execPath, [cli, ...args], {
    cwd: playground,
    stdio: 'inherit',
    env: { ...process.env, HARBOR_CLIENT_ONLY: '1' },
  })
  if (run.status !== 0) fail(`sail ${args[0]} failed (exit ${run.status ?? run.signal})`)
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))

/** A path as the log shows it: from the repo's root, or whole outside it (a --site dir) */
const shown = (file) => {
  const relative = path.relative(root, file)
  return relative && !relative.startsWith('..') && !path.isAbsolute(relative) ? relative : file
}

// ── Before anything: the CLI, the docs, the fleet ──────────────────────────────────────────────────────────────────

if (!fs.existsSync(path.join(root, 'packages/mariner/dist/cli/index.mjs')))
  fail('mariner-fe is not built: run pnpm --filter mariner-fe build first')
if (siteDir === docsDist && !fs.existsSync(path.join(docsDist, '404.html')))
  fail('the docs are not built (docs/.vitepress/dist/404.html): run pnpm docs:build first (or give --site <dir>)')

const fleet = readJson(path.join(root, 'fleet.config.json'))[FLEET]
if (!fleet?.apps?.length) fail(`fleet.config.json has no ${FLEET} fleet`)
if (!fleet.apps.includes(PROMO.app)) fail(`the ${FLEET} fleet has no ${PROMO.app} app`)
// The fleet's apps by name: the build runs in playground/, which has no fleet.config.json (an isolated fleet is its
// apps built one by one, as here)
if (fleet.mode !== 'isolated') fail(`the ${FLEET} fleet is ${fleet.mode}: this script builds an isolated one`)

/** Whether a process runs (a lock left by one that was killed is taken over) */
const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}

/** The lock's holder: its pid, 0 while it has not written it yet (or never will: see `holdBuildDir`) */
const holder = () => {
  try {
    return Number(fs.readFileSync(path.join(lock, 'pid'), 'utf8')) || 0
  } catch {
    return 0
  }
}

/** How long ago the lock was made (Infinity when it is gone) */
const lockAge = () => Date.now() - (fs.statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? -Infinity)

/**
 * `sail build` writes into the working directory's `dist/`, so every build of the showcase writes `buildDir`: one at a
 * time (`pnpm showcase:build` while the E2E tests build theirs), the next waiting up to ten minutes. The lock is a dir
 * (`mkdir` either makes it or fails) holding this process's pid, removed when it exits (a signal too); one whose
 * process is gone, or without a pid after ten seconds, is taken over
 */
const holdBuildDir = async () => {
  const deadline = Date.now() + 10 * 60_000
  let said = false
  fs.mkdirSync(path.dirname(lock), { recursive: true })
  for (;;) {
    try {
      fs.mkdirSync(lock)
      fs.writeFileSync(path.join(lock, 'pid'), String(process.pid))
      process.on('exit', () => fs.rmSync(lock, { recursive: true, force: true }))
      for (const [signal, code] of [
        ['SIGINT', 130],
        ['SIGTERM', 143],
      ])
        process.on(signal, () => process.exit(code))
      return
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
    const pid = holder()
    if (pid ? !alive(pid) : lockAge() > 10_000) {
      fs.rmSync(lock, { recursive: true, force: true })
      continue
    }
    if (Date.now() > deadline) fail(`another build of the showcase still holds ${shown(lock)}`)
    if (!said) console.log(`  waiting for another build of the showcase (${pid ? `pid ${pid}` : 'starting'})`)
    said = true
    await new Promise((done) => setTimeout(done, 500))
  }
}

// ── 1. The apps ────────────────────────────────────────────────────────────────────────────────────────────────────

await holdBuildDir()
step(`Building the ${FLEET} fleet under /${ROOT_BASE}/ (${shown(buildDir)})`)
// A fresh dir: the releases are this build's, v1 and v2
fs.rmSync(buildDir, { recursive: true, force: true })
const common = ['--rootBase', ROOT_BASE, '--overrides', '--overlay']
sail('build', '-n', fleet.apps.join(','), ...common, '--release', 'v1')
sail('build', '-n', PROMO.app, '--mode', PROMO.mode, ...common, '--release', PROMO.release, '--no-promote')

step('Checking the build')
const map = fs.readFileSync(path.join(buildDir, 'importmap.js'), 'utf8')
if (!/^\/\/ mariner-overrides: on$/m.test(map)) fail('importmap.js takes no overrides')
if (!/^\/\/ mariner-overlay: on$/m.test(map)) fail('importmap.js has no overlay')
for (const file of ['mariner-island.js', 'mariner-island.json', 'mariner-overlay.js'])
  if (!fs.existsSync(path.join(buildDir, file))) fail(`the build has no ${file}`)
const releases = readJson(path.join(buildDir, '_releases/mariner-releases.json')).apps
for (const app of fleet.apps) if (releases[app]?.current !== 'v1') fail(`${app}'s live release is not v1`)
if (!releases[PROMO.app].releases.some((release) => release.id === PROMO.release))
  fail(`${PROMO.app} has no release ${PROMO.release}`)
// Client-only: no app built for the server, no server module in the site
for (const app of fleet.apps)
  if (readJson(path.join(buildDir, app, 'mariner-manifest.json')).ssr) fail(`${app} was built for the server too`)

/** Every file under a dir, relative to it, with `/` */
const filesOf = (dir) =>
  fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))

// Every root-relative URL the code names is under the showcase: a nested --rootBase is honored everywhere
const outside = new Set()
for (const file of filesOf(buildDir).filter((name) => /\.m?js$/.test(name) && !name.includes('.vite/'))) {
  const source = fs.readFileSync(path.join(buildDir, file), 'utf8')
  for (const [, url] of source.matchAll(/["'`](\/(?:_shared|_releases|[\w-]+\/navigator)[^"'`\s]*)["'`]/g))
    if (!url.startsWith(`${BASE}/`)) outside.add(`${file}: ${url}`)
  for (const [, url] of source.matchAll(/["'`](\/[\w@.-]+\/[^"'`\s]*\.js)["'`]/g))
    if (!url.startsWith(`${BASE}/`)) outside.add(`${file}: ${url}`)
}
if (outside.size) fail(`URLs outside ${BASE}/:\n  ${[...outside].join('\n  ')}`)
const serverModules = filesOf(buildDir).filter((name) => /(^|\/)server-[\w-]+\.mjs(\.map)?$/.test(name))
if (serverModules.length) fail(`server modules in the site:\n  ${serverModules.join('\n  ')}`)

// ── 2. The site ────────────────────────────────────────────────────────────────────────────────────────────────────

step(`Writing the site into ${shown(out)}/`)
fs.rmSync(out, { recursive: true, force: true })
// The build without Vite's manifests (.vite/): nothing on a page reads them
fs.cpSync(buildDir, out, { recursive: true, filter: (source) => path.basename(source) !== '.vite' })

// The host page, its one setting swapped: Mariner's dir and the page's base
const setting = /(<script id="harbor-mariner" src=")[^"]*(" data-base=")[^"]*(")/
const source = fs.readFileSync(path.join(hostPage, 'index.html'), 'utf8')
if (source.match(new RegExp(setting.source, 'g'))?.length !== 1)
  fail('client/harbor/index.html has no single <script id="harbor-mariner" src="…" data-base="…"> tag')
const page = source.replace(setting, `$1${BASE}/importmap.js$2${BASE}$3`)
fs.copyFileSync(path.join(hostPage, 'under-the-hood.js'), path.join(out, 'under-the-hood.js'))

// The routes the shop links to: each app's tables (its manifest), the params from the apps' own data
const params = {
  'catalog:item': async () =>
    (await (await import(pathToFileURL(path.join(playground, 'catalog/cargo.ts')).href)).cargo()).products.map(
      ({ id }) => ({ id }),
    ),
  'help:topic': async () =>
    (await import(pathToFileURL(path.join(playground, 'help/src/articles.ts')).href)).TOPICS.map(({ id }) => ({
      topic: id,
    })),
  // The orders every visitor has; a placed one (H1001…) is this tab's: the 404 page brings it back
  'orders:order': async () =>
    (await import(pathToFileURL(path.join(playground, 'orders/src/data.ts')).href))
      .allOrders()
      .map(({ id }) => ({ id })),
}

const routes = new Set(['/'])
for (const app of fleet.apps) {
  const manifest = readJson(path.join(buildDir, app, 'mariner-manifest.json'))
  for (const table of manifest.helm?.tables ?? []) {
    for (const [name, pattern] of Object.entries(table.routes)) {
      const full = `${table.base ?? ''}${pattern}`.replace(/\/{2,}/g, '/')
      if (!full.includes(':')) {
        routes.add(full)
        continue
      }
      const values = params[`${app}:${name}`]
      if (!values) {
        console.warn(`  ${app}:${name} (${full}): no params known, its pages come through 404.html`)
        continue
      }
      for (const one of await values()) {
        const url = full.replace(/:(\w+)\??/g, (_, param) => encodeURIComponent(one[param] ?? ''))
        if (!url.includes('//')) routes.add(url)
      }
    }
  }
}

for (const route of routes) {
  const file = path.join(out, route, 'index.html')
  if (fs.existsSync(file)) fail(`the route ${route} would replace ${path.relative(out, file)}`)
  if (fs.existsSync(path.join(out, route)) && !fs.statSync(path.join(out, route)).isDirectory())
    fail(`the route ${route} is a file of the build`)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, page)
}
console.log(`  ${routes.size} pages: ${[...routes].sort().join(' ')}`)

// ── 3. The site's 404 page ─────────────────────────────────────────────────────────────────────────────────────────

const notFound = path.join(siteDir, '404.html')
step(`Sending the showcase’s other paths through ${shown(notFound)}`)
// A path under the showcase without a page goes back to it, with the path as ?p= and its query after (?mariner=… is
// read there by importmap.js); ?p= already there (the showcase itself missing) stops
const redirect = `${MARKER}<script>(function () {
  var base = ${JSON.stringify(BASE)}
  var path = location.pathname
  if (path.indexOf(base + '/') !== 0 || /^\\?p=/.test(location.search)) return
  var query = location.search.slice(1)
  location.replace(base + '/?p=' + encodeURIComponent(path.slice(base.length)) + (query ? '&' + query : '') + location.hash)
})()</script>`
if (!fs.existsSync(notFound)) {
  // A site of its own (--site): a minimal page, with the redirect and nothing else of the docs
  fs.writeFileSync(
    notFound,
    `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">${redirect}
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>404 · Page not found</title>
  </head>
  <body>
    <h1>404</h1>
    <p>Page not found. <a href="${BASE}/">Harbor, the Mariner showcase</a></p>
  </body>
</html>
`,
  )
  console.log('  a 404 page of its own')
} else {
  const html = fs.readFileSync(notFound, 'utf8')
  if (html.includes(MARKER)) {
    console.log('  already there')
  } else {
    // Before VitePress's own scripts
    const charset = /<meta charset="[^"]*">/i.exec(html)
    const at = charset ? charset.index + charset[0].length : html.indexOf('<head>') + '<head>'.length
    if (at < '<head>'.length) fail('404.html has no <head>')
    fs.writeFileSync(notFound, `${html.slice(0, at)}${redirect}${html.slice(at)}`)
  }
}

const files = filesOf(out)
const bytes = files.reduce((sum, file) => sum + fs.statSync(path.join(out, file)).size, 0)
step(`Done: ${files.length} files, ${(bytes / 1024).toFixed(0)} KiB in ${shown(out)}/`)
console.log(
  `  pnpm showcase:preview${siteDir === docsDist ? '' : ` --site ${siteDir}`}, then http://localhost:4190${BASE}/`,
)
