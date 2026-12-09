// An island inside an app: the `<mariner-island>` element an app renders itself (`MarinerIsland` in the Vue and
// React adapters, `islandHtml` in a plain navigator's `render`). The app owns the element and its attributes; the
// island runtime owns what is inside it, so the app's framework must never render, hydrate or patch its children.
// Import-free (types only): the adapters, their server entries and the navigator entry share it
import type { AnyProps } from './types'

declare global {
  /**
   * App name → the props of its navigator (`mariner-fe/island` declares it too; `sail generate` fills it in
   * `.mariner/mariner.d.ts` for every TypeScript app exporting a navigator)
   */
  // oxlint-disable-next-line typescript/consistent-type-definitions -- merged by the generated types
  interface MarinerIslands {}
}

/** The island's element */
export const ISLAND_ELEMENT = 'mariner-island'

/** What an island inside an app is: its app, props and loading, as the `<mariner-island>` attributes say */
export type IslandTagOptions<Name extends string = string> = {
  /** The app: `{base}/{name}/navigator.js`, the base being the island runtime's */
  name?: Name
  /** The navigator module's URL, in place of `name` */
  src?: string
  /** The app's props (as `MarinerIslands` types them for `name`), written as the `props` attribute's JSON */
  props?: Name extends keyof MarinerIslands ? MarinerIslands[Name] : AnyProps
  /** When it loads: `eager` (the default), `visible`, `idle` */
  loading?: 'eager' | 'visible' | 'idle'
  /** Gives up on a navigator module that takes longer (ms) */
  timeout?: number
  /** The island's `id` (its app's `useId` prefix, the preview panel's and the measures' `id`) */
  id?: string
  /** Text shown until the app mounts, and again when it fails. Read once: the island's content is the runtime's */
  fallback?: string
}

/**
 * The island's attributes as strings, unescaped (the framework escapes them, `islandHtml` does): `props` the JSON
 * of the props, which the island reads from the attribute and, as the frameworks set it, from its `props` property
 */
export const islandAttributes = (options: IslandTagOptions): Record<string, string> => {
  const attributes: Record<string, string> = {}
  for (const key of ['id', 'name', 'src', 'loading'] as const) {
    const value = options[key]
    if (value !== undefined) attributes[key] = value
  }
  if (options.timeout !== undefined) attributes.timeout = String(options.timeout)
  if (options.props !== undefined) attributes.props = JSON.stringify(options.props)
  return attributes
}
