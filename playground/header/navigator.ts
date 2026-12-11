import { defineNavigator, resolveTarget } from 'mariner-fe/navigator'
import { type HeaderProps, headerHtml, hydrateHeader, renderHeader } from './src/header'

export type { HeaderProps }

// A hand-written navigator (contract v2): each mount is one header with its own subscriptions, given back on unmount.
// Server rendering with no framework (experimental): `render` gives the header's HTML as a string on the server, where
// nothing touches the DOM, and `hydrate` wires up the server's nodes in the browser without making them again
export const navigator = defineNavigator<HeaderProps>({
  mount(target, props = {}) {
    return renderHeader(resolveTarget(target), props)
  },
  render(props = {}) {
    return Promise.resolve({ html: headerHtml(props) })
  },
  hydrate(target, props = {}) {
    return hydrateHeader(resolveTarget(target), props)
  },
})
