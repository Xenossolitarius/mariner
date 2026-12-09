import { FILES } from '../../constants'
import type { AnyProps } from '../../navigator/types'
import { PANEL_TAG, PREVIEW_ATTRIBUTE, type PanelConfig, type PanelSsr } from '../../preview/shared'
import { escapeHtml } from '../utils/html'
import { hostBase, previewBase, previewPagePath } from './routes'
import { injectIntoTemplate, PLACEHOLDER, rewriteTemplateUrls } from './template'

/** One `<mariner-island>` of a preview page */
export type PreviewIsland = {
  /** Its element id: `mariner-preview-{app}-{n}` */
  id: string
  /** The app */
  name: string
  /** Its first props (the panel edits them) */
  props: AnyProps
  /**
   * More attributes of the island. Server rendering (`sail dev`) marks an island holding the app's server HTML
   * here (`ssr`), so it hydrates instead of mounting
   */
  attributes?: Record<string, string>
}

export type PreviewPageOptions = {
  /** `/{rootBase}` (`''` without one) */
  root: string
  /** The apps on the page, in order */
  apps: string[]
  /**
   * The page's Helm base: its own path as the request had it (`previewRoute`'s `base`), the panel sets it before
   * the apps load. Default: the page of these apps (`/_preview/app1,app3`)
   */
  helmBase?: string
  /** Every app there is to preview (the panel links them) */
  available: string[]
  /** `sail dev`, or `sail serve --preview` */
  mode: PanelConfig['mode']
  /** `importmap.js` first in `<head>`: always in dev, and serving an `--import-map` build */
  importMap: boolean
  /** The host template's HTML; none: the built-in page */
  template?: string | null
  /** The template's version (`templateVersion`): the panel's event stream names it, so a save it has reloads nothing */
  templateVersion?: string
  /** The page's islands (default: `previewIslands(apps)`) */
  islands?: PreviewIsland[]
  /**
   * What each island holds until its app mounts: a fallback line by default. Server rendering (`sail dev`) fills it
   * with the app's server HTML, which the island then hydrates (with `attributes.ssr`)
   */
  content?: (island: PreviewIsland) => string
  /** More of `<head>`, after the preview's scripts: server rendering's CSS links and embedded cargo */
  head?: string
  /** Server rendering on the page, for the panel (`sail dev`, a page with an app built with `ssr: true`) */
  ssr?: PanelSsr
}

/** Islands of each app a page may have (`?instances=`) */
export const MAX_INSTANCES = 8

/** The islands of a page: `instances` per app (1 to {@link MAX_INSTANCES}), `{}` props */
export const previewIslands = (apps: string[], instances = 1): PreviewIsland[] => {
  const count = Math.min(Math.max(Math.trunc(instances) || 1, 1), MAX_INSTANCES)
  return apps.flatMap((name) =>
    Array.from({ length: count }, (_, i) => ({ id: `mariner-preview-${name}-${i + 1}`, name, props: {} })),
  )
}

/** What an island holds until its app mounts, by default */
export const islandFallback = (island: PreviewIsland) => `<p>Loading ${escapeHtml(island.name)}…</p>`

/** An island's tag: what a backend template writes, plus the id and the attribute the panel finds it by */
export const renderIsland = (island: PreviewIsland, content: (island: PreviewIsland) => string = islandFallback) => {
  const props = Object.keys(island.props).length > 0 ? ` props="${escapeHtml(JSON.stringify(island.props))}"` : ''
  const attributes = Object.entries(island.attributes ?? {})
    .map(([name, value]) => (value === '' ? ` ${name}` : ` ${name}="${escapeHtml(value)}"`))
    .join('')
  return (
    `<mariner-island id="${escapeHtml(island.id)}" name="${escapeHtml(island.name)}" ${PREVIEW_ATTRIBUTE}="${escapeHtml(island.name)}"` +
    `${props}${attributes}>${content(island)}</mariner-island>`
  )
}

/**
 * The nonce of a host template's `<meta property="csp-nonce" nonce="…">` (Vite's convention): a template
 * with a Content Security Policy gets the preview's scripts with it
 */
export const templateNonce = (html: string | null | undefined) => {
  for (const [tag] of html?.matchAll(/<meta\b[^>]*>/gi) ?? []) {
    if (!/\bproperty\s*=\s*["']?csp-nonce\b/i.test(tag)) continue
    const nonce = /\bnonce\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag)
    if (nonce) return nonce[1] ?? nonce[2] ?? nonce[3]
  }
  return undefined
}

/**
 * The scripts at the top of `<head>`, in order: `importmap.js` (a classic script: the dev import map and
 * React's preamble run before any module), the panel (a module before the island runtime, so it hears an
 * island that fails as it upgrades), the island runtime. The tags a host page has, plus the panel; with the
 * template's CSP nonce, when it has one
 */
export const previewHead = (root: string, importMap: boolean, nonce?: string) => {
  const attribute = nonce ? ` nonce="${escapeHtml(nonce)}"` : ''
  return [
    importMap ? `<script src="${root}/${FILES.importMap}.js"${attribute}></script>` : '',
    `<script type="module" src="${previewBase(root)}/@panel.js"${attribute}></script>`,
    `<script type="module" src="${root}/${FILES.island}"${attribute}></script>`,
  ]
    .filter(Boolean)
    .map((tag) => `\n${tag}`)
    .join('')
}

/** The panel's element, its settings in `config` */
export const previewPanel = (config: PanelConfig) =>
  `\n<${PANEL_TAG} config="${escapeHtml(JSON.stringify(config))}"></${PANEL_TAG}>\n`

/**
 * The built-in page, without a host template: the islands in a `<main>`. Its only CSS is for its own
 * elements (an app's CSS may restyle the body; the page's never restyles an app)
 */
export const builtInShell = (apps: string[]) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(apps.join(', '))} · Mariner preview</title>
<style>
.mariner-preview { display: block; width: 100%; }
.mariner-preview > mariner-island { display: block; margin: 1rem 0; }
</style>
</head>
<body>
<main class="mariner-preview">${PLACEHOLDER}</main>
</body>
</html>
`

/**
 * A preview page: the host template (its relative URLs pointed at `@host/`) or the built-in page, with the
 * scripts at the top of `<head>`, each app as `<mariner-island>` at the placeholder, the panel before
 * `</body>`. `placeholder` is false for a template without one (its islands went before `</body>`)
 */
export const renderPreviewPage = (options: PreviewPageOptions) => {
  const islands = options.islands ?? previewIslands(options.apps)
  const shell = options.template
    ? rewriteTemplateUrls(options.template, hostBase(options.root))
    : builtInShell(options.apps)
  const config: PanelConfig = {
    mode: options.mode,
    base: previewBase(options.root),
    helmBase: options.helmBase ?? previewPagePath(options.root, options.apps),
    apps: options.apps,
    available: options.available,
    ...(options.templateVersion !== undefined && { template: options.templateVersion }),
    ...(options.ssr && { ssr: options.ssr }),
  }
  return injectIntoTemplate(shell, {
    head: previewHead(options.root, options.importMap, templateNonce(options.template)) + (options.head ?? ''),
    islands: `\n${islands.map((island) => renderIsland(island, options.content)).join('\n')}\n`,
    body: previewPanel(config),
  })
}

/** The page for names no app has: a 404 linking the apps there are */
export const renderUnknownApps = (root: string, unknown: string[], available: string[]) => `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>No such app · Mariner preview</title></head>
<body>
<h1>No app named ${unknown.map((name) => `<code>${escapeHtml(name)}</code>`).join(', ')}</h1>
<p>${
  available.length > 0
    ? `Preview ${available.map((app) => `<a href="${previewBase(root)}/${encodeURIComponent(app)}">${escapeHtml(app)}</a>`).join(', ')}, or <a href="${previewBase(root)}">all of them</a>.`
    : 'No app is running.'
}</p>
</body>
</html>
`
