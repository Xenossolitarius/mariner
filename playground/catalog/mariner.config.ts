import { defineMarinerConfig } from 'mariner-fe'
import vue from '@vitejs/plugin-vue'
import { cargo } from './cargo.ts'

const { products } = await cargo()

export default defineMarinerConfig({
  mariner: 'catalog',
  plugins: [vue()],
  shared: ['vue'],
  // Rendered on the server too (experimental): `pnpm client:harbor:ssr` puts Mariner in front of Harbor's page. The
  // showcase, a static host, has the list and every product as files (`sail build --prerender`), one per page
  ssr: {
    prerender: [
      { name: 'list', url: '/catalog' },
      ...products.map(({ id }) => ({ name: `item-${id}`, url: `/catalog/${id}` })),
    ],
  },
  // The products (cargo.ts) are in the code: run once by `sail build`, whatever `--cargo` says
  cargo: { mode: 'build' },
})
