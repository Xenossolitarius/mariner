import { defineMarinerConfig } from 'mariner-fe'

// Server rendering with no framework (experimental): `ssr: true` builds a server module from the same navigator, whose
// `render` returns the card's HTML as a string (src/buoy.js). Its cargo runs per page view (`runtime`) and the page
// embeds it once. Nothing shared: there is no framework to share
export default defineMarinerConfig({
  mariner: 'buoy',
  ssr: true,
  cargo: { mode: 'runtime' },
})
