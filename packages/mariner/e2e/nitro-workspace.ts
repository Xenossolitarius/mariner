import os from 'node:os'
import path from 'node:path'

/** Where nitro-entry.ts builds its workspace (`dist/{rootBase}` in it) and the port its Nitro server listens on */
export const NITRO_E2E = {
  workspace: path.join(os.tmpdir(), 'mariner-e2e-nitro'),
  rootBase: 'e2e-nitro',
  port: 4601,
}

/**
 * nitro-proxy-entry.ts: the Nitro project in front of a site of its own (the module's `proxy`) over the ssr project's
 * build, where it builds it, the port its node server listens on and the site's
 */
export const NITRO_PROXY_E2E = {
  workspace: path.join(os.tmpdir(), 'mariner-e2e-nitro-proxy'),
  port: 4921,
  site: 4922,
}
