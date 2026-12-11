import { defineMarinerConfig } from 'mariner-fe'

// No framework: a banner of plain TypeScript and the DOM. Its text, colour and version come from the build's env
// (`MARINER_PROMO_*`, Vite's `import.meta.env`): `.env` is v1, `.env.v2` the second campaign, built with
// `sail build -n promo --mode v2` as a release of its own
export default defineMarinerConfig({
  mariner: 'promo',
  // Rendered on the server too (experimental): `pnpm client:harbor:ssr` puts Mariner in front of Harbor's page. The
  // showcase, a static host, builds Harbor client-only (HARBOR_CLIENT_ONLY=1: no server module published)
  ssr: process.env.HARBOR_CLIENT_ONLY !== '1',
})
