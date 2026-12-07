import { defineRoutes } from 'mariner-fe/helm'
import { loadArticle } from './articles'

// help's routes, defined where they are owned: Mariner's build reads the table (the manifest, the types of
// `helm('help:topic')` in every app). `contact` is static, so it ranks above `:topic`. The topic's loader runs before
// a navigation to it commits: the page shows the article at once, never an empty page first
export const routes = defineRoutes(
  { index: '/help', contact: '/help/contact', topic: '/help/:topic' },
  { load: { topic: ({ params, signal }) => loadArticle(params.topic, signal) } },
)
