import { HELM_HISTORIES, HELM_SPECIFIER } from '../../helm/exports'

// The per-app modules of Helm: their ids (their code is `facade-code.ts`, loaded when one is made). An app's own
// imports of `mariner-fe/helm` resolve to its facade, the page's Helm attributed to the app; its imports of a
// history (`/vue-router`, `/react-router`, `/tanstack-router`) to a module filling the history's options from what the build read. Code in
// `node_modules` (the bindings, libraries) gets the plain modules

/** The facade of the core for an app: `\0mariner-helm:{app}` */
export const HELM_FACADE_PREFIX = '\0mariner-helm:'

/** An app's module of a history: `\0mariner-helm-history:{kind}:{app}` */
export const HELM_HISTORY_PREFIX = '\0mariner-helm-history:'

/** The histories by their specifier: `vue-router`, `react-router`, `tanstack-router` */
export type HistoryKind = 'vue-router' | 'react-router' | 'tanstack-router'

/** Every history, in `HELM_HISTORIES`' order */
export const HISTORY_KINDS: readonly HistoryKind[] = ['vue-router', 'react-router', 'tanstack-router']

/** The history a specifier names (undefined: not a history's) */
export const historyKindOf = (specifier: string): HistoryKind | undefined =>
  (HELM_HISTORIES as readonly string[]).includes(specifier)
    ? (specifier.slice(HELM_SPECIFIER.length + 1) as HistoryKind)
    : undefined

export const helmFacadeId = (app: string) => `${HELM_FACADE_PREFIX}${app}`

/** The app a facade id is for (null: not a facade) */
export const helmFacadeApp = (id: string) =>
  id.startsWith(HELM_FACADE_PREFIX) ? id.slice(HELM_FACADE_PREFIX.length) : null

export const historyModuleId = (kind: HistoryKind, app: string) => `${HELM_HISTORY_PREFIX}${kind}:${app}`

/** The history and app of a history module's id (null: not one) */
export const historyModuleOf = (id: string): { kind: HistoryKind; app: string } | null => {
  if (!id.startsWith(HELM_HISTORY_PREFIX)) return null
  const rest = id.slice(HELM_HISTORY_PREFIX.length)
  const at = rest.indexOf(':')
  const kind = rest.slice(0, at)
  return (HISTORY_KINDS as readonly string[]).includes(kind)
    ? { kind: kind as HistoryKind, app: rest.slice(at + 1) }
    : null
}

/**
 * What a history's options default to for the app: its name, and what the build read (vue-router: the table of its
 * `createRouter`; React Router's declarative history: the table of its `<Route>`s and the `basename`)
 */
export type HistoryDefaults = { routes?: Record<string, string>; basename?: string }
