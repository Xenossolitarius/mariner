import { createVueNavigator } from 'mariner-fe/navigator/vue'
import './src/style.css'
import App from './src/App.vue'
import { pinia } from 'navigator:shared'

export const navigator = createVueNavigator(App, { setup: (app) => app.use(pinia) })
