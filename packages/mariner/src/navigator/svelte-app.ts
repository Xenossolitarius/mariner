// The mount a Svelte component belongs to: `createSvelteNavigator` puts it in the context of every mount, hydration and
// server render (`Symbol.for('mariner.app')`), and the Svelte bindings (`mariner-fe/lighthouse/svelte`,
// `mariner-fe/helm/svelte`) read it. A context, not `globalThis`: two apps may run two copies of Svelte
import { getContext, hasContext } from 'svelte'

/**
 * One mount: the app (the adapter's name for it; null: the page's, unattributed), and whether Svelte is hydrating the
 * server's HTML (the adapter sets it back once `hydrate` returned: what is created from then on is mounted). The same
 * object for the mount's life
 */
export type SvelteMount = { readonly app: string | null; hydrating: boolean }

/** The context key: the one Vue's adapter provides the app's name with (a context belongs to one framework) */
export const APP_CONTEXT = Symbol.for('mariner.app')

/**
 * The contexts of one mount, hydration or server render: the app's own (the adapter's `context` option), and the
 * mount the bindings read. Here, not in the adapter's entry: its server entry makes them too, and an entry's exports
 * are the package's
 */
export const mountContext = (context: ReadonlyMap<unknown, unknown> | undefined, mount: SvelteMount) =>
  new Map<unknown, unknown>([...(context ?? []), [APP_CONTEXT, mount]])

const outside: SvelteMount = { app: null, hydrating: false }

/**
 * The mount of the component being initialised (`getContext`: call it while a component initialises, as the
 * bindings are); outside a mount of the adapter, the page's (`{ app: null, hydrating: false }`)
 */
export const svelteMount = (): SvelteMount =>
  hasContext(APP_CONTEXT) ? (getContext<SvelteMount>(APP_CONTEXT) ?? outside) : outside
