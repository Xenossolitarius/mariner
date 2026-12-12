import { defineMarinerConfig } from 'mariner-fe'
import vue from '@vitejs/plugin-vue'
import { TOPICS } from './src/articles.ts'

export default defineMarinerConfig({
  mariner: 'help',
  plugins: [vue()],
  shared: ['vue'],
  // Rendered on the server too (experimental): `pnpm client:harbor:ssr` puts Mariner in front of Harbor's page. The
  // showcase, a static host, has each page of it as a file (`sail build --prerender`)
  ssr: {
    prerender: [
      { name: 'index', url: '/help' },
      { name: 'contact', url: '/help/contact' },
      ...TOPICS.map(({ id }) => ({ name: `topic-${id}`, url: `/help/${id}` })),
    ],
  },
})
