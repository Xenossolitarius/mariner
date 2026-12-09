import { CSS_LINK_ATTRIBUTE } from '../../constants/render'

/**
 * Content Security Policy: what Mariner's own scripts do on a page with a strict policy (`script-src
 * 'nonce-…' 'strict-dynamic'`, `style-src 'nonce-…'`, `require-trusted-types-for 'script'`). Modules a trusted
 * script loads are trusted with `'strict-dynamic'`, but an element a script inserts with code of its own (an
 * import map, a `<style>`) needs the page's nonce. Mariner reads it as Vite does (`html.cspNonce`): from
 * `<meta property="csp-nonce" nonce="…">`; without one, from `window.__MARINER__.nonce` (the page sets it),
 * else from the script running (`document.currentScript`, a classic script; the island runtime and the
 * preview panel, modules, look for the `<script>` whose `src` is their own URL), else the first script with a
 * nonce. Under Trusted Types the import map's text goes in through the `mariner` policy
 */

/** The meta tag the nonce is read from (Vite's convention) */
export const CSP_NONCE_META = 'meta[property="csp-nonce"]'

/**
 * ES5 (for the classic scripts and the inline code Mariner generates), inside a function: `var nonce`, the
 * page's nonce or `''`: the meta tag's, `window.__MARINER__.nonce`, the running classic script's, the first
 * script's with one. The `nonce` property first: a browser hides the attribute once the page has a policy
 */
export const NONCE_LINES = [
  `  var nonceMeta = document.querySelector(${JSON.stringify(CSP_NONCE_META)})`,
  "  var noncePage = typeof window != 'undefined' && window.__MARINER__",
  "  var nonce = (nonceMeta && (nonceMeta.nonce || nonceMeta.getAttribute('nonce') || nonceMeta.content)) ||",
  "    (noncePage && noncePage.nonce) || (document.currentScript && document.currentScript.nonce) || ''",
  '  if (!nonce) {',
  "    var nonced = document.querySelector('script[nonce]')",
  "    nonce = (nonced && (nonced.nonce || nonced.getAttribute('nonce'))) || ''",
  '  }',
]

/** One expression: the page's nonce, or `''` (the same as {@link NONCE_LINES}, for code on one line) */
export const NONCE_EXPRESSION = `(function () {\n${NONCE_LINES.join('\n')}\n  return nonce\n})()`

/**
 * The Trusted Types policy Mariner's scripts create for the script text they insert: the import map's (an
 * inline `<script type="importmap">`, every `importmap.js`), and in `sail dev` the inline module importing
 * React's refresh runtimes. A page that requires Trusted Types (`require-trusted-types-for 'script'`) allows
 * it with `trusted-types mariner`. Nothing else Mariner puts on a page reaches a sink: the overlay loads with
 * `import()` (no script URL), the island runtime, the overlay and the preview panel build their elements with
 * the DOM (no HTML strings), and the apps' `<style>` is no script
 */
export const TRUSTED_TYPES_POLICY = 'mariner'

/**
 * ES5, inside a function: `trustedScript(text)`, the text as a `TrustedScript` of the {@link TRUSTED_TYPES_POLICY}
 * policy where the browser has Trusted Types (the policy made on the first call, once per script), else the
 * text. A page whose policy does not allow the name (or has a `mariner` policy already, without
 * `'allow-duplicates'`) gets the text, with a warning: under `require-trusted-types-for 'script'` the browser
 * then refuses it, unless the page's default policy takes it. A function: a bundle that never writes a map
 * script (the build worker, for the CSS injection) keeps none of it
 */
export const trustedScriptLines = () => [
  '  var trustedPolicy',
  '  function trustedScript(text) {',
  '    if (trustedPolicy === undefined) {',
  '      trustedPolicy = null',
  '      var types = window.trustedTypes',
  '      if (types && types.createPolicy) {',
  '        try {',
  `          trustedPolicy = types.createPolicy(${JSON.stringify(TRUSTED_TYPES_POLICY)}, { createScript: function (s) { return s } })`,
  '        } catch (e) {',
  `          console.warn(${JSON.stringify(`Mariner: no Trusted Types policy "${TRUSTED_TYPES_POLICY}" (allow it with trusted-types ${TRUSTED_TYPES_POLICY}):`)}, e)`,
  '        }',
  '      }',
  '    }',
  '    return trustedPolicy ? trustedPolicy.createScript(text) : text',
  '  }',
]

type StyleAttributes = Record<string, string | (() => string)>

/**
 * The code `vite-plugin-css-injected-by-js` puts in a chunk to add its CSS (its `injectCode`): a `<style>`
 * with the page's nonce, so a policy of `style-src 'nonce-…'` applies it. Its default reads the meta tag's
 * `content` only (`useStrictCSP`), which Vite's convention leaves empty. `linked` (server rendering, an `ssr` app's
 * build): the apps whose CSS file a page may link (`<link data-mariner-css="{app}">`, the renderer's): with one of
 * those links on the page, it adds nothing
 */
export const injectCssCode = (
  cssCode: string,
  { attributes }: { attributes?: StyleAttributes },
  linked: readonly string[] = [],
) => {
  const set = Object.entries(attributes ?? {}).map(
    ([name, value]) =>
      `style.setAttribute(${JSON.stringify(name)}, ${JSON.stringify(typeof value === 'function' ? value() : value)});`,
  )
  const links = linked.map((app) => `link[${CSS_LINK_ATTRIBUTE}=${JSON.stringify(app)}]`).join(',')
  return [
    `try{if(typeof document!='undefined'${links ? `&&!document.querySelector(${JSON.stringify(links)})` : ''}){`,
    "var style=document.createElement('style');",
    `var nonce=${NONCE_EXPRESSION};`,
    "if(nonce)style.setAttribute('nonce',nonce);",
    ...set,
    `style.appendChild(document.createTextNode(${cssCode}));`,
    'document.head.appendChild(style);',
    "}}catch(e){console.error('[mariner] the CSS was not added',e);}",
  ].join('')
}

/** The CSS plugin's options in every build: its `<style>` carries the page's nonce */
export const CSS_INJECTION = { injectCode: injectCssCode }
