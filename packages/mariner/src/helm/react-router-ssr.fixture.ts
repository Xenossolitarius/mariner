// The tests' React Router app rendered on the server (`react-router-server.test.ts`) and hydrated in the browser
// (`react-router.test.ts`) from the same HTML: what both sides must give. Not part of the package
import { createElement as h } from 'react'
import {
  Form,
  isRouteErrorResponse,
  Link,
  Outlet,
  type RouteObject,
  useActionData,
  useLoaderData,
  useRouteError,
} from 'react-router'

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

/** What the tests' error boundaries show: a thrown response's status and data, an Error's message */
const Caught = () => {
  const error = useRouteError()
  return h(
    'p',
    null,
    isRouteErrorResponse(error) ? `${error.status} ${String(error.data)}` : `error ${(error as Error).message}`,
  )
}

/** The orders app with an error boundary on the order route itself (`at: 'order'`) or on its layout (`at: 'layout'`) */
export const boundaryRoutes = (load: (id: string) => unknown, at: 'order' | 'layout', prefix = '/orders') => {
  const [layout] = orderRoutes(load, prefix) as [RouteObject & { children: RouteObject[] }]
  return [
    {
      ...layout,
      ...(at === 'layout' && { ErrorBoundary: Caught }),
      children: layout.children.map((child) =>
        child.id === 'order' && at === 'order' ? { ...child, ErrorBoundary: Caught } : child,
      ),
    },
  ] as RouteObject[]
}

/** The orders app whose order route is `lazy` (its loader, fallback and component loaded on first match) */
export const lazyRoutes = (load: (id: string) => unknown, prefix = '/orders') => {
  const [layout] = orderRoutes(load, prefix) as [RouteObject & { children: RouteObject[] }]
  return [
    {
      ...layout,
      children: layout.children.map((child) => {
        if (child.id !== 'order') return child
        const { loader, HydrateFallback, Component } = child
        return { id: 'order', path: ':id', lazy: async () => ({ loader, HydrateFallback, Component }) }
      }),
    },
  ] as RouteObject[]
}

/** The order route's boundary at `/shop/orders/7` showing a 404 its loader threw */
export const ORDER_404_HTML =
  '<section><a href="/shop/orders/8" data-discover="true">next</a><p>404 no order</p></section>'

/** That 404 as the hydration data carries it (React Router's own `statusText` for a thrown `data()`) */
export const ORDER_404_DATA = {
  loaderData: {},
  errors: {
    order: {
      status: 404,
      statusText: 'Internal Server Error',
      data: 'no order',
      internal: false,
      __type: 'RouteErrorResponse',
    },
  },
}

/**
 * A contact app: a form whose route's action is `act` (given the fields), a loader (`load`), its own error boundary; a
 * sent message's page (`/contact/:id`, a loader and no action), and a `lazy` route with the same action (`/lazy`)
 */
export const formRoutes = (act: (fields: FormData) => unknown, load: () => unknown = () => 'guest'): RouteObject[] => {
  const contact: RouteObject = {
    loader: async () => load(),
    action: async ({ request }) => act(await request.formData()),
    ErrorBoundary: Caught,
    HydrateFallback: () => h('p', null, 'Loading…'),
    Component: () => {
      const sent = useActionData() as { text: string } | undefined
      return h(
        'section',
        null,
        h(Form, { method: 'post' }, h('input', { name: 'message' }), h('button', null, 'Send')),
        h('p', null, `${useLoaderData() as string}: ${sent ? sent.text : 'nothing sent'}`),
      )
    },
  }
  return [
    { id: 'contact', path: '/contact', ...contact } as RouteObject,
    { id: 'sent', path: '/contact/:id', loader: contact.loader, Component: () => h('p', null, 'sent') },
    { id: 'lazy', path: '/lazy', lazy: async () => contact } as RouteObject,
  ]
}

/** The contact app at `/contact`, answering a form: the server's HTML, which the browser hydrates */
export const FORM_HTML =
  '<section><form data-discover="true" action="/contact" method="post"><input name="message"/><button>Send</button></form><p>guest: got hi</p></section>'

/** Its hydration data (`HelmServerData.router`) */
export const FORM_DATA = { loaderData: { contact: 'guest' }, actionData: { contact: { text: 'got hi' } } }
