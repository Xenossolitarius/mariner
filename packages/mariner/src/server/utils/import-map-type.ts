/**
 * ES5, inside a function: `var mapType`, the type of the `<script>` an import map script inserts. es-module-shims
 * in shim mode reads only `<script type="importmap-shim">` (its `module-shim` scripts and `importShim()` resolve
 * with it), so the map goes in as one when the page asked for shim mode before this script ran:
 * `window.esmsInitOptions = { shimMode: true }`, or a `module-shim`/`importmap-shim` script above it. Never
 * otherwise: es-module-shims decides its mode as it starts, from the scripts on the page, and a map of that type
 * would turn a page that uses it as a polyfill into shim mode
 */
export const MAP_TYPE_LINES = [
  '  var esms = window.esmsInitOptions',
  '  var mapType = (esms && esms.shimMode) || document.querySelector(\'script[type="module-shim"],script[type="importmap-shim"]\')',
  "    ? 'importmap-shim' : 'importmap'",
]
