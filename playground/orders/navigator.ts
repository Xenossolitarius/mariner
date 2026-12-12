import { createReactNavigator } from 'mariner-fe/navigator/react'
import { App } from './src/App'

// React Router on Helm: its routes are under /orders, and at any other URL it renders nothing
export const navigator = createReactNavigator(App)
