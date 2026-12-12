import { defineConfig, devices, type Project } from '@playwright/test'
import path from 'node:path'

const monorepoRoot = path.resolve(import.meta.dirname, '../..')
const cli = path.join(monorepoRoot, 'packages/mariner/src/cli/main.ts')

// Every project runs in Chromium. Firefox and WebKit (Safari) run the shared dependency and import
// map tests only on request: `pnpm test:e2e:browsers` sets E2E_BROWSERS=1
const otherBrowsers: Project[] =
  process.env.E2E_BROWSERS === '1'
    ? [
        { name: 'built-client-firefox', device: devices['Desktop Firefox'] },
        { name: 'built-client-webkit', device: devices['Desktop Safari'] },
      ].map(({ name, device }) => ({
        name,
        testMatch: 'built-client.e2e.ts',
        grep: /shared dependencies|import map/,
        use: { ...device, baseURL: 'http://localhost:4173' },
      }))
    : []

export default defineConfig({
  testDir: './e2e',
  timeout: 30000,
  retries: 0,
  snapshotPathTemplate: '{testDir}/{testFileDir}/{testFileName}-snapshots/{arg}{ext}',
  projects: [
    {
      name: 'dev-server',
      testMatch: 'dev-server.e2e.ts',
      use: {
        baseURL: 'http://localhost:3000',
      },
    },
    {
      name: 'built-client',
      testMatch: 'built-client.e2e.ts',
      use: {
        baseURL: 'http://localhost:4173',
      },
    },
    {
      name: 'dev-build-sync',
      testMatch: 'dev-build-sync.e2e.ts',
      use: {
        baseURL: 'http://localhost:3000',
      },
    },
    {
      name: 'html-snapshots',
      testMatch: 'html-snapshots.e2e.ts',
      use: {
        baseURL: 'http://localhost:3000',
      },
    },
    {
      name: 'screenshots',
      testMatch: 'screenshots.e2e.ts',
      use: {
        baseURL: 'http://localhost:3000',
      },
    },
    {
      name: 'shared-fleet',
      testMatch: 'shared-fleet.e2e.ts',
      use: {
        baseURL: 'http://localhost:3001',
      },
    },
    {
      name: 'cargo-serve',
      testMatch: 'cargo-serve.e2e.ts',
      use: {
        baseURL: 'http://localhost:4200',
      },
    },
    {
      name: 'tailwind-vue',
      testMatch: 'tailwind-vue.e2e.ts',
      use: {
        baseURL: 'http://localhost:3001',
      },
    },
    {
      // The dev server's preview pages; its host template tests write mariner.host.html at the root
      name: 'preview',
      testMatch: 'preview.e2e.ts',
      use: {
        baseURL: 'http://localhost:3000',
      },
    },
    {
      // sail serve --preview against dist/ (sail build --all first)
      name: 'serve-preview',
      testMatch: 'serve-preview.e2e.ts',
      use: {
        baseURL: 'http://localhost:4300',
      },
    },
    {
      // A strict Content Security Policy over the builds (dist/, dist/live) and the dev server: with the nonce
      // meta tag, and without it under Trusted Types (require-trusted-types-for 'script'; trusted-types mariner)
      name: 'csp',
      testMatch: 'csp.e2e.ts',
    },
    {
      // Releases, canaries and overrides: sail serve's server over builds of their own (e2e/releases-entry.ts),
      // and the overlay of a build (sail build --overlay)
      name: 'releases',
      testMatch: 'releases.e2e.ts',
    },
    {
      // Cargo modes (inline, runtime with its preload, build) and JSON-script island props: sail serve's server
      // over a workspace of its own (e2e/cargo-modes-entry.ts)
      name: 'cargo-modes',
      testMatch: 'cargo-modes.e2e.ts',
    },
    {
      // Mariner's handler at the edge: over a static server of a build of its own, read over fetch
      // (createMarinerHandler({ origin }), e2e/edge-entry.ts): canaries, overrides, island pages without
      // importmap.js, and a shared package's rollback
      name: 'edge',
      testMatch: 'edge.e2e.ts',
    },
    {
      // sail build --prerender (server rendering, experimental): a static site including the apps' prerendered HTML
      // (e2e/prerender-entry.ts, port 4951), on a server of files alone: hydrated whatever the cargo mode, whole
      // without JavaScript, an app with routes on a page per path
      name: 'prerender',
      testMatch: 'prerender.e2e.ts',
    },
    {
      // mariner-fe/nitro (experimental): a Nitro node server over a build of its own, with cache rules over the
      // cargo (e2e/nitro-entry.ts)
      name: 'nitro',
      testMatch: 'nitro.e2e.ts',
    },
    {
      // Server rendering (experimental): apps built with ssr: true, hydrated on pages whose islands the render service
      // renders (e2e/ssr-entry.ts): no error, the server's nodes kept, the linked CSS, the embedded cargo, the pinned
      // src, a canary's two sides, one cargo run per page view, a page view in two calls; a client-only page of the
      // same apps; a mismatch. And sail dev's preview pages on the same workspace
      // (ssr-dev.e2e.ts): server-rendered islands, ?ssr=0 and the panel's toggle, one cargo run per page view, a
      // mismatch and a failed render in the panel. And Helm on the server (routed-ssr.e2e.ts): vue-router, React
      // Router, TanStack Router and defineRoutes apps rendered at their routes under a page base, hydrated with no
      // mismatch and no loader run, navigating afterwards, a redirect falling back, a persisted beacon, in the service
      // and sail dev. File names, not a pattern: a RegExp is tested against the whole path, and the one here before
      // took harbor-ssr.e2e.ts too, whose servers this project never starts
      name: 'ssr',
      testMatch: ['ssr.e2e.ts', 'routed-ssr.e2e.ts', 'ssr-dev.e2e.ts'],
    },
    {
      // Streamed pages on the ssr project's pages server (port 4902): each microfrontend's result swapped in and
      // hydrated as it arrives, a missing one mounted at the end, late state, a strict CSP. After the ssr project:
      // its tests count the cargo and loader runs of the process these pages render in too
      name: 'ssr-stream',
      testMatch: 'ssr-stream.e2e.ts',
      dependencies: ['ssr'],
    },
    {
      // Mariner in front of the page (e2e/proxy-entry.ts): the built CLI's sail serve --proxy (port 4911) over the ssr
      // project's build, in front of a Laravel-like site (port 4912): buffered and in-order pages rendered as they
      // pass, the page's cargo, the seed cookie, Mariner-Base, a failed island, what passes through untouched
      name: 'proxy',
      testMatch: 'proxy.e2e.ts',
    },
    {
      // mariner-fe/express: an Express app (e2e/express-entry.ts, port 4913) rendering its EJS views' islands in its
      // own process over the ssr project's build, which it serves too: buffered, a strict CSP, in order, in any order
      name: 'express',
      testMatch: 'express.e2e.ts',
    },
    {
      // mariner-fe/next: a Next.js app (e2e/next-entry.ts, port 4914) rendering islands in its Server Components and a
      // Pages Router page, in its own process over the ssr project's build: the head hoisted, streamed through
      // Suspense, a strict CSP, client navigations, the seed cookie from its proxy
      name: 'next',
      testMatch: 'next.e2e.ts',
    },
    {
      // mariner-fe/nuxt: a Nuxt 4 app (e2e/nuxt-entry.ts, port 4915) rendering islands with <MarinerIsland> in its own
      // process over the ssr project's build, and serving that build: hydrated with no mismatch, the head through
      // useHead, a canary's seed cookie, client-side navigations, client-only islands
      name: 'nuxt',
      testMatch: 'nuxt.e2e.ts',
    },
    {
      // sail dev --proxy (e2e/proxy-dev-entry.ts, port 4931) on a workspace of its own, in front of a site of its own
      // (port 4932): the site's islands rendered through the apps' Vite servers, buffered and streamed both ways,
      // hydrated with no mismatch, the embedded cargo, HMR on the site's page
      name: 'proxy-dev',
      testMatch: 'proxy-dev.e2e.ts',
    },
    {
      // mariner-fe/nitro's proxy: a Nitro node server (e2e/nitro-proxy-entry.ts, port 4921) with the server modules in
      // its build, over the ssr project's build, in front of a site of its own (port 4922): buffered and in-order
      // pages hydrated with no mismatch, what passes through
      name: 'nitro-proxy',
      testMatch: 'nitro-proxy.e2e.ts',
    },
    {
      // The playground's ssr fleet (tides, logbook, buoy) as a drift guard: sail dev's preview pages (port 3000) and
      // the production build rendered by playground/client/ssr/server.mjs (port 4904)
      name: 'ssr-playground',
      testMatch: 'ssr-playground.e2e.ts',
    },
    {
      // The dev overlay (sail dev's importmap.js) on a host page of another origin, and none in a build without
      // --overlay
      name: 'dev-overlay',
      testMatch: 'dev-overlay.e2e.ts',
    },
    {
      // es-module-shims in shim mode and as a polyfill over the builds' importmap.js (dist/, dist/live)
      name: 'es-module-shims',
      testMatch: 'es-module-shims.e2e.ts',
    },
    {
      // Lighthouse: the playground's cart (app1 owns it, app3 reads it) on a host page that imports
      // mariner-fe/lighthouse through importmap.js, against sail dev, dist/ (linked) and dist/live (--import-map)
      name: 'lighthouse',
      testMatch: 'lighthouse.e2e.ts',
    },
    {
      // Helm, the page router: catalog (vue-router), orders (React Router) and help (helm) on one host page that
      // mounts them by navigator: names through importmap.js, against sail dev (with the History API fallback, the
      // overlay and a deep preview URL), dist/ (linked) and dist/live (--import-map)
      name: 'helm',
      testMatch: 'helm.e2e.ts',
    },
    {
      // Harbor, the playground's showcase fleet (six apps, three frameworks, the Under the hood panel): its host page
      // routed against sail dev, and the static showcase (e2e/showcase-entry.ts: scripts/build-showcase.mjs into a temp
      // dir, served as GitHub Pages serves the docs); the page's screenshot
      name: 'harbor',
      testMatch: 'harbor.e2e.ts',
    },
    {
      // Harbor rendered on the server (playground/client/harbor/ssr.mjs, `pnpm client:harbor:ssr`): Mariner in front
      // of Harbor's page, a build behind sail serve --proxy (4941) and the sources behind sail dev --proxy (4943);
      // every island hydrated with no mismatch, the cart and placed orders the tab's, chaos breaking and relaunched
      name: 'harbor-ssr',
      testMatch: 'harbor-ssr.e2e.ts',
    },
    ...otherBrowsers,
  ],
  webServer: [
    {
      command: `npx tsx ${cli} dev --all`,
      cwd: monorepoRoot,
      url: 'http://localhost:3000/shared/navigator.js',
      reuseExistingServer: true,
      timeout: 30000,
    },
    {
      // --dev: read files per request (tests add index.html after start); --dotfiles: serve .vite/manifest.json
      command: `npx sirv ${path.join(monorepoRoot, 'dist')} --port 4173 --cors --dev --dotfiles`,
      port: 4173,
      reuseExistingServer: true,
      timeout: 10000,
    },
    {
      command: `npx tsx ${cli} dev --all --fleet shared-vue --port 3001`,
      cwd: monorepoRoot,
      url: 'http://localhost:3001/shared/navigator.js',
      reuseExistingServer: true,
      timeout: 30000,
    },
    {
      // From the fixture's folder: its mariner.host.html is the preview pages' template
      command: `npx tsx ${cli} serve --preview --port 4300 --dist ${path.join(monorepoRoot, 'dist')}`,
      cwd: path.join(import.meta.dirname, 'e2e/fixtures/preview-host'),
      port: 4300,
      reuseExistingServer: true,
      timeout: 30000,
    },
    {
      // Builds the envs app into dist/e2e-releases and dist/e2e-releases-map (with --overlay), serves them on 4400
      // and 4401; SIGTERM removes the dirs
      command: `npx tsx ${path.join(monorepoRoot, 'packages/mariner/e2e/releases-entry.ts')}`,
      cwd: monorepoRoot,
      port: 4401,
      reuseExistingServer: true,
      timeout: 60000,
      gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
    },
    {
      // Builds a workspace of three apps (one per cargo mode) in the temp dir, serves it on 4501; SIGTERM removes it
      command: `npx tsx ${path.join(monorepoRoot, 'packages/mariner/e2e/cargo-modes-entry.ts')}`,
      cwd: monorepoRoot,
      port: 4501,
      reuseExistingServer: true,
      timeout: 60000,
      gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
    },
    {
      // Builds a workspace in the temp dir, serves its dist dir statically on 4701 and the handler over it on 4702;
      // SIGTERM removes it
      command: `npx tsx ${path.join(monorepoRoot, 'packages/mariner/e2e/edge-entry.ts')}`,
      cwd: monorepoRoot,
      port: 4702,
      reuseExistingServer: true,
      timeout: 60000,
      gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
    },
    {
      // Builds a workspace of four prerendered apps in the temp dir, serves a static site of them on 4951; SIGTERM
      // removes it
      command: `npx tsx ${path.join(monorepoRoot, 'packages/mariner/e2e/prerender-entry.ts')}`,
      cwd: monorepoRoot,
      port: 4951,
      reuseExistingServer: true,
      timeout: 60000,
      gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
    },
    {
      // Builds a workspace of eighteen ssr apps in the temp dir (one with a canary, four routed), serves it on 4901,
      // the test pages rendered by the render service on 4902 and sail dev on 4903; SIGTERM removes it
      command: `npx tsx ${path.join(monorepoRoot, 'packages/mariner/e2e/ssr-entry.ts')}`,
      cwd: monorepoRoot,
      port: 4901,
      reuseExistingServer: true,
      timeout: 180000,
      gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
    },
    {
      // sail serve --proxy in front of a site of its own (4912), over the ssr build above: after it, as it waits for 4901
      command: `npx tsx ${path.join(monorepoRoot, 'packages/mariner/e2e/proxy-entry.ts')}`,
      cwd: monorepoRoot,
      port: 4911,
      reuseExistingServer: true,
      timeout: 240000,
      gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
    },
    {
      // mariner-fe/express over the ssr build above (4913): after it, as it waits for 4901
      command: `npx tsx ${path.join(monorepoRoot, 'packages/mariner/e2e/express-entry.ts')}`,
      cwd: monorepoRoot,
      port: 4913,
      reuseExistingServer: true,
      timeout: 240000,
      gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
    },
    {
      // mariner-fe/next over the ssr build above (4914): a Next.js app built in the temp dir once 4901 answers
      command: `npx tsx ${path.join(monorepoRoot, 'packages/mariner/e2e/next-entry.ts')}`,
      cwd: monorepoRoot,
      port: 4914,
      reuseExistingServer: true,
      timeout: 300000,
      gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
    },
    {
      // mariner-fe/nuxt over the ssr build above (4915): a Nuxt app built in the temp dir once 4901 answers
      command: `npx tsx ${path.join(monorepoRoot, 'packages/mariner/e2e/nuxt-entry.ts')}`,
      cwd: monorepoRoot,
      port: 4915,
      reuseExistingServer: true,
      timeout: 300000,
      gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
    },
    {
      // sail dev --proxy on a workspace of its own (4931) in front of a site of its own: ready once a page rendered
      command: `npx tsx ${path.join(monorepoRoot, 'packages/mariner/e2e/proxy-dev-entry.ts')}`,
      cwd: monorepoRoot,
      url: 'http://localhost:4932/ready',
      reuseExistingServer: true,
      timeout: 180000,
      gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
    },
    {
      // A Nitro project around the ssr build above, its module proxying a site of its own (4922), built and run on
      // 4921: after it, as it waits for 4901; SIGTERM removes the project
      command: `npx tsx ${path.join(monorepoRoot, 'packages/mariner/e2e/nitro-proxy-entry.ts')}`,
      cwd: monorepoRoot,
      port: 4921,
      reuseExistingServer: true,
      timeout: 300000,
      gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
    },
    {
      // The playground's ssr fleet built into playground/dist/ssr, its page rendered by the render service
      command: `node ${path.join(monorepoRoot, 'playground/client/ssr/server.mjs')} --port 4904`,
      cwd: monorepoRoot,
      port: 4904,
      reuseExistingServer: true,
      timeout: 120000,
    },
    {
      // Builds a workspace and a Nitro server around it in the temp dir, serves it on 4601; SIGTERM removes it
      command: `npx tsx ${path.join(monorepoRoot, 'packages/mariner/e2e/nitro-entry.ts')}`,
      cwd: monorepoRoot,
      port: 4601,
      reuseExistingServer: true,
      timeout: 120000,
      gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
    },
    {
      // Builds Harbor's showcase (scripts/build-showcase.mjs --site) into the temp dir, serves it under /mariner/ as
      // GitHub Pages does on 4801; SIGTERM removes it
      command: `npx tsx ${path.join(monorepoRoot, 'packages/mariner/e2e/showcase-entry.ts')}`,
      cwd: monorepoRoot,
      port: 4801,
      reuseExistingServer: true,
      timeout: 120000,
      gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
    },
    {
      // Harbor's fleet built into playground/dist/harbor, sail serve --proxy on 4941 in front of Harbor's page (the
      // site on 4942); SIGTERM stops both
      command: `node ${path.join(monorepoRoot, 'playground/client/harbor/ssr.mjs')} --port 4941 --site-port 4942`,
      cwd: monorepoRoot,
      url: 'http://localhost:4941/harbor/_mariner/ready',
      reuseExistingServer: true,
      timeout: 180000,
      gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
    },
    {
      // Harbor's sources: sail dev --proxy on 4943 in front of Harbor's page (the site on 4944); SIGTERM stops both
      command: `node ${path.join(monorepoRoot, 'playground/client/harbor/ssr.mjs')} --dev --port 4943 --site-port 4944`,
      cwd: monorepoRoot,
      url: 'http://localhost:4943/harbor/importmap.js',
      reuseExistingServer: true,
      timeout: 120000,
      gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
    },
    {
      command: `npx tsx ${path.join(monorepoRoot, 'packages/mariner/e2e/serve-entry.ts')}`,
      cwd: monorepoRoot,
      port: 4200,
      reuseExistingServer: true,
      timeout: 120000,
    },
  ],
})
