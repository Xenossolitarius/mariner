// The tests' React Router app rendered on the server (`react-router-server.test.ts`) and hydrated in the browser
// (`react-router.test.ts`) from the same HTML: what both sides must give. Not part of the package
import { createElement as h } from 'react'
import { Link, Outlet, type RouteObject, useLoaderData } from 'react-router'

export type Order = { id: string; total: number }

/** An orders app: a layout with a link, a list, an order with a loader (`load`) and a hydration fallback */
export const orderRoutes = (load: (id: string) => unknown, prefix = '/orders'): RouteObject[] => [
  {
    id: 'layout',
    path: prefix,
    Component: () => h('section', null, h(Link, { to: `${prefix}/8` }, 'next'), h(Outlet)),
    children: [
      { index: true, id: 'list', Component: () => h('p', null, 'list') },
      {
        id: 'order',
        path: ':id',
        loader: async ({ params }) => load(params.id!),
        HydrateFallback: () => h('p', null, 'Loading…'),
        Component: () => {
          const order = useLoaderData() as Order
          return h('p', null, `order ${order.id} total ${order.total}`)
        },
      },
    ],
  },
]

/** The app at `/shop/orders/7` under the page base `/shop`: the server's HTML, which the browser hydrates */
export const ORDER_HTML =
  '<section><a href="/shop/orders/8" data-discover="true">next</a><p>order 7 total 42</p></section>'

/** Its hydration data (`HelmServerData.router`) */
export const ORDER_DATA = { loaderData: { order: { id: '7', total: 42 } } }
