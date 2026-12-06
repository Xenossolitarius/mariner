import type { AnyProps, Navigator } from './types'

/** What `defineNavigator` takes: a navigator, with any other members it wants */
export type NavigatorOptions<Props extends object = AnyProps> = Navigator<Props>

/**
 * Types a hand-written navigator and returns it unchanged. `defineNavigator({ mount(target, props) { … } })`
 * keeps the navigator's own type (members beyond `mount` included; props as `mount` annotates them), and
 * `defineNavigator<Props>({ … })` types `props` as `Props`. `mount` must return the mounted instance's
 * `{ update, unmount }`
 */
export function defineNavigator<T extends NavigatorOptions>(navigator: T): T
export function defineNavigator<Props extends object>(navigator: NavigatorOptions<Props>): Navigator<Props>
export function defineNavigator(navigator: NavigatorOptions): NavigatorOptions {
  return navigator
}
