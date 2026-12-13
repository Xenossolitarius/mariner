import { inBrowser, onContentUpdated, type Theme } from 'vitepress'
import DefaultTheme from 'vitepress/theme'
import { h } from 'vue'
import { followTabs, restoreTabs } from './code-groups'
import Shop from './diagrams/Shop.vue'
import './style.css'

// Every picture of the docs (diagrams/*.vue) is a component any page can use by its file's name
const diagrams = import.meta.glob<{ default: object }>('./diagrams/*.vue', { eager: true })

export default {
  extends: DefaultTheme,
  Layout: () => h(DefaultTheme.Layout, null, { 'home-hero-image': () => h(Shop) }),
  setup: () => onContentUpdated(restoreTabs),
  enhanceApp({ app }) {
    for (const [file, { default: component }] of Object.entries(diagrams)) {
      app.component(file.slice('./diagrams/'.length, -'.vue'.length), component)
    }
    if (inBrowser) followTabs()
  },
} satisfies Theme
