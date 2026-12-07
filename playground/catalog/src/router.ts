import { createRouter } from 'vue-router'
import { createHelmHistory, elsewhereRoute } from 'mariner-fe/helm/vue-router'
import CatalogItem from './CatalogItem.vue'
import CatalogList from './CatalogList.vue'

// The routes are declared once, here: Mariner's build reads them (Helm's table, the manifest, the types of
// `helm('catalog:item')` in every app), and the history registers them with Helm. `elsewhereRoute()` is where
// vue-router is at another app's URL: nothing rendered, no "No match found" warning
export const router = createRouter({
  history: createHelmHistory(),
  routes: [
    { path: '/catalog', name: 'list', component: CatalogList },
    { path: '/catalog/:id', name: 'item', component: CatalogItem },
    elsewhereRoute(),
  ],
})
