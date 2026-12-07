import { createReactNavigator } from 'mariner-fe/navigator/react'
import { NavigatorApp } from './src/main-navigator'

// The props are NavigatorApp's (AppProps): one React root per mount. `name`: what its errors, measures and
// Lighthouse reads are attributed to, wherever it is mounted (an island would give it otherwise)
export const navigator = createReactNavigator(NavigatorApp, { name: 'app3' })
