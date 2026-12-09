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

/** proxy-entry.ts: `sail serve --proxy` over the same build, and the site behind it */
export const PROXY_E2E = { proxy: 4911, site: 4912 }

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
