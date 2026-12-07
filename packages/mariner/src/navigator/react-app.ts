// The app a React tree belongs to: `createReactNavigator` provides it around every mount, and
// `mariner-fe/lighthouse/react` reads it to attribute what the tree does. Imported by both entries, so the
// library build puts it in a chunk of its own (`_chunks/library/react-app.mjs`): one context for both. Not
// on `globalThis`: two apps may run different copies of React, and a context is one React's state
import { createContext } from 'react'

/** The app (the adapter's name for the mount) of the tree under it; null outside a mount of the adapter */
export const AppContext = createContext<string | null>(null)
