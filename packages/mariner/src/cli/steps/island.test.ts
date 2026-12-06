import { stripVTControlCharacters } from 'node:util'
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../ui', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ui')>()),
  ui: { info: vi.fn(), warn: vi.fn() },
}))

vi.mock('../../server/island', async (importOriginal) => ({
  appsNewerThanIsland: (await importOriginal<typeof import('../../server/island')>()).appsNewerThanIsland,
  writeIslandRuntime: vi.fn(),
}))
vi.mock('../../server/shared/shared-dir', () => ({ readAppManifests: vi.fn(() => []) }))
vi.mock('../../server/preview/panel-file', () => ({ writeBuildOverlay: vi.fn() }))

import { writeBuildOverlay } from '../../server/preview/panel-file'
import { writeIslandRuntime } from '../../server/island'
import { readAppManifests } from '../../server/shared/shared-dir'
import { marinerPackage } from '../../utils/package-root'
import { ui } from '../ui'
import { ensureIsland, ensureOverlay } from './island'

const write = (mariner: string, written: string[], own = true, previous: string | null = null) => ({
  record: { version: 1 as const, mariner, file: 'mariner-island-abcdefgh.js', integrity: 'sha384-x', map: null },
  own,
  written,
  previous,
})

const plain = (text: unknown) => stripVTControlCharacters(String(text))

beforeEach(() => {
  vi.clearAllMocks()
})

describe('ensureIsland', () => {
  it('writes the newest runtime, says when that changed the dir or kept a newer one, and else nothing', async () => {
    vi.mocked(writeIslandRuntime).mockResolvedValueOnce(write('3.0.0', ['mariner-island.js'], true, '2.9.0'))
    await ensureIsland('/work/dist/mfe', 'dist/mfe')
    expect(writeIslandRuntime).toHaveBeenCalledWith('/work/dist/mfe')
    expect(plain(vi.mocked(ui.info).mock.calls[0][0])).toBe(
      'Wrote dist/mfe/mariner-island.js (mariner-fe 3.0.0, was 2.9.0) and mariner-island-abcdefgh.js: the <mariner-island> runtime',
    )

    vi.mocked(writeIslandRuntime).mockResolvedValueOnce(write('9.0.0', [], false, '9.0.0'))
    await ensureIsland('/work/dist', 'dist')
    expect(plain(vi.mocked(ui.info).mock.calls[1][0])).toBe(
      `Kept dist/mariner-island.js from mariner-fe 9.0.0 (newer than this sail's ${marinerPackage().json.version})`,
    )

    vi.mocked(writeIslandRuntime).mockResolvedValueOnce(write('3.0.0', []))
    await ensureIsland('/work/dist', 'dist')
    expect(ui.info).toHaveBeenCalledTimes(2)
    expect(ui.warn).not.toHaveBeenCalled()
  })

  it('warns about apps built by a newer mariner-fe than the runtime', async () => {
    vi.mocked(writeIslandRuntime).mockResolvedValueOnce(write('3.0.0', []))
    vi.mocked(readAppManifests).mockReturnValueOnce([
      { name: 'app1', mariner: '3.0.2' },
      { name: 'app2', mariner: '3.1.0' },
      { name: 'app3', mariner: '3.0.0' },
    ] as never)
    await ensureIsland('/work/dist', 'dist')
    expect(ui.warn).toHaveBeenCalledWith(
      'dist/mariner-island.js is mariner-fe 3.0.0, older than what built app1 (3.0.2), app2 (3.1.0): run sail link with mariner-fe 3.1.0 or later',
    )
  })

  it('warns when it cannot write it', async () => {
    vi.mocked(writeIslandRuntime).mockRejectedValueOnce(new Error('EACCES'))
    await ensureIsland('/work/dist', 'dist')
    expect(ui.warn).toHaveBeenCalledWith(
      'dist/mariner-island.js (the <mariner-island> runtime) could not be written: EACCES',
    )
  })
})

describe('ensureOverlay', () => {
  it('writes or removes mariner-overlay.js, says so when that changed the dir, and warns when it cannot', async () => {
    vi.mocked(writeBuildOverlay).mockResolvedValueOnce(true)
    await ensureOverlay('/work/dist', 'dist', true)
    expect(writeBuildOverlay).toHaveBeenCalledWith('/work/dist', true)
    expect(plain(vi.mocked(ui.info).mock.calls[0][0])).toBe(
      'Wrote dist/mariner-overlay.js (the overlay: Alt+Shift+M or ?mariner-overlay on a page)',
    )

    vi.mocked(writeBuildOverlay).mockResolvedValueOnce(true)
    await ensureOverlay('/work/dist', 'dist', false)
    expect(plain(vi.mocked(ui.info).mock.calls[1][0])).toBe('Removed dist/mariner-overlay.js (the overlay is off)')

    vi.mocked(writeBuildOverlay).mockResolvedValueOnce(false)
    await ensureOverlay('/work/dist', 'dist', false)
    expect(ui.info).toHaveBeenCalledTimes(2)

    vi.mocked(writeBuildOverlay).mockRejectedValueOnce(new Error('EACCES'))
    await ensureOverlay('/work/dist', 'dist', true)
    expect(ui.warn).toHaveBeenCalledWith(
      'dist/mariner-overlay.js (the overlay) could not be written or removed: EACCES',
    )
  })
})
