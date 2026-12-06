import { createVueNavigator } from 'mariner-fe/navigator/vue'
import './src/style.css'
import App from './src/App.vue'
import { pinia } from 'navigator:shared'
import 'navigator:js-test'

console.log('SOMETHING', pinia)

export const navigator = createVueNavigator(App, { setup: (app) => app.use(pinia) })
