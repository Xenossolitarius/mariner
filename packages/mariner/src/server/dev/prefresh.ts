import type { Plugin } from 'vite'

/** The global prefresh keeps its runtime on (`self.__PREFRESH__`): its core sets it, its utils and every refreshed module read it */
export const PREFRESH_GLOBAL = '__PREFRESH__'

/** The global a dev server's prefresh uses: `__PREFRESH__` and the key, each character no identifier takes as `$` and its code */
export const prefreshGlobal = (key: string) =>
  `${PREFRESH_GLOBAL}${key.replace(/[^\w]/g, (character) => `$${character.charCodeAt(0).toString(16)}`)}`

/**
 * Preact's hot updates (prefresh, `@preact/preset-vite`) with several Vite servers on one page. prefresh keeps its
 * runtime on one global, `self.__PREFRESH__`, which its core sets as it loads: each app's Vite server serves a core
 * of its own, the last one loaded takes the global, and an app whose components registered with another core's
 * finds no instance to update (the edit is fetched, the page does not change). This plugin gives a dev server's
 * prefresh a global of its own (`prefreshGlobal(key)`: the app's name, a shared fleet's), in the core, its utils and
 * the code prefresh adds to each module: every text `__PREFRESH__` in a module of the browser's graph. Each core
 * hooks the Preact it imports (two apps sharing Preact: both hook it, each updating its own components). Nothing
 * for a server without prefresh: no module names the global
 */
export const scopedPrefresh = (key: string): Plugin => {
  const name = prefreshGlobal(key)
  return {
    name: 'mariner:scoped-prefresh',
    apply: 'serve',
    // After prefresh's own transform, which adds the code naming the global
    enforce: 'post',
    applyToEnvironment: (environment) => environment.config.consumer === 'client',
    transform: {
      filter: { code: PREFRESH_GLOBAL },
      handler: (code) => ({ code: code.replaceAll(PREFRESH_GLOBAL, name), map: null }),
    },
  }
}
