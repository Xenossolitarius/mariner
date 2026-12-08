import { defineNavigator, resolveTarget } from 'mariner-fe/navigator'
import { type HeaderProps, renderHeader } from './src/header'

export type { HeaderProps }

// A hand-written navigator (contract v2): each mount is one header with its own subscriptions, given back on unmount
export const navigator = defineNavigator<HeaderProps>({
  mount(target, props = {}) {
    return renderHeader(resolveTarget(target), props)
  },
})
