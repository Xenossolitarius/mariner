import { defineMarinerConfig } from 'mariner-fe'
import react from '@vitejs/plugin-react'

export default defineMarinerConfig({
  mariner: 'chaos',
  plugins: [react()],
  shared: ['react', 'react-dom'],
  // Rendered on the server too (experimental): `pnpm client:harbor:ssr` puts Mariner in front of Harbor's page. The
  // showcase, a static host, leaves it to the browser: nothing of it loads before it scrolls into view
  ssr: { prerender: false },
})
