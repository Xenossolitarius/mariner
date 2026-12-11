// The mount a Lit element belongs to: `createLitNavigator` puts it on the root element it renders (the app's component,
// under a tag of Mariner's), and the Lit bindings (`mariner-fe/lighthouse/lit`, `mariner-fe/helm/lit`) find it from
// their host up the composed tree: through shadow roots to their hosts, and on the server through the hosts Lit's
// server render notes (`__host`). Import-free: the adapter and the bindings share it, the library build puts it in a
// chunk of its own (`_chunks/library/lit-app.mjs`)

/** One mount: the app (the adapter's name for it; null: the page's, unattributed). The same object for the mount's life */
export type LitMount = { readonly app: string | null }

/** Where the root element keeps its mount */
export const MOUNT = Symbol.for('mariner.lit.mount')

const outside: LitMount = { app: null }

/** The node above `node` in the composed tree: its parent, a shadow root's host, the host Lit's server render noted */
const above = (node: object): object | null => {
  const { parentNode, host, __host } = node as { parentNode?: object | null; host?: unknown; __host?: object }
  if (parentNode) return parentNode
  if (host && typeof host === 'object') return host
  return __host ?? null
}

/**
 * The mount of the element `host` (the root the adapter rendered, or any element under it: in its shadow DOM, or
 * nested deeper); `{ app: null }` outside a mount of the adapter (the page's, unattributed)
 */
export const litMount = (host: object): LitMount => {
  for (let node: object | null = host; node; node = above(node)) {
    const mount = (node as { [MOUNT]?: LitMount })[MOUNT]
    if (mount) return mount
  }
  return outside
}
