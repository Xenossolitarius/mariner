import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../ui', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ui')>()),
  ui: { info: vi.fn(), warn: vi.fn() },
}))

vi.mock('../../server/island', () => ({ writeIslandRuntime: vi.fn() }))

import { writeIslandRuntime } from '../../server/island'
import { ui } from '../ui'
import { ensureIsland } from './island'

beforeEach(() => {
  vi.clearAllMocks()
})

describe('ensureIsland', () => {
  it('writes the runtime only when the dist dir lacks it, and says so', async () => {
    vi.mocked(writeIslandRuntime).mockResolvedValueOnce(true)
    await ensureIsland('/work/dist/mfe', 'dist/mfe')
    expect(writeIslandRuntime).toHaveBeenCalledWith('/work/dist/mfe', { ifMissing: true })
    expect(vi.mocked(ui.info).mock.calls[0][0]).toContain('Wrote dist/mfe/mariner-island.js')

    vi.mocked(writeIslandRuntime).mockResolvedValueOnce(false)
    await ensureIsland('/work/dist', 'dist')
    expect(ui.info).toHaveBeenCalledOnce()
  })

  it('warns when it cannot write it', async () => {
    vi.mocked(writeIslandRuntime).mockRejectedValueOnce(new Error('EACCES'))
    await ensureIsland('/work/dist', 'dist')
    expect(ui.warn).toHaveBeenCalledWith(
      'dist/mariner-island.js (the <mariner-island> runtime) is missing and could not be written: EACCES',
    )
  })
})
