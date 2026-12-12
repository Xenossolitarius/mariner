import type { Plugin, PluginOption } from 'vite'
import cssInjectedByJs from 'vite-plugin-css-injected-by-js'
import { STYLE_FILE } from '../../constants/render'
import { assetText, contentHash } from '../build/navigator-output'
import { injectCssCode } from '../utils/csp'

export type CssFileApi = {
  /** The app's CSS file, relative to the build's output dir (`style-[hash].css`, `{app}/style-[hash].css`); none without CSS */
  files: (app: string) => string[]
  /** Every app's, for the manifests of the others (a shared fleet's) to leave out */
  all: () => string[]
}

/**
 * Server rendering (experimental), the browser build of an isolated `ssr` app (a shared fleet's: `fleetCss`): its CSS
 * also as a file, `style-[hash].css`, which the renderer links (`<link rel="stylesheet" data-mariner-css="{app}">`),
 * and the injected `<style>` only on a page without such a link (a client-only island of the app stays styled). The
 * file is the CSS the build injects (every CSS asset, in the injection plugin's order). Returns the CSS plugins, used
 * in place of `cssInjectedByJs(CSS_INJECTION)` (this one first: it reads the CSS before the injection removes it), and
 * their api
 */
export const cssFiles = (app: string) => {
  let written: string | undefined
  const api: CssFileApi = {
    files: (name) => (written && name === app ? [written] : []),
    all: () => (written ? [written] : []),
  }
  const plugin: Plugin<CssFileApi> = {
    name: 'mariner-css-file',
    apply: 'build',
    enforce: 'post',
    api,
    generateBundle(_options, bundle) {
      written = undefined
      let css = ''
      for (const file of Object.values(bundle)) {
        if (file.type === 'asset' && file.fileName.endsWith('.css')) css += assetText(file.source)
      }
      if (!css) return
      written = `${STYLE_FILE}-${contentHash(css)}.css`
      this.emitFile({ type: 'asset', fileName: written, source: css })
    },
  }
  const plugins: PluginOption[] = [
    plugin,
    cssInjectedByJs({
      injectCode: (cssCode, options) => injectCssCode(cssCode, options, [app]),
      // The file written above stays a file
      cssAssetsFilterFunction: (asset) => asset.fileName !== written,
    }),
  ]
  return { plugins, api }
}
