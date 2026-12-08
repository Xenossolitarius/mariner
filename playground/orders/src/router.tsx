import { createHelmRouter, pageGuardsFirst } from 'mariner-fe/helm/react-router'
import { CartPage, CheckoutPage } from './checkout'
import { OrderList, OrderPage } from './pages'
import { loadOrder, loadShipping } from './data'

const Loading = () => <p className="orders orders-loading">Loading…</p>

// createBrowserRouter's twin on Helm. The routes are declared once, here: Mariner's build reads them (Helm's table,
// the manifest, the types of `helm('orders:order')` in every app; React Router's `id`s are the names). React
// Router keeps its loaders, its components and `<Link>`; at another app's URL it renders nothing. `/orders/cart` and
// `/orders/checkout` are static segments: Helm (and React Router) rank them above `/orders/:id`, so neither is an
// order's URL
export const router = createHelmRouter([
  { path: '/orders', id: 'list', Component: OrderList },
  { path: '/orders/cart', id: 'cart', Component: CartPage },
  {
    path: '/orders/checkout',
    id: 'checkout',
    loader: () => loadShipping(),
    Component: CheckoutPage,
    HydrateFallback: Loading,
  },
  {
    path: '/orders/:id',
    id: 'order',
    loader: ({ params }) => loadOrder(params.id),
    Component: OrderPage,
    HydrateFallback: Loading,
  },
])

// The page's guards (the checkout's, help's contact form's) are asked before React Router starts a navigation of its
// own: a refused one never renders, so the checkout keeps what was typed
pageGuardsFirst(router)
