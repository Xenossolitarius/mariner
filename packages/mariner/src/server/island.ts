import fs from 'node:fs'
import path from 'node:path'
import { FILES } from '../constants'
import { marinerPackage } from '../utils/package-root'

/**
 * The `<mariner-island>` runtime as built into mariner-fe's own `dist/` (the `mariner-fe/island` entry): a
 * browser module with no imports. Running the CLI from source (the monorepo) needs `pnpm build` first, as
 * the workers do
 */
export const islandRuntimeFile = () => path.join(marinerPackage().root, 'dist', 'island', 'index.mjs')

/** The runtime's code, read when asked for (a rebuilt mariner-fe is served without a restart) */
export const readIslandRuntime = () => fs.promises.readFile(islandRuntimeFile())

/** `{distRoot}/mariner-island.js` */
export const islandFile = (distRoot: string) => path.join(distRoot, FILES.island)

/**
 * Writes the runtime into a dist dir as `mariner-island.js` (`sail build`). With `ifMissing` (`sail link`,
 * `sail map`: a dist dir merged from separate builds) a file already there is left as it is. Resolves with
 * whether it wrote one
 */
export const writeIslandRuntime = async (
  distRoot: string,
  { ifMissing = false, source = islandRuntimeFile() }: { ifMissing?: boolean; source?: string } = {},
) => {
  const target = islandFile(distRoot)
  if (ifMissing && fs.existsSync(target)) return false
  await fs.promises.mkdir(distRoot, { recursive: true })
  await fs.promises.copyFile(source, target)
  return true
}
