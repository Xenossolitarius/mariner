import os from 'node:os'
import path from 'node:path'

/**
 * Where prerender-entry.ts builds its workspace and its static site (`site/`), and the port it serves the site on,
 * which prerender.e2e.ts reads
 */
export const PRERENDER_E2E = {
  workspace: path.join(os.tmpdir(), 'mariner-e2e-prerender'),
  rootBase: 'mf',
  port: 4951,
}
