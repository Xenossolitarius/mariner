import type { ResolvedConfig } from 'vite'
import { escapeRegExp } from './paths'

/**
 * Dev: the URL an external import must have to reach the browser unchanged. Vite's import analysis
 * keeps an external import as it is only when it is a full URL; a path (`/shared/navigator.js`)
 * becomes a module of the importing server, under its base (`/app1/@id/…`). Mariner's dev server
 * sets `server.origin`, the origin every app is served from.
 */
export const devExternalUrl = (config: ResolvedConfig, urlPath: string) => {
  const origin = config.server.origin
  if (!origin) {
    throw new Error(`[mariner] ${urlPath} needs server.origin in dev: imports of other apps are full URLs`)
  }
  return `${origin.replace(/\/+$/, '')}${urlPath}`
}

/** Hook filter for ids that start with `prefix` */
export const prefixFilter = (...prefixes: string[]) => new RegExp(`^(?:${prefixes.map(escapeRegExp).join('|')})`)
