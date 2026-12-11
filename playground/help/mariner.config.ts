import { defineMarinerConfig } from 'mariner-fe'
import vue from '@vitejs/plugin-vue'

export default defineMarinerConfig({
  mariner: 'help',
  plugins: [vue()],
  shared: ['vue'],
  // Rendered on the server too (experimental): `pnpm client:harbor:ssr` puts Mariner in front of Harbor's page. The
  // showcase, a static host, builds Harbor client-only (HARBOR_CLIENT_ONLY=1: no server module published)
  ssr: process.env.HARBOR_CLIENT_ONLY !== '1',
})
