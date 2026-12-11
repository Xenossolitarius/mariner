import type { Plugin } from 'vite'

/** An import of Lit's adapter (`mariner-fe/navigator/lit`), as an app's navigator makes it */
const LIT_ADAPTER = /\bfrom\s*["']mariner-fe\/navigator\/lit["']|\bimport\s*["']mariner-fe\/navigator\/lit["']/

/**
 * Lit has no hot update, and a Lit app's modules may name nothing of Vite's HMR (no framework plugin, no CSS file):
 * its Vite server's client would never load on the page, and an edit would change nothing until the page is loaded
 * again by hand. In `sail dev`'s browser modules, a module importing Lit's adapter (the navigator) names
 * `import.meta.hot`, so Vite loads its client there; it accepts nothing: an edit loads the page again (in the preview
 * pages, rendered on the server with the new code)
 */
export const litReloads = (): Plugin => ({
  name: 'mariner:lit-reloads',
  apply: 'serve',
  applyToEnvironment: (environment) => environment.config.consumer === 'client',
  transform: {
    filter: { id: { exclude: /[\\/]node_modules[\\/]/ }, code: 'mariner-fe/navigator/lit' },
    handler(code) {
      if (!LIT_ADAPTER.test(code)) return null
      // Appended: no code moves, the module's map stands
      return { code: `${code}\n// sail dev: Lit's apps load the page again on an edit\nimport.meta.hot\n`, map: null }
    },
  },
})
