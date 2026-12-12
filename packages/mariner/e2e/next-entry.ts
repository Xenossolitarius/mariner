/**
 * E2E helper for next.e2e.ts (`mariner-fe/next`, server rendering, experimental): a Next.js app on port 4914 whose
 * Server Components (and a Pages Router page) render islands of the ssr project's build (ssr-entry.ts: the workspace in
 * the temp dir, `dist/e2e-ssr`, served on 4901; it waits until that server answers, which it does once the build is
 * done) in Next's own process, with the built package. The app is written to a temp dir with its own `node_modules`:
 * Next, React and React DOM linked from the repo's installs, mariner-fe copied (Next leaves a package to Node only from
 * an installed layout, `serverExternalPackages`) with its dependencies linked; `next build`, then `next start`.
 *
 * The app's pages (the root layout writes `MarinerRuntime` and two links):
 *
 * - `/`: vue-shop, react-app and page-ssr (its cargo given by the page: no run), in one pass;
 * - `/streamed`: vue-shop in the shell, then a Suspense boundary held 1.2 s with react-app and a second vue-shop (its
 *   app's second call, with the first's context);
 * - `/csp`: the home page's islands under a strict CSP with the nonce `e2e-next` (the proxy sets it, as Next's recipe);
 * - `/trusted` and `/trusted/next`: islands of the three apps under that CSP with Trusted Types
 *   (`require-trusted-types-for 'script'`), linked by their own layout (`#to-trusted`, `#to-trusted-next`): a client
 *   navigation's islands as React creates them in the browser under Trusted Types;
 * - `/legacy`: the Pages Router, `pageIslands` in `getServerSideProps`: vue-shop, page-ssr (its cargo) and a
 *   client-only react-app;
 * - `/http`: the home page's islands rendered over HTTP (`app/mariner-http.js`: `createMariner()` with no `dist`, the
 *   endpoint and its secret from `MARINER_RENDER_URL` and `MARINER_RENDER_SECRET`, which `next start` gets: the ssr
 *   project's `sail serve --render` on 4901), and `/edge` the same in Next's edge runtime (`mariner-fe/next`'s
 *   `edge-light` entry). `app/mariner.js` gives `dist` itself: it renders in process, the variables aside;
 * - `/routed/gone`: react-routes under the base `/routed` with `islandRedirects`, whose loader redirects to
 *   `/routed/orders`, the same page at that route (`/to-routed` links it, `#to-gone`); `/edge-routed/…` the same over
 *   HTTP in the edge runtime, `/legacy-routed/…` in the Pages Router (`pageIslands`' `redirect`).
 *
 * `proxy.js` is `marinerProxy` (the seed cookie, the page's URL), composed with the CSP for `/csp`.
 *
 * `next dev` on 4917 (`NEXT_E2E.dev`) runs a copy of the app with two pages of its own, `/dev` and `/dev/next` (vue-shop
 * and react-app, their cargo given by the page: no run in `sail dev`, whose runs the ssr project counts; linked by their
 * layout, `#to-dev`, `#to-dev-next`): in development `app/mariner.js` renders through the `sail dev` running on 4903
 * (ssr-entry.ts's, root base `e2e-ssr`), found by its note, from the apps' sources; no `MARINER_RENDER_URL` in its
 * environment. Started before the build; `next start` once it answered `/dev`.
 *
 * SIGTERM (playwright.config.ts) stops Next and removes the apps; the workspace is ssr-entry.ts's.
 */
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { NEXT_E2E, RENDER_SECRET, SSR_E2E } from './ssr-workspace'

const { workspace, rootBase, port } = SSR_E2E
const packageDir = fileURLToPath(new URL('..', import.meta.url))

// The build is the ssr project's: its server opens its port once the build is done
for (let tries = 0; ; tries++) {
  const answered = await fetch(`http://localhost:${port}/${rootBase}/importmap.js`).then(
    (response) => response.ok,
    () => false,
  )
  if (answered) break
  if (tries > 1800) throw new Error(`the ssr project's server (port ${port}) never answered: it builds the workspace`)
  await sleep(100)
}
const dist = path.join(workspace, 'dist')
if (!fs.existsSync(path.join(dist, rootBase))) throw new Error(`no build in ${workspace}`)
if (!fs.existsSync(path.join(packageDir, 'dist/next/index.mjs'))) {
  throw new Error('mariner-fe is not built: pnpm build in packages/mariner')
}

// An earlier run's apps, as nuxt-entry.ts: the runner may kill the process while `remove` is still deleting them
for (const name of fs.readdirSync(os.tmpdir())) {
  if (name.startsWith('mariner-e2e-next-')) fs.rmSync(path.join(os.tmpdir(), name), { recursive: true, force: true })
}

const app = fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-e2e-next-'))
const writeIn = (dir: string, file: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
  fs.writeFileSync(path.join(dir, file), text)
}
const write = (file: string, text: string) => writeIn(app, file, text)

// node_modules: the repo's Next and React, mariner-fe as installed (its files copied, its dependencies linked)
const modules = path.join(app, 'node_modules')
const link = (name: string, from: string) => {
  const target = path.join(modules, name)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.symlinkSync(fs.realpathSync(path.join(from, 'node_modules', name)), target, 'dir')
}
for (const name of ['next', 'react', 'react-dom']) link(name, packageDir)
const own = JSON.parse(fs.readFileSync(path.join(packageDir, 'package.json'), 'utf8')) as {
  dependencies: Record<string, string>
}
fs.mkdirSync(path.join(modules, 'mariner-fe'), { recursive: true })
fs.cpSync(path.join(packageDir, 'dist'), path.join(modules, 'mariner-fe/dist'), { recursive: true })
fs.copyFileSync(path.join(packageDir, 'package.json'), path.join(modules, 'mariner-fe/package.json'))
for (const name of Object.keys(own.dependencies)) link(name, packageDir)

const options = JSON.stringify({ dist, rootBase, origin: `http://localhost:${port}` })
write('package.json', JSON.stringify({ name: 'mariner-e2e-next', private: true, type: 'module' }))
write(
  'next.config.mjs',
  // The linked packages are outside the app's dir: Turbopack's root is the file system's
  `export default { serverExternalPackages: ['mariner-fe'], turbopack: { root: '/' }, outputFileTracingRoot: '/' }\n`,
)
write(
  'proxy.js',
  `import { NextResponse } from 'next/server'
import { marinerProxy, marinerRequest } from 'mariner-fe/next/proxy'

const POLICY = "script-src 'nonce-e2e-next' 'strict-dynamic'; style-src 'nonce-e2e-next'"
// Trusted Types: Mariner's policy, Vue's, and Next's own
const TRUSTED = \`\${POLICY}; require-trusted-types-for 'script'; trusted-types mariner vue nextjs nextjs#bundler 'allow-duplicates'\`

export function proxy(request) {
  const { pathname } = request.nextUrl
  const trusted = pathname === '/trusted' || pathname.startsWith('/trusted/')
  if (pathname !== '/csp' && !trusted) return marinerProxy(request)
  // Next's recipe: the policy on the request (Next reads its nonce, Mariner whether it requires Trusted Types) and the
  // response
  const { headers, cookie } = marinerRequest(request)
  const policy = trusted ? TRUSTED : POLICY
  headers.set('content-security-policy', policy)
  headers.set('x-nonce', 'e2e-next')
  const response = NextResponse.next({ request: { headers } })
  response.headers.set('content-security-policy', policy)
  if (cookie) response.headers.append('set-cookie', cookie)
  return response
}

export const config = { matcher: ['/((?!_next/|favicon.ico).*)'] }
`,
)
write(
  'app/mariner.js',
  `import { createMariner } from 'mariner-fe/next'
export const { MarinerIsland, MarinerRuntime } = createMariner(${options})
`,
)
write(
  'app/layout.jsx',
  `import Link from 'next/link'
import { MarinerRuntime } from './mariner'

export default function Layout({ children }) {
  return (
    <html lang="en">
      <body>
        <MarinerRuntime />
        <nav><Link id="to-home" href="/">home</Link> <Link id="to-streamed" href="/streamed">streamed</Link></nav>
        <main>{children}</main>
      </body>
    </html>
  )
}
`,
)
const HOME = `import { MarinerIsland } from './mariner'

export default function Home() {
  return (
    <>
      <MarinerIsland name="vue-shop" id="shop" props={{ name: 'Ada' }} fallback="loading the shop" />
      <p id="between">the app</p>
      <MarinerIsland name="react-app" id="react" props={{ title: 'Hello' }} fallback="loading react" />
      <MarinerIsland name="page-ssr" id="who" cargo={{ user: 'Ada <the app>' }} />
    </>
  )
}
`
write('app/page.jsx', HOME)
write('app/csp/page.jsx', HOME.replace("'./mariner'", "'../mariner'"))
write(
  'app/trusted/layout.jsx',
  `import Link from 'next/link'

export default function Trusted({ children }) {
  return (
    <>
      <nav><Link id="to-trusted" href="/trusted">trusted</Link> <Link id="to-trusted-next" href="/trusted/next">next</Link></nav>
      {children}
    </>
  )
}
`,
)
write('app/trusted/page.jsx', HOME.replace("'./mariner'", "'../mariner'"))
write(
  'app/trusted/next/page.jsx',
  `import { MarinerIsland } from '../../mariner'

export default function Next() {
  return (
    <>
      <MarinerIsland name="vue-shop" id="shop-2" props={{ name: 'Bea' }} fallback="loading <the shop>" />
      <MarinerIsland name="react-app" id="react-2" props={{ title: 'Hi' }} fallback="loading react" />
      <MarinerIsland name="page-ssr" id="who-2" cargo={{ user: 'Bea <the next>' }} />
    </>
  )
}
`,
)
// Over HTTP: no options, the environment's endpoint
write(
  'app/mariner-http.js',
  `import { createMariner } from 'mariner-fe/next'
export const { MarinerIsland } = createMariner()
`,
)
write('app/http/page.jsx', HOME.replace("'./mariner'", "'../mariner-http'"))
write('app/edge/page.jsx', `export const runtime = 'edge'\n${HOME.replace("'./mariner'", "'../mariner-http'")}`)
// An island's redirect as the page's: react-routes at /{base}/gone, its loader redirecting to /{base}/orders
const redirecting = `import { createMariner } from 'mariner-fe/next'
export const { MarinerIsland } = createMariner(OPTIONS)
`
write(
  'app/mariner-redirects.js',
  redirecting.replace('OPTIONS', `{ ...${options}, islandRedirects: true, base: '/routed' }`),
)
write(
  'app/mariner-redirects-http.js',
  redirecting.replace('OPTIONS', `{ islandRedirects: true, base: '/edge-routed' }`),
)
const ROUTED = `import { MarinerIsland } from '../../mariner-redirects'

export default function Routed() {
  return <MarinerIsland name="react-routes" id="orders" fallback="loading the orders" />
}
`
write(
  'app/to-routed/page.jsx',
  `import Link from 'next/link'

export default function ToRouted() {
  return <Link id="to-gone" href="/routed/gone" prefetch={false}>gone</Link>
}
`,
)
write('app/routed/[...path]/page.jsx', ROUTED)
write(
  'app/edge-routed/[...path]/page.jsx',
  `export const runtime = 'edge'\n${ROUTED.replace('mariner-redirects', 'mariner-redirects-http')}`,
)
write(
  'app/streamed/page.jsx',
  `import { Suspense } from 'react'
import { MarinerIsland } from '../mariner'

const Slow = async ({ children }) => {
  await new Promise((resolve) => setTimeout(resolve, 1200))
  return children
}

export default function Streamed() {
  return (
    <>
      <MarinerIsland name="vue-shop" id="shop" props={{ name: 'Ada' }} />
      <Suspense fallback={<p id="waiting">waiting</p>}>
        <Slow>
          <MarinerIsland name="react-app" id="react" props={{ title: 'Hello' }} />
          <MarinerIsland name="vue-shop" id="shop-late" props={{ name: 'Bea' }} />
        </Slow>
      </Suspense>
    </>
  )
}
`,
)
write(
  'lib/mariner.js',
  `import { createMariner } from 'mariner-fe/next'
export const { pageIslands } = createMariner(${options})
`,
)
write(
  'pages/legacy.jsx',
  `import { MarinerIsland, MarinerRuntime } from 'mariner-fe/next/pages'
import { pageIslands } from '../lib/mariner'

export const getServerSideProps = async (context) => ({
  props: {
    mariner: await pageIslands(context, [
      { name: 'vue-shop', id: 'shop', props: { name: 'Ada' } },
      { name: 'page-ssr', id: 'who', cargo: { user: 'Ada <the app>' } },
      { name: 'react-app', id: 'react', props: { title: 'Hello' }, ssr: false, fallback: 'loading react' },
    ]),
  },
})

export default function Legacy({ mariner }) {
  return (
    <main>
      <MarinerRuntime data={mariner} />
      {mariner.islands.map((island) => (
        <MarinerIsland key={island.id} island={island} />
      ))}
    </main>
  )
}
`,
)
write(
  'pages/legacy-routed/[...path].jsx',
  `import { MarinerIsland, MarinerRuntime } from 'mariner-fe/next/pages'
import { pageIslands } from '../../lib/mariner'

export const getServerSideProps = async (context) => {
  const mariner = await pageIslands(context, [{ name: 'react-routes', id: 'orders' }], { base: '/legacy-routed' })
  if (mariner.redirect) return { redirect: { destination: mariner.redirect, statusCode: 302 } }
  return { props: { mariner } }
}

export default function Routed({ mariner }) {
  return (
    <main>
      <MarinerRuntime data={mariner} />
      <MarinerIsland island={mariner.islands[0]} />
    </main>
  )
}
`,
)

// next dev: a copy of the app (its node_modules' links kept) with pages of its own
const devApp = fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-e2e-next-dev-'))
fs.cpSync(app, devApp, { recursive: true, verbatimSymlinks: true })
writeIn(
  devApp,
  'app/dev/layout.jsx',
  `import Link from 'next/link'

export default function Dev({ children }) {
  return (
    <>
      <nav><Link id="to-dev" href="/dev">dev</Link> <Link id="to-dev-next" href="/dev/next">next</Link></nav>
      {children}
    </>
  )
}
`,
)
const devPage = (suffix: string, name: string, title: string, run: number) => `import { MarinerIsland } from '${
  suffix ? '../../mariner' : '../mariner'
}'

export default function Dev() {
  return (
    <>
      <MarinerIsland name="vue-shop" id="shop${suffix}" props={{ name: '${name}' }} cargo={{ greeting: 'dev cargo', run: ${run} }} fallback="loading the shop" />
      <MarinerIsland name="react-app" id="react${suffix}" props={{ title: '${title}' }} cargo={{ greeting: 'dev cargo', run: ${run} }} fallback="loading react" />
    </>
  )
}
`
writeIn(devApp, 'app/dev/page.jsx', devPage('', 'Ada', 'Hello', 1))
writeIn(devApp, 'app/dev/next/page.jsx', devPage('-2', 'Bea', 'Hi', 2))

const remove = () => {
  for (const dir of [app, devApp]) fs.rmSync(dir, { recursive: true, force: true })
}
const next = path.join(modules, 'next/dist/bin/next')
const env = {
  ...process.env,
  NEXT_TELEMETRY_DISABLED: '1',
  MARINER_RENDER_URL: `http://localhost:${port}/${rootBase}/_mariner/render`,
  MARINER_RENDER_SECRET: RENDER_SECRET,
}
// In development without an endpoint of its own: the running sail dev's
const devServer = spawn(process.execPath, [next, 'dev', '-p', String(NEXT_E2E.dev)], {
  cwd: devApp,
  env: { ...env, NODE_ENV: undefined, MARINER_RENDER_URL: undefined, MARINER_RENDER_SECRET: undefined },
  stdio: 'inherit',
})
const built = spawnSync(process.execPath, [next, 'build'], { cwd: app, env, encoding: 'utf8' })
if (built.status !== 0) {
  devServer.kill('SIGTERM')
  remove()
  throw new Error(`next build failed:\n${built.stdout}\n${built.stderr}`)
}
// next dev compiles a page on its first request: /dev answered with its islands
for (let tries = 0; ; tries++) {
  if (devServer.exitCode !== null) {
    remove()
    throw new Error('next dev exited')
  }
  const text = await fetch(`http://localhost:${NEXT_E2E.dev}/dev`).then(
    (response) => (response.ok ? response.text() : ''),
    () => '',
  )
  if (text.includes('<mariner-island')) break
  if (tries > 600) {
    devServer.kill('SIGTERM')
    remove()
    throw new Error(`next dev does not answer /dev on ${NEXT_E2E.dev}`)
  }
  await sleep(250)
}
const server = spawn(process.execPath, [next, 'start', '-p', String(NEXT_E2E.port)], {
  cwd: app,
  env,
  stdio: 'inherit',
})
console.log(`[next-entry] http://localhost:${NEXT_E2E.port} (${app}), next dev http://localhost:${NEXT_E2E.dev}`)

const stop = () => {
  server.kill('SIGTERM')
  devServer.kill('SIGTERM')
  remove()
  process.exit(0)
}
server.once('exit', (code) => {
  devServer.kill('SIGTERM')
  remove()
  process.exit(code ?? 1)
})
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
