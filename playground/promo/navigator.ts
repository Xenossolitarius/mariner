import { defineNavigator, resolveTarget } from 'mariner-fe/navigator'
import { hydratePromo, promoHtml, renderPromo } from './src/promo'

// A hand-written navigator (contract v2) without props: the campaign is the build's (.env, .env.v2). Server rendering
// with no framework (experimental): `render` gives the banner's HTML as a string on the server, `hydrate` keeps the
// server's nodes in the browser
export const navigator = defineNavigator<Record<string, never>>({
  mount(target) {
    return renderPromo(resolveTarget(target))
  },
  render() {
    return Promise.resolve({ html: promoHtml() })
  },
  hydrate(target) {
    return hydratePromo(resolveTarget(target))
  },
})
