import { defineMarinerConfig } from 'mariner-fe'
import react from '@vitejs/plugin-react'

// Server rendering's React app (experimental). `ssr: true`: `sail build` also writes its server module and its CSS
// file, and `sail dev`'s preview pages render it on the server and hydrate it. Its cargo is `inline` (per request in
// `sail serve`); a server-rendered page embeds it once and the browser reads that copy. React is shared by URL in the
// browser and bundled into the server module (React's edge build)
export default defineMarinerConfig({
  mariner: 'logbook',
  ssr: true,
  cargo: { mode: 'inline' },
  plugins: [react()],
  shared: ['react', 'react-dom'],
})
