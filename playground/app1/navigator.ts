import { useCargo } from 'mariner-fe/navigator'
import { createVueNavigator } from 'mariner-fe/navigator/vue'
import './src/style.css'
import App from './src/App.vue'
import { pinia } from 'navigator:shared'

export const cargo = useCargo()

/** app1's props: a title in place of "APP 1" */
export type App1Props = { title?: string }

// Given explicitly: type generation cannot read App.vue's props. One Vue app per mount, each with the
// shared pinia installed
export const navigator = createVueNavigator<App1Props>(App, { setup: (app) => app.use(pinia) })
