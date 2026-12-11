// `HelmLink` for Svelte (`mariner-fe/helm/svelte`): a plain `<a href>` to a route
import type { Component, Snippet } from 'svelte'
import type { HTMLAnchorAttributes } from 'svelte/elements'
import type { LinkParams, Routes, RouteTable } from 'mariner-fe/helm'

/**
 * `HelmLink`'s props: an anchor's (but `href`), and `to` (a name of `routes`, an `'app:name'` of another app's route,
 * or a URL) with its `params`; `replace` and `state` for the navigation the link starts (they make the link handle
 * its click; without them it is a plain link Helm handles)
 */
export type HelmLinkProps<T extends RouteTable = {}, K extends string = string> = Omit<HTMLAnchorAttributes, 'href'> & {
  to: K
  routes?: Pick<Routes<T>, 'href' | 'names' | 'table'>
  replace?: boolean
  state?: unknown
  children?: Snippet
} & LinkParams<T, K>

declare const HelmLink: Component<HelmLinkProps>
export default HelmLink
