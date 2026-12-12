// The route trees the server and browser tests of TanStack Router share (server rendering, experimental). A tree is
// made per call: `createHelmRouter` prepares the one it is given (its root's component, the elsewhere route)
import {
  createRootRoute,
  createRoute,
  type ErrorComponentProps,
  Link,
  Outlet,
  redirect,
  useLoaderData,
} from '@tanstack/react-router'
import { createElement as h } from 'react'

export type Order = { id: string; total: number }

/** The order route's component: its loader's data */
const OrderView = () => {
  const order = useLoaderData({ from: '/orders/$orderId' }) as Order
  return h('p', null, `order ${order.id} total ${order.total}`)
}

/** The order route's error component: what its loader threw */
const OrderError = ({ error }: ErrorComponentProps) =>
  h('p', { role: 'alert' }, `failed: ${error instanceof Error ? error.message : String(error)}`)

/**
 * An orders app's tree: a layout with a link home and one to order 3, an index, an order with a loader (`load`) and
 * an error component, `gone` redirecting to order 1 in its `beforeLoad`, and `about` with no loader
 */
export const orderTree = (load: (id: string) => unknown) => {
  const root = createRootRoute({
    component: () =>
      h(
        'main',
        null,
        h(Link, { to: '/' }, 'home'),
        // Not a registered router's tree: the link's params are not typed by its routes
        h(Link, { to: '/orders/$orderId', params: { orderId: '3' } as never }, 'order 3'),
        h(Outlet),
      ),
  })
  const index = createRoute({ getParentRoute: () => root, path: '/', component: () => h('p', null, 'orders') })
  const order = createRoute({
    getParentRoute: () => root,
    path: '/orders/$orderId',
    loader: ({ params }) => load(params.orderId) as Promise<Order>,
    component: OrderView,
    errorComponent: OrderError,
  })
  const gone = createRoute({
    getParentRoute: () => root,
    path: '/gone',
    beforeLoad: () => {
      throw redirect({ to: '/orders/$orderId', params: { orderId: '1' } })
    },
  })
  const about = createRoute({ getParentRoute: () => root, path: '/about', component: () => h('p', null, 'about') })
  return root.addChildren([index, order, gone, about])
}

/** What the server renders of `orderTree` at `/shop/orders/7` under the page base `/shop` (order 7, total 42) */
export const ORDER_HTML =
  '<main><a href="/shop/">home</a><a href="/shop/orders/3">order 3</a><!--$--><p>order 7 total 42</p><!--/$--></main>'

/** What it renders at `/shop/orders/8` when the loader threw `TypeError('no such order')`: the error component */
export const ORDER_ERROR_HTML =
  '<main><a href="/shop/">home</a><a href="/shop/orders/3">order 3</a><!--$--><p role="alert">failed: no such order</p><!--/$--></main>'

/** The matches the server sends with `ORDER_HTML` (`u`, the time, as `at`) */
export const orderMatches = (at = 1) => [
  { i: '__root__#', r: '__root__', u: at, s: 'success', ssr: true },
  {
    i: '#orders#$orderId#orders#7',
    r: '/orders/$orderId',
    u: at,
    s: 'success',
    l: { id: '7', total: 42 },
    ssr: true,
  },
]

/** The matches the server sends with `ORDER_ERROR_HTML` */
export const orderErrorMatches = (at = 1) => [
  { i: '__root__#', r: '__root__', u: at, s: 'success', ssr: true },
  {
    i: '#orders#$orderId#orders#8',
    r: '/orders/$orderId',
    u: at,
    s: 'error',
    e: { __type: 'Error', name: 'TypeError', message: 'no such order' },
    ssr: true,
  },
]
