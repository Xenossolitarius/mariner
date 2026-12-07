import { createVueNavigator } from 'mariner-fe/navigator/vue'
import App from './src/App.vue'
import { router } from './src/router'

// vue-router on Helm: its routes are under /catalog, and at any other URL it renders nothing. One router
// for every mount (vue-router may be installed in several apps). `name`: what its errors, measures and links are
// attributed to, wherever it is mounted
export const navigator = createVueNavigator(App, { name: 'catalog', setup: (app) => app.use(router) })
