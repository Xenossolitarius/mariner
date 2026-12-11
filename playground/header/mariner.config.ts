import { defineMarinerConfig } from 'mariner-fe'

// No framework: the header is plain TypeScript and the DOM, on Helm (its links, the current section) and Lighthouse
// (the cart's count, the toasts), whose one copy per page Mariner shares without a `shared` entry
export default defineMarinerConfig({
  mariner: 'header',
  // Rendered on the server too (experimental): `pnpm client:harbor:ssr` puts Mariner in front of Harbor's page. The
  // showcase, a static host, builds Harbor client-only (HARBOR_CLIENT_ONLY=1: no server module published)
  ssr: process.env.HARBOR_CLIENT_ONLY !== '1',
})
