import { createVueNavigator } from 'mariner-fe/navigator/vue'
import App from './src/App.vue'

// The same navigator in the browser and on the server: the server build resolves the adapter to
// `mariner-fe/navigator/vue/server`, whose navigator also has `render`
export const navigator = createVueNavigator(App)
