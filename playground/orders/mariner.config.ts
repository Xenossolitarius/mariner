import { defineMarinerConfig } from 'mariner-fe'
import react from '@vitejs/plugin-react'
import { allOrders } from './src/data.ts'

export default defineMarinerConfig({
  mariner: 'orders',
  plugins: [react()],
  shared: ['react', 'react-dom'],
  // Rendered on the server too (experimental): `pnpm client:harbor:ssr` puts Mariner in front of Harbor's page. The
  // showcase, a static host, has the orders every visitor has as files (`sail build --prerender`). The cart and the
  // checkout are this tab's: the browser renders them
  ssr: {
    prerender: [
      { name: 'list', url: '/orders' },
      ...allOrders().map(({ id }) => ({ name: `order-${id}`, url: `/orders/${id}` })),
    ],
  },
})
