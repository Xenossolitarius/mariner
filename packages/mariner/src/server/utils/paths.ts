import path from 'node:path'

export { escapeRegExp, servedBase, urlBase } from './url'

/** Where `sail build` writes: `dist/{rootBase}` in the working directory */
export const buildDistRoot = (rootBase?: string) => path.join(process.cwd(), 'dist', rootBase ?? '')
