// The mount a Preact tree belongs to: `createPreactNavigator` provides it around every mount, and the Preact bindings
// (`mariner-fe/lighthouse/preact`, `mariner-fe/helm/preact`) read it. Imported by the adapter and the bindings, so the
// library build puts it in a chunk of its own (`_chunks/library/preact-app.mjs`): one context for all. Not on
// `globalThis`: two apps may run different copies of Preact, and a context is one Preact's state
import { createContext } from 'preact'

/**
 * One mount: the app (the adapter's name for it; null: the page's, unattributed), and whether Preact is hydrating
 * the server's HTML (the adapter sets it back once `hydrate` returned: Preact hydrates in one pass, but for what
 * suspends). `islands`, in the browser: the `<mariner-island>`s of the server's HTML the app's `MarinerIsland`s have
 * not adopted yet (none for a mount). The same object for the mount's life, so no consumer renders again for it
 */
export type PreactMount = { readonly app: string | null; hydrating: boolean; readonly islands?: Set<Element> }

/** The mount of the tree under it; `{ app: null, hydrating: false }` outside a mount of the adapter */
export const AppContext = createContext<PreactMount>({ app: null, hydrating: false })
