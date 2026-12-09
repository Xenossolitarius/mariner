import { defineNavigator, resolveTarget } from 'mariner-fe/navigator'
import { attach, buoyHtml } from './src/buoy.js'
import './src/buoy.css'

// Server rendering with no framework (experimental). One module for both sides, touching no `window` or `document`
// until `mount` or `hydrate` runs: `render` gives the card's HTML on the server (a string, every value escaped),
// `hydrate` wires up the server's nodes in the browser without rendering them again, and `mount` puts the same HTML in
// a page the server did not render (`/?ssr=0`). `mount` sets `innerHTML`: a page with Trusted Types needs a policy for
// it, or nodes made with `createElement`, as `sail create --framework vanilla --ssr`'s template does
/** @type {import('mariner-fe/navigator').Navigator<import('./src/buoy.js').BuoyProps>} */
export const navigator = defineNavigator({
  mount(target, props = {}) {
    const element = resolveTarget(target)
    element.innerHTML = buoyHtml(props)
    return attach(element)
  },
  render(props = {}) {
    return Promise.resolve({ html: buoyHtml(props) })
  },
  hydrate(target) {
    return attach(resolveTarget(target))
  },
})
