import os from 'node:os'
import path from 'node:path'

/**
 * Where cargo-modes-entry.ts builds its workspace (`dist/{rootBase}` in it) and the port it serves it on, which
 * cargo-modes.e2e.ts reads (it starts and stops a canary in the dir)
 */
export const CARGO_E2E = {
  workspace: path.join(os.tmpdir(), 'mariner-e2e-cargo-modes'),
  rootBase: 'e2e-cargo',
  port: 4501,
}
