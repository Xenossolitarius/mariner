import fs from 'node:fs'
import path from 'node:path'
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
