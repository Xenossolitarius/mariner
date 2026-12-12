import type { Plugin } from 'vite'

/**
 * A component's props typed elsewhere (`import type { Props } from './types'`, `defineProps<Props>()`), with
 * TypeScript 7: Vue's compiler reads the type through TypeScript's JavaScript API, which 7 no longer has, and fails
 * the component. For an app with `@vitejs/plugin-vue`, what it needs of that API is given to it (`vue-typescript.ts`, a
 * chunk of its own, loaded only for such an app). With TypeScript 5 or 6 Vue uses the app's own, as before
 */
export const vueTypes = (): Plugin => ({
  name: 'mariner-vue-types',
  configResolved: {
    // After `vite:vue`'s own, which loads the app's compiler
    order: 'post',
    async handler({ plugins, root }) {
      const vue = plugins.find((plugin) => plugin.name === 'vite:vue')
      if (vue) (await import('./vue-typescript')).registerTypeScript(vue.api?.options?.compiler, root)
    },
  },
})
