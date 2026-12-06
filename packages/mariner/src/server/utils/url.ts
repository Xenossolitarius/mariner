// URL helpers with no imports: the serve handler (which runs outside Node too) and the build share them

/** URL prefix of everything served under `--rootBase`: `/cdn` for `cdn`, `''` without one */
export const urlBase = (rootBase?: string) => (rootBase ? `/${rootBase}` : '')

/**
 * The URL a build's output directory is served from, as Vite's `base`: `/{rootBase}/{app}/` for an
 * app, `/{rootBase}/` for a shared fleet (its apps are subdirectories), after `origin` (`--public-url`)
 */
export const servedBase = (rootBase: string | undefined, app?: string, origin = '') =>
  `${origin}${urlBase(rootBase)}/${app ? `${app}/` : ''}`

export const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
