import type { Plugin, PluginOption } from 'vite'
import cssInjectedByJs from 'vite-plugin-css-injected-by-js'
import { STYLE_FILE } from '../../constants/render'
import { contentHash } from '../build/navigator-output'
import { injectCssCode } from '../utils/csp'

export type CssFileApi = {
  /** The app's CSS file, relative to the build's output dir (`style-[hash].css`, `{app}/style-[hash].css`); none without CSS */
  files: (app: string) => string[]
  /** Every app's, for the manifests of the others (a shared fleet's) to leave out */
  all: () => string[]
}

/** An asset's text */
const textOf = (source: string | Uint8Array) => (typeof source === 'string' ? source : new TextDecoder().decode(source))

/**
 * Server rendering (experimental), the browser build of `ssr` apps: their CSS also as a file, `style-[hash].css` in each
 * app's dir, which the renderer links (`<link rel="stylesheet" data-mariner-css="{app}">`), and the injected `<style>`
 * only on a page without such a link (a client-only island of the app stays styled). The file is the CSS the build
 * injects (every CSS asset, in the injection plugin's order); a shared fleet's CSS is all injected from one entry (the
 * injection plugin's pick), so each `ssr` app's file is the fleet's CSS and the injection skips with any of their links. `prefix(app)`: the app's dir in
 * the build's output dir (`''` isolated, `{app}/` in a fleet). Returns the CSS plugins, used in place of
 * `cssInjectedByJs(CSS_INJECTION)` (this one first: it reads the CSS before the injection removes it), and their api
 */
export const cssFiles = (apps: string[], prefix: (app: string) => string) => {
  const written = new Map<string, string>()
  const api: CssFileApi = {
    files: (app) => (written.has(app) ? [written.get(app)!] : []),
    all: () => [...new Set(written.values())],
  }
  const plugin: Plugin<CssFileApi> = {
    name: 'mariner-css-file',
    apply: 'build',
    enforce: 'post',
    api,
    generateBundle(_options, bundle) {
      written.clear()
      let css = ''
      for (const file of Object.values(bundle)) {
        if (file.type === 'asset' && file.fileName.endsWith('.css')) css += textOf(file.source)
      }
      if (!css) return
      const name = `${STYLE_FILE}-${contentHash(css)}.css`
      for (const app of apps) {
        const fileName = `${prefix(app)}${name}`
        this.emitFile({ type: 'asset', fileName, source: css })
        written.set(app, fileName)
      }
    },
  }
  const plugins: PluginOption[] = [
    plugin,
    cssInjectedByJs({
      injectCode: (cssCode, options) => injectCssCode(cssCode, options, apps),
      // The files written above stay files
      cssAssetsFilterFunction: (asset) => !api.all().includes(asset.fileName),
    }),
  ]
  return { plugins, api }
}
