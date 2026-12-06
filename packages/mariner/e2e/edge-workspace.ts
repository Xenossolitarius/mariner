import os from 'node:os'
import path from 'node:path'

/**
 * Where edge-entry.ts builds its workspace (`dist/{rootBase}` in it), the port of the static server of that dir
 * (the origin) and the port of the handler in front of it (the edge), which edge.e2e.ts reads (it rolls a
 * shared package back in the dir)
 */
export const EDGE_E2E = {
  workspace: path.join(os.tmpdir(), 'mariner-e2e-edge'),
  rootBase: 'cdn',
  originPort: 4701,
  edgePort: 4702,
}
