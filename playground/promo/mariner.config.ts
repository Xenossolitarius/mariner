import { defineMarinerConfig } from 'mariner-fe'

// No framework: a banner of plain TypeScript and the DOM. Its text, colour and version come from the build's env
// (`MARINER_PROMO_*`, Vite's `import.meta.env`): `.env` is v1, `.env.v2` the second campaign, built with
// `sail build -n promo --mode v2` as a release of its own
export default defineMarinerConfig({
  mariner: 'promo',
})
