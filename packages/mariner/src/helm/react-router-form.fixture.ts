// The contact app (`formRoutes`) as a server module, for the tests of what carries a form to a route's action: the
// render service, the proxy, the page endpoint, Express, `sail dev`. Made once a scoped runtime is installed (a
// renderer does). Not part of the package
import { createElement as h } from 'react'
import { renderToString } from 'react-dom/server'
import { data, redirect, RouterProvider } from 'react-router'
import { createHelmRouter } from './react-router-server'
import { formRoutes } from './react-router-ssr.fixture'

const COOKIE = { headers: { 'Set-Cookie': 'flash=sent; Path=/' } }

/**
 * Its action: `go={url}` redirects there, anything else is answered `got {message}` (a file's name and text too), both
 * with the cookie `flash=sent`. `ran` hears each message
 */
export const formModule = (app: string, ran: string[]) => {
  const act = async (fields: FormData) => {
    const go = fields.get('go')
    const file = fields.get('file')
    const message =
      fields
        .getAll('message')
        .filter((one) => typeof one === 'string')
        .join('+') + (file instanceof File ? ` ${file.name}: ${await file.text()}` : '')
    ran.push(typeof go === 'string' ? `go ${go}` : message)
    return typeof go === 'string' ? redirect(go, COOKIE) : data({ text: `got ${message}` }, COOKIE)
  }
  const router = createHelmRouter(formRoutes(act), { app })
  return { navigator: { render: async () => ({ html: renderToString(h(RouterProvider, { router })) }) } }
}
