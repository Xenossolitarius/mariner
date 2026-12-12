import { createVueNavigator } from 'mariner-fe/navigator/vue'
import App from './src/App.vue'
import { router } from './src/router'
import './src/catalog.css'

// vue-router on Helm: its routes are under /catalog, and at any other URL it renders nothing. One router
// for every mount (vue-router may be installed in several apps)
export const navigator = createVueNavigator(App, { setup: (app) => app.use(router) })

/** A line of Harbor's cart (Lighthouse's beacon `harbor:cart`, which the catalog defines and owns) */
export type { CartLine, CartProduct } from './src/cart'
