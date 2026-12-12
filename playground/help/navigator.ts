import { createVueNavigator } from 'mariner-fe/navigator/vue'
import App from './src/App.vue'
import './src/help.css'

// An app without a router of its own: its routes are a `defineRoutes` table (src/routes.ts), rendered with
// mariner-fe/helm/vue
export const navigator = createVueNavigator(App)
