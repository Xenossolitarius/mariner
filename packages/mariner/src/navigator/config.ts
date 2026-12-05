import type { Navigator } from './adapters'

/** What `defineNavigator` takes: a navigator, with any other members it wants */
export type NavigatorOptions = Navigator

/** Types a hand-written navigator (`mount(id)` gets `id: string`); returns it unchanged */
export const defineNavigator = <T extends NavigatorOptions>(navigator: T): T => navigator
