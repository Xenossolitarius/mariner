import { defineMarinerConfig } from 'mariner-fe'
import vue from '@vitejs/plugin-vue'

// Server rendering's Vue app (experimental). `ssr: true`: `sail build` also writes its server module and its CSS file,
// and `sail dev`'s preview pages render it on the server and hydrate it. Its cargo runs per page view (`runtime`) and
// the page embeds it once; Vue is shared by URL in the browser and bundled into the server module; the wave is a file
// (no inlining), so its URL is in the server's HTML too
export default defineMarinerConfig({
  mariner: 'tides',
  ssr: true,
  cargo: { mode: 'runtime' },
  plugins: [vue()],
  shared: ['vue'],
  build: { assetsInlineLimit: 0 },
})
