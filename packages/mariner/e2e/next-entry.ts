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
 * - `/legacy`: the Pages Router, `pageIslands` in `getServerSideProps`: vue-shop, page-ssr (its cargo) and a
 *   client-only react-app;
 * - `/http`: the home page's islands rendered over HTTP (`app/mariner-http.js`: `createMariner()` with no `dist`, the
 *   endpoint and its secret from `MARINER_RENDER_URL` and `MARINER_RENDER_SECRET`, which `next start` gets: the ssr
 *   project's `sail serve --render` on 4901), and `/edge` the same in Next's edge runtime (`mariner-fe/next`'s
 *   `edge-light` entry). `app/mariner.js` gives `dist` itself: it renders in process, the variables aside.
 *
 * `proxy.js` is `marinerProxy` (the seed cookie, the page's URL), composed with the CSP for `/csp`. SIGTERM
 * (playwright.config.ts) stops Next and removes the app; the workspace is ssr-entry.ts's.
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

const app = fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-e2e-next-'))
const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(app, file)), { recursive: true })
  fs.writeFileSync(path.join(app, file), text)
}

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

export function proxy(request) {
  if (request.nextUrl.pathname !== '/csp') return marinerProxy(request)
  // Next's recipe: the policy on the request (Next reads its nonce) and the response
  const { headers, cookie } = marinerRequest(request)
  headers.set('content-security-policy', POLICY)
  headers.set('x-nonce', 'e2e-next')
  const response = NextResponse.next({ request: { headers } })
  response.headers.set('content-security-policy', POLICY)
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
// Over HTTP: no options, the environment's endpoint
write(
  'app/mariner-http.js',
  `import { createMariner } from 'mariner-fe/next'
export const { MarinerIsland } = createMariner()
`,
)
write('app/http/page.jsx', HOME.replace("'./mariner'", "'../mariner-http'"))
write('app/edge/page.jsx', `export const runtime = 'edge'\n${HOME.replace("'./mariner'", "'../mariner-http'")}`)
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

const next = path.join(modules, 'next/dist/bin/next')
const env = {
  ...process.env,
  NEXT_TELEMETRY_DISABLED: '1',
  MARINER_RENDER_URL: `http://localhost:${port}/${rootBase}/_mariner/render`,
  MARINER_RENDER_SECRET: RENDER_SECRET,
}
const built = spawnSync(process.execPath, [next, 'build'], { cwd: app, env, encoding: 'utf8' })
if (built.status !== 0) {
  fs.rmSync(app, { recursive: true, force: true })
  throw new Error(`next build failed:\n${built.stdout}\n${built.stderr}`)
}
const server = spawn(process.execPath, [next, 'start', '-p', String(NEXT_E2E.port)], {
  cwd: app,
  env,
  stdio: 'inherit',
})
console.log(`[next-entry] http://localhost:${NEXT_E2E.port} (${app})`)

const stop = () => {
  server.kill('SIGTERM')
  fs.rmSync(app, { recursive: true, force: true })
  process.exit(0)
}
server.once('exit', (code) => {
  fs.rmSync(app, { recursive: true, force: true })
  process.exit(code ?? 1)
})
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
