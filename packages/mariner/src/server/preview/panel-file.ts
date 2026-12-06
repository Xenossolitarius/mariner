import fs from 'node:fs'
import path from 'node:path'
import { FILES } from '../../constants'
import { marinerPackage } from '../../utils/package-root'

/**
 * The preview panel as built into mariner-fe's own `dist/` (`src/preview/`): a browser module with no
 * imports. Running the CLI from source (the monorepo) needs `pnpm build` first, as the island runtime does
 */
export const previewPanelFile = () => path.join(marinerPackage().root, 'dist', 'preview', 'index.mjs')

/** The panel's code, read when asked for (a rebuilt mariner-fe is served without a restart) */
export const readPreviewPanel = () => fs.promises.readFile(previewPanelFile())

/** The dev overlay as built into mariner-fe's own `dist/` (`src/overlay/`): a browser module with no imports */
export const overlayFile = () => path.join(marinerPackage().root, 'dist', 'overlay', 'index.mjs')

/** The overlay's code, read when asked for */
export const readOverlay = () => fs.promises.readFile(overlayFile())

/**
 * A build's overlay (`sail build --overlay`, and the commands that keep it): writes `{distRoot}/mariner-overlay.js`
 * (a stable name, revalidated: a rebuild replaces it), or removes it when off. Resolves with whether it changed
 * the dir
 */
export const writeBuildOverlay = async (distRoot: string, on: boolean, source = overlayFile()) => {
  const target = path.join(distRoot, FILES.overlay)
  if (!on) {
    if (!fs.existsSync(target)) return false
    await fs.promises.rm(target, { force: true })
    return true
  }
  const code = await fs.promises.readFile(source)
  if (fs.existsSync(target) && code.equals(await fs.promises.readFile(target))) return false
  await fs.promises.mkdir(distRoot, { recursive: true })
  await fs.promises.writeFile(target, code)
  return true
}
