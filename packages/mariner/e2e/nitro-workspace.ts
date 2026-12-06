import os from 'node:os'
import path from 'node:path'

/** Where nitro-entry.ts builds its workspace (`dist/{rootBase}` in it) and the port its Nitro server listens on */
export const NITRO_E2E = {
  workspace: path.join(os.tmpdir(), 'mariner-e2e-nitro'),
  rootBase: 'e2e-nitro',
  port: 4601,
}
