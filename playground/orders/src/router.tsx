import { createHelmRouter } from 'mariner-fe/helm/react-router'
import { OrderList, OrderPage } from './pages'
import { loadOrder } from './data'

// createBrowserRouter's twin on Helm. The routes are declared once, here: Mariner's build reads them (Helm's table,
// the manifest, the types of `helm('orders:order')` in every app; React Router's `id`s are the names). React
// Router keeps its loaders, its components and `<Link>`; at another app's URL it renders nothing
export const router = createHelmRouter([
  { path: '/orders', id: 'list', Component: OrderList },
  {
    path: '/orders/:id',
    id: 'order',
    loader: ({ params }) => loadOrder(params.id),
    Component: OrderPage,
    HydrateFallback: () => <p className="orders">Loading the order…</p>,
  },
])
