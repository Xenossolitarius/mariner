import path from 'node:path'

export { escapeRegExp, servedBase, urlBase } from './url'

/** Where `sail build` writes: `{dist}/{rootBase}`, `dist` (`--dist`) from the working directory */
export const buildDistRoot = ({ dist = 'dist', rootBase = '' }: { dist?: string; rootBase?: string }) =>
  path.resolve(dist, rootBase)
