import os from 'node:os'
import path from 'node:path'

/**
 * Where ssr-entry.ts builds its workspace (`dist/{rootBase}` in it), the port sail serve's server answers the dist dir
 * on, the port of the test pages it assembles from the server modules' render output (another origin, as a site's),
 * and the port of `sail dev` on the same workspace (its preview pages render the `ssr` apps on the server)
 */
export const SSR_E2E = {
  workspace: path.join(os.tmpdir(), 'mariner-e2e-ssr'),
  rootBase: 'e2e-ssr',
  port: 4901,
  pages: 4902,
  dev: 4903,
}

/** The secret the render endpoint on `SSR_E2E.port` takes (`sail serve --render`, `SAIL_RENDER_SECRET`) */
export const RENDER_SECRET = 'e2e-render-secret'

/** proxy-entry.ts: `sail serve --proxy` over the same build, and the site behind it */
export const PROXY_E2E = { proxy: 4911, site: 4912 }

/** express-entry.ts: an Express app rendering the same build's islands in its own process (`mariner-fe/express`) */
export const EXPRESS_E2E = { port: 4913 }

/**
 * next-entry.ts: a Next.js app rendering the same build's islands in its own process (`mariner-fe/next`), and `next dev`
 * (`dev`) rendering them from the apps' sources through `SSR_E2E.dev`'s `sail dev`
 */
export const NEXT_E2E = { port: 4914, dev: 4917 }

/**
 * nuxt-entry.ts: a Nuxt 4 app rendering the same build's islands in its own process (`mariner-fe/nuxt`), serving it too,
 * one rendering them over HTTP through `SSR_E2E.port`'s render endpoint (`http`), and `nuxt dev` (`dev`) rendering them
 * from the apps' sources through `SSR_E2E.dev`'s `sail dev`; `NUXT5_E2E` the same three on Nuxt 5
 */
export const NUXT_E2E = { port: 4915, http: 4916, dev: 4918 }
export const NUXT5_E2E = { port: 4919, http: 4920, dev: 4923 }

/**
 * proxy-dev-entry.ts: `sail dev --proxy` (port 4931) on a workspace of its own, in front of a site of its own (4932;
 * `/ready` answers once the first page rendered)
 */
export const PROXY_DEV_E2E = {
  workspace: path.join(os.tmpdir(), 'mariner-e2e-proxy-dev'),
  rootBase: 'e2e-dev',
  proxy: 4931,
  site: 4932,
}
