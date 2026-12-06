import path from 'node:path'
import { FILES } from '../../constants'
import { MIME_TYPES } from '../utils/mime'

/**
 * The host template: `mariner.host.html`, the host site's layout (header, footer, global CSS) the preview
 * pages render the apps in, so they show what the apps look like on the real site, and CSS leaking
 * between the apps and the site shows too. One per workspace, in the directory `sail` runs from (next to
 * `fleet.config.json`): `sail serve --preview` reads only a build, never an app's config, and a page of
 * several apps has one layout.
 */
export const hostTemplateFile = (cwd = process.cwd()) => path.join(cwd, FILES.hostTemplate)

/** Where the islands go in the template: `<!-- mariner -->` */
export const PLACEHOLDER = '<!-- mariner -->'
const PLACEHOLDER_PATTERN = /<!--\s*mariner\s*-->/i

/** The template has a `<!-- mariner -->` placeholder */
export const hasPlaceholder = (html: string) => PLACEHOLDER_PATTERN.test(html)

export type ShellParts = {
  /** At the top of `<head>`: the dev scripts (importmap.js, the panel, the island runtime) */
  head: string
  /** At the placeholder: the islands */
  islands: string
  /** Before `</body>`: the panel */
  body: string
}

/** The last match of a pattern (a document's closing `</body>`) */
const lastIndex = (html: string, pattern: RegExp) => {
  let index = -1
  for (const match of html.matchAll(new RegExp(pattern.source, `${pattern.flags.replace('g', '')}g`))) {
    index = match.index
  }
  return index
}

const insertAt = (html: string, index: number, text: string) => html.slice(0, index) + text + html.slice(index)

/**
 * Puts the preview into a template: `head` right after `<head>` (before the template's own scripts; after
 * `<html>` or the doctype when it has no `<head>`, where the parser opens one), the islands in place of
 * `<!-- mariner -->`, `body` before the last `</body>`. Without a placeholder the islands go before
 * `</body>` (`placeholder: false`, for the warning); without `</body>`, at the end
 */
export const injectIntoTemplate = (template: string, parts: ShellParts) => {
  let html = template
  const placeholder = PLACEHOLDER_PATTERN.exec(html)
  if (placeholder) {
    html = html.slice(0, placeholder.index) + parts.islands + html.slice(placeholder.index + placeholder[0].length)
  }

  const closeBody = lastIndex(html, /<\/body\s*>/i)
  const end = (placeholder ? '' : parts.islands) + parts.body
  html = closeBody === -1 ? html + end : insertAt(html, closeBody, end)

  const open = /<head(?:\s[^>]*)?>/i.exec(html) ?? /<html(?:\s[^>]*)?>/i.exec(html) ?? /<!doctype[^>]*>/i.exec(html)
  html = open ? insertAt(html, open.index + open[0].length, parts.head) : parts.head + html

  return { html, placeholder: !!placeholder }
}

/** A URL relative to the document (`host.css`, `./img/logo.png`): not absolute, root-relative, a fragment or a query */
const isRelative = (url: string) => url !== '' && !/^(?:[a-z][a-z\d+.-]*:|\/|#|\?)/i.test(url)

const URL_ATTRIBUTE = /(\s(?:src|href|poster)\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi

/** Tags whose URLs load something (`a` and `area` navigate: their links stay as they are) */
const TAG = /<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>|<([a-z][\w:-]*)(?:\s[^>]*)?>/gi

/**
 * Calls `rewrite` with each relative URL the template loads (`src`, `href` and `poster` of tags that load
 * something), and puts what it returns in its place. Comments, inline scripts and styles, links (`<a>`,
 * `<area>`), root-relative and absolute URLs are left out
 */
const replaceTemplateUrls = (html: string, rewrite: (url: string) => string) =>
  html.replace(TAG, (tag: string, raw: string | undefined, name: string | undefined) => {
    if (tag.startsWith('<!--')) return tag
    if (name && /^(?:a|area)$/i.test(name)) return tag
    // A script or a style: only its opening tag, never its code
    const end = raw ? tag.indexOf('>') + 1 : tag.length
    const open = tag
      .slice(0, end)
      .replace(URL_ATTRIBUTE, (attribute: string, prefix: string, double?: string, single?: string, bare?: string) => {
        const url = double ?? single ?? bare ?? ''
        if (!isRelative(url)) return attribute
        const quote = single !== undefined ? "'" : '"'
        return `${prefix}${quote}${rewrite(url.replace(/^\.\//, ''))}${quote}`
      })
    return open + tag.slice(end)
  })

/**
 * Points the template's relative URLs at its folder: `<link href="host.css">` loads
 * `/{rootBase}/_preview/@host/host.css`. Only `src`, `href` and `poster` of tags that load something;
 * comments, inline scripts and styles, links (`<a>`, `<area>`), root-relative and absolute URLs stay as
 * they are
 */
export const rewriteTemplateUrls = (html: string, base: string) => replaceTemplateUrls(html, (url) => `${base}/${url}`)

/** The files the template loads by relative URL (`assets/site.js`), decoded, without query or fragment */
export const templateFiles = (html: string) => {
  const files = new Set<string>()
  replaceTemplateUrls(html, (url) => {
    const path = url.replace(/[?#].*$/, '')
    try {
      files.add(decodeURIComponent(path))
    } catch {
      files.add(path)
    }
    return url
  })
  return files
}

/** What a stylesheet loads (`url()`, `@import`) and a page shows: served whether or not the template names it */
const STATIC_ASSET =
  /\.(?:css|svg|png|jpe?g|gif|webp|avif|ico|bmp|woff2?|ttf|otf|eot|mp3|wav|ogg|flac|aac|mp4|webm|mov)$/i

/**
 * The file `@host/{file}` names in the template's folder, or `null` when it is not one to serve. Styles,
 * images, fonts and media are served (a stylesheet loads them by URLs the template does not name); any
 * other type (scripts, JSON, HTML) only when the template names it (`referenced`, from `templateFiles`).
 * Never a path out of the folder, a dot file or folder (`.env`, `.git`), `node_modules`, or a type the
 * servers do not send (source code, keys). The folder is the workspace's, so this is what keeps the rest
 * of it (configs, cargo files) unserved
 */
export const hostAssetFile = (dir: string, file: string, referenced: ReadonlySet<string> = new Set()) => {
  const segments = file.split('/')
  if (segments.some((segment) => segment === '' || segment.startsWith('.') || segment === 'node_modules')) return null
  if (!(path.extname(file).toLowerCase() in MIME_TYPES)) return null
  if (!STATIC_ASSET.test(file) && !referenced.has(file)) return null
  const resolved = path.resolve(dir, ...segments)
  return resolved.startsWith(dir + path.sep) ? resolved : null
}
