import { transform } from 'rolldown/utils'
import type { Plugin } from 'vite'

/** Vite puts these into a module itself, client or not */
const VITES_OWN = /^import\.meta\.(?:env|hot)(?:\.|$)/

/** The names of a `define` with their values as code: a string is an expression, as Vite takes it */
const expressions = (define: Record<string, unknown> | undefined): Record<string, string> =>
  Object.fromEntries(
    Object.entries(define ?? {})
      .filter(([name]) => !VITES_OWN.test(name))
      .map(([name, value]) => [name, typeof value === 'string' ? value : (JSON.stringify(value) ?? 'undefined')]),
  )

/** Finds one of the names in a module's code (`process.env.PLACE` also as `process.env?.PLACE`) */
const anyOf = (names: string[]) =>
  new RegExp(names.map((name) => name.replace(/[$()*+?[\\\]^{|}]/g, '\\$&').replaceAll('.', '\\??\\.')).join('|'))

/** npm packages: served under a version that stays in the browser's cache, so their values are the optimizer's */
const PACKAGES = /[\\/]node_modules[\\/]|[?&]v=/

/**
 * An app's `define` in `sail dev`: each name replaced in the app's browser modules, as a build replaces it. Vite leaves
 * the names in the code there and has its client set them as globals of the page. That fails on a page of apps: one
 * without a framework plugin or a CSS file never loads its Vite server's client, so it has none of its names, and of
 * two apps that define one name the last one loaded gives both its value.
 *
 * In the npm packages Vite pre-bundles, its optimizer replaces them: its options are part of the packages' version, so
 * a changed value is a new URL
 */
export const appDefine = (): Plugin => ({
  name: 'mariner:define',
  apply: 'serve',
  // After the plugins that add names (Vue's flags), and over JavaScript: what they made of a module
  enforce: 'post',
  config(config) {
    const define = expressions(config.define)
    if (Object.keys(define).length === 0) return undefined
    return { optimizeDeps: { rolldownOptions: { transform: { define } } } }
  },
  applyToEnvironment({ config }) {
    const own = expressions(config.define)
    if (config.consumer !== 'client' || Object.keys(own).length === 0) return false
    // For a `define` of `process.env` itself: NODE_ENV stays, as in a build
    const nodeEnv = JSON.stringify(process.env.NODE_ENV || config.mode)
    const define = {
      'process.env.NODE_ENV': nodeEnv,
      'global.process.env.NODE_ENV': nodeEnv,
      'globalThis.process.env.NODE_ENV': nodeEnv,
      ...own,
    }
    return {
      name: 'mariner:define',
      transform: {
        filter: { id: { exclude: PACKAGES }, code: anyOf(Object.keys(own)) },
        async handler(code, id) {
          const result = await transform(id, code, {
            lang: 'js',
            sourceType: 'module',
            define,
            sourcemap: true,
            tsconfig: false,
          })
          if (result.errors.length > 0) throw new AggregateError(result.errors, result.errors[0]!.message)
          return { code: result.code, map: result.map ?? null }
        },
      },
    }
  },
})
