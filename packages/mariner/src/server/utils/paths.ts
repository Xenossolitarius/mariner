import path from 'node:path'

/** URL prefix of everything served under `--rootBase`: `/cdn` for `cdn`, `''` without one */
export const urlBase = (rootBase?: string) => (rootBase ? `/${rootBase}` : '')

/**
 * The URL a build's output directory is served from, as Vite's `base`: `/{rootBase}/{app}/` for an
 * app, `/{rootBase}/` for a shared fleet (its apps are subdirectories), after `origin` (`--public-url`)
 */
export const servedBase = (rootBase: string | undefined, app?: string, origin = '') =>
  `${origin}${urlBase(rootBase)}/${app ? `${app}/` : ''}`

/** Where `sail build` writes: `dist/{rootBase}` in the working directory */
export const buildDistRoot = (rootBase?: string) => path.join(process.cwd(), 'dist', rootBase ?? '')

export const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
