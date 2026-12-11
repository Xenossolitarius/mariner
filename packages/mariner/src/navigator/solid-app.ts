// The mount a Solid tree belongs to: `createSolidNavigator` provides it around every mount, hydration and server render,
// and the Solid bindings (`mariner-fe/lighthouse/solid`, `mariner-fe/helm/solid`) read it. Imported by the adapter and
// the bindings, so the library build puts it in a chunk of its own (`_chunks/library/solid-app.mjs`): one context for
// all. Not on `globalThis`: two apps may run different copies of Solid, and a context is one Solid's state
import { createContext, useContext } from 'solid-js'

/**
 * One mount: the app (the adapter's name for it; null: the page's, unattributed), and whether Solid is hydrating the
 * server's HTML (the adapter sets it back once `hydrate` returned: what is created from then on is mounted). The same
 * object for the mount's life
 */
export type SolidMount = { readonly app: string | null; hydrating: boolean }

const outside: SolidMount = { app: null, hydrating: false }

/** The mount of the tree under it; `{ app: null, hydrating: false }` outside a mount of the adapter */
export const AppContext = createContext<SolidMount>(outside)

/** The mount of the component running now (call it while a component runs, as the bindings are) */
export const solidMount = (): SolidMount => useContext(AppContext) ?? outside
