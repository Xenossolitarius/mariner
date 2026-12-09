import { createReactNavigator } from 'mariner-fe/navigator/react'
import { Logbook } from './src/Logbook'

// The same navigator in the browser and on the server: the server build resolves the adapter to
// `mariner-fe/navigator/react/server`, whose navigator also has `render`. `identifierPrefix` goes to both the server's
// render and `hydrateRoot`, so `useId` gives the same ids on both sides (and none another React app on the page has)
export const navigator = createReactNavigator(Logbook, { name: 'logbook', root: { identifierPrefix: 'logbook-' } })
