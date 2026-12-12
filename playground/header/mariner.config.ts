import { defineMarinerConfig } from 'mariner-fe'

// What Harbor's page gives it (client/harbor/index.html): the showcase's build checks that they are the same
const props = { brand: 'Harbor', tagline: "Ship's chandlery · instruments and fittings since 1852" }

// No framework: the header is plain TypeScript and the DOM, on Helm (its links, the current section) and Lighthouse
// (the cart's count, the toasts), whose one copy per page Mariner shares without a `shared` entry
export default defineMarinerConfig({
  mariner: 'header',
  // Rendered on the server too (experimental): `pnpm client:harbor:ssr` puts Mariner in front of Harbor's page. The
  // showcase, a static host, has it as files (`sail build --prerender`), one per section: the current one is marked
  ssr: {
    prerender: [
      { name: 'catalog', url: '/catalog', props },
      { name: 'orders', url: '/orders', props },
      { name: 'cart', url: '/orders/cart', props },
      { name: 'checkout', url: '/orders/checkout', props },
      { name: 'help', url: '/help', props },
    ],
  },
})
