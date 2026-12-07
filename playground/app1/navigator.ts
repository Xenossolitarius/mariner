import { type NavigatorProps, useCargo } from 'mariner-fe/navigator'
import { createVueNavigator } from 'mariner-fe/navigator/vue'
import './src/style.css'
import App from './src/App.vue'
import { pinia } from 'navigator:shared'

export const cargo = useCargo()

// Its props are App.vue's (defineProps): type generation reads them. One Vue app per mount, each with the
// shared pinia installed. `name`: what its errors, measures and Lighthouse writes are attributed to, wherever
// it is mounted (an island would give it otherwise)
export const navigator = createVueNavigator(App, { name: 'app1', setup: (app) => app.use(pinia) })

/** app1's props: a title in place of "APP 1" (App.vue's) */
export type App1Props = NavigatorProps<typeof navigator>

/** An item of the page's cart (Lighthouse's beacon "cart", which app1 defines and owns) */
export type { CartItem } from './src/cart'
