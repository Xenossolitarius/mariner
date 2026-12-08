import { defineNavigator, resolveTarget } from 'mariner-fe/navigator'
import { renderPromo } from './src/promo'

// A hand-written navigator (contract v2) without props: the campaign is the build's (.env, .env.v2)
export const navigator = defineNavigator<Record<string, never>>({
  mount(target) {
    return renderPromo(resolveTarget(target))
  },
})
