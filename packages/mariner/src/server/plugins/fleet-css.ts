import { minifySync } from 'rolldown/utils'
import { isCSSRequest, type Plugin, type Rolldown } from 'vite'
import { FILES } from '../../constants'
import { STYLE_FILE } from '../../constants/render'
import { assetText, contentHash, shiftedMap, withLineAbove } from '../build/navigator-output'
import type { RawSourceMap } from '../link/sourcemap'
import { injectCssCode } from '../utils/csp'
import type { CssFileApi } from './css-file'

/** What a chunk imports, by the names chunks have while they are rendered */
type ChunkImports = Pick<Rolldown.RenderedChunk, 'imports' | 'dynamicImports'>

/** A line of code that adds the CSS to the page, unless the page links the CSS file of one of the apps */
const injectionOf = (css: string, apps: readonly string[]) =>
  `${minifySync('style.js', `(function(){${injectCssCode(JSON.stringify(css.trim()), {}, apps)}})()`).code.trim()}\n`

/** What Vite ends a built stylesheet with (its hash follows the CSS plugin's version), and takes out again later */
const VITE_MARKER = /\/\*\$vite\$:\d+\*\//g

/** The chunks an app loads, in the order they run: what each imports first, then the lazy ones */
const chunksOf = (chunks: Record<string, ChunkImports>, app: string) => {
  const found = new Set<string>()
  const seen = new Set<string>()
  const entries = [`${app}/${FILES.navigator}.js`]
  const visit = (file: string) => {
    if (seen.has(file) || !chunks[file]) return
    seen.add(file)
    for (const imported of chunks[file].imports) visit(imported)
    found.add(file)
    entries.push(...chunks[file].dynamicImports)
  }
  for (const file of entries) visit(file)
  return found
}

/**
 * The CSS of a shared fleet's build: each chunk adds the CSS of its own modules when it runs, so an app brings its
 * styles and those of the chunks it shares with others, whichever of the fleet's apps a page has.
 * (`vite-plugin-css-injected-by-js`, which an isolated app's build uses, puts a build's whole CSS into one entry.)
 *
 * A chunk of CSS alone (a stylesheet several apps import, or one in an `import()`) is one Vite would remove, with a
 * `<link>` on the page in its place: it stays a module, imported where the app imports it, so the page gets it once and
 * in the order of the imports.
 *
 * Server rendering (experimental), `rendered`: the fleet's `ssr` apps. Each gets the CSS of the chunks it loads, lazy
 * ones too, as a file as well (`{app}/style-[hash].css`, `cssFiles`' of an isolated app), and those chunks add nothing
 * on a page that links it
 */
export const fleetCss = (rendered: readonly string[] = []) => {
  const written = new Map<string, string>()
  /** Chunk → the file Vite wrote its modules' CSS to */
  const styles = new Map<string, string>()
  /** The chunks without code of their own */
  const codeless = new Set<string>()
  /** Chunk → its CSS */
  const css = new Map<string, string>()
  /** `ssr` app → the chunks it loads */
  let loaded: Map<string, Set<string>> | undefined
  const appsOf = (file: string) => rendered.filter((app) => loaded?.get(app)?.has(file))

  const api: CssFileApi = {
    files: (app) => (written.has(app) ? [written.get(app)!] : []),
    all: () => [...new Set(written.values())],
  }

  const collect: Plugin<CssFileApi> = {
    name: 'mariner-fleet-css',
    apply: 'build',
    enforce: 'post',
    api,
    renderStart() {
      loaded = undefined
      for (const state of [written, styles, codeless, css]) state.clear()
    },
    renderChunk(code, chunk, _options, { chunks }) {
      loaded ??= new Map(rendered.map((app) => [app, chunksOf(chunks, app)]))
      for (const file of chunk.viteMetadata?.importedCss ?? []) styles.set(chunk.fileName, file)
      if (!chunk.isEntry && chunk.exports.length === 0 && (!code || chunk.moduleIds.every(isCSSRequest))) {
        codeless.add(chunk.fileName)
      }
      return null
    },
    // The injection is not in the hash of the chunk's name: the CSS is (Vite's), the apps and the code here
    augmentChunkHash(chunk) {
      return styles.has(chunk.fileName) ? injectionOf('', appsOf(chunk.fileName)) : undefined
    },
    generateBundle: {
      // Before Vite removes the chunks of CSS alone
      order: 'pre',
      handler(_options, bundle) {
        for (const [chunk, file] of styles) {
          const asset = bundle[file]
          if (asset?.type !== 'asset') continue
          css.set(chunk, assetText(asset.source).replace(VITE_MARKER, ''))
          delete bundle[file]
        }
        for (const [app, files] of loaded ?? []) {
          const source = [...files].map((file) => css.get(file) ?? '').join('')
          if (!source) continue
          const fileName = `${app}/${STYLE_FILE}-${contentHash(source)}.css`
          this.emitFile({ type: 'asset', fileName, source })
          written.set(app, fileName)
        }
        for (const file of Object.values(bundle)) {
          if (file.type !== 'chunk' || !css.has(file.preliminaryFileName)) continue
          file.viteMetadata!.importedCss = new Set()
          if (!codeless.has(file.preliminaryFileName)) continue
          const source = injectionOf(css.get(file.preliminaryFileName)!, appsOf(file.preliminaryFileName))
          delete bundle[file.fileName]
          delete bundle[`${file.fileName}.map`]
          this.emitFile({ type: 'asset', fileName: file.fileName, source })
        }
      },
    },
  }
  const inject: Plugin = {
    name: 'mariner-fleet-css-injection',
    apply: 'build',
    enforce: 'post',
    generateBundle: {
      // After Vite's last changes to the code, which write the sourcemaps again
      order: 'post',
      handler(_options, bundle) {
        for (const file of Object.values(bundle)) {
          if (file.type !== 'chunk') continue
          const own = css.get(file.preliminaryFileName)
          if (!own) continue
          file.code = withLineAbove(injectionOf(own, appsOf(file.preliminaryFileName)), file.code)
          const map = bundle[`${file.fileName}.map`]
          if (map?.type !== 'asset') continue
          map.source = JSON.stringify(shiftedMap(JSON.parse(assetText(map.source)) as RawSourceMap))
        }
      },
    },
  }
  return { plugins: [collect, inject], api }
}
