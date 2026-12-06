/**
 * Content Security Policy: what Mariner's own scripts do on a page with a strict policy (`script-src
 * 'nonce-…' 'strict-dynamic'`, `style-src 'nonce-…'`). Modules a trusted script loads are trusted with
 * `'strict-dynamic'`, but an element a script inserts with code of its own (an import map, an inline module,
 * a `<style>`) needs the page's nonce. Mariner reads it as Vite does (`html.cspNonce`): from
 * `<meta property="csp-nonce" nonce="…">`, else from the script running (`document.currentScript`, a classic
 * script) or, in a module, the first script with a nonce
 */

/** The meta tag the nonce is read from (Vite's convention) */
export const CSP_NONCE_META = 'meta[property="csp-nonce"]'

/**
 * ES5 (for the classic scripts and the inline code Mariner generates), inside a function: `var nonce`, the
 * page's nonce or `''`. The `nonce` property first: a browser hides the attribute once the page has a policy
 */
export const NONCE_LINES = [
  `  var nonceMeta = document.querySelector(${JSON.stringify(CSP_NONCE_META)})`,
  "  var nonce = (nonceMeta && (nonceMeta.nonce || nonceMeta.getAttribute('nonce') || nonceMeta.content)) ||",
  "    (document.currentScript && document.currentScript.nonce) || ''",
  '  if (!nonce) {',
  "    var nonced = document.querySelector('script[nonce]')",
  "    nonce = (nonced && (nonced.nonce || nonced.getAttribute('nonce'))) || ''",
  '  }',
]

/** One expression: the page's nonce, or `''` (the same as {@link NONCE_LINES}, for code on one line) */
export const NONCE_EXPRESSION = `(function () {\n${NONCE_LINES.join('\n')}\n  return nonce\n})()`

type StyleAttributes = Record<string, string | (() => string)>

/**
 * The code `vite-plugin-css-injected-by-js` puts in a chunk to add its CSS (its `injectCode`): a `<style>`
 * with the page's nonce, so a policy of `style-src 'nonce-…'` applies it. Its default reads the meta tag's
 * `content` only (`useStrictCSP`), which Vite's convention leaves empty
 */
export const injectCssCode = (cssCode: string, { attributes }: { attributes?: StyleAttributes }) => {
  const set = Object.entries(attributes ?? {}).map(
    ([name, value]) =>
      `style.setAttribute(${JSON.stringify(name)}, ${JSON.stringify(typeof value === 'function' ? value() : value)});`,
  )
  return [
    "try{if(typeof document!='undefined'){",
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
