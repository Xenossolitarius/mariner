import { createReactNavigator } from 'mariner-fe/navigator/react'
import { NavigatorApp } from './src/main-navigator'

// The props are NavigatorApp's (AppProps): one React root per mount
export const navigator = createReactNavigator(NavigatorApp)
