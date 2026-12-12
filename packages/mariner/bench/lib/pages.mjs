// The bench's pages (plain JavaScript: the site's child process runs it with no loader): the islands of each page and
// the HTML the site answers, as a backend's template writes it (Laravel's proxy mode leaves its islands so: `ssr`,
// the props as JSON in the `props` attribute, a fallback inside)

/** @typedef {{ app: string, id: string, props: Record<string, unknown> }} BenchIsland */

/** One island of each app of the playground's ssr fleet */
/** @type {BenchIsland[]} */
export const THREE = [
  { app: 'tides', id: 'tides', props: { port: 'brest' } },
  { app: 'logbook', id: 'logbook', props: {} },
  { app: 'buoy', id: 'buoy', props: { station: 'Bench · Pier 4' } },
]

/** Ten islands of the three apps, mixed */
/** @type {BenchIsland[]} */
export const TEN = [
  { app: 'tides', id: 'tides-1', props: { port: 'brest' } },
  { app: 'logbook', id: 'logbook-1', props: {} },
  { app: 'buoy', id: 'buoy-1', props: { station: 'Bench · Pier 1' } },
  { app: 'tides', id: 'tides-2', props: { port: 'saint-malo' } },
  { app: 'buoy', id: 'buoy-2', props: { station: 'Bench · Pier 2' } },
  { app: 'logbook', id: 'logbook-2', props: {} },
  { app: 'tides', id: 'tides-3', props: { port: 'plymouth' } },
  { app: 'buoy', id: 'buoy-3', props: { station: 'Bench · Pier 3' } },
  { app: 'logbook', id: 'logbook-3', props: {} },
  { app: 'tides', id: 'tides-4', props: { port: 'brest' } },
]

/** The slow app first (its render waits `delay` ms), then the three */
/** @type {(delay: number) => BenchIsland[]} */
export const slowIslands = (delay) => [{ app: 'drift', id: 'drift', props: { delay } }, ...THREE]

/**
 * The heavy apps' sizes (the heavy page): each row does ROW_WORK rounds of arithmetic. Chosen on an Apple M5 so
 * that the two islands (ledger, Vue; roster, React) render in about 5 ms together at MEDIUM_ROWS and about 25 ms at
 * HEAVY_ROWS, in process (`createMarinerRenderer`: ledger 2.4 and 11.8 ms, roster 2.6 and 12.4 ms); the bench records
 * those times as `in-process.render.medium` and `.heavy`. Fixed: a slower render is what the bench should catch
 */
export const ROW_WORK = 5000
export const MEDIUM_ROWS = 100
export const HEAVY_ROWS = 500

/** One island of each heavy app, with `rows` rows */
/** @type {(rows: number) => BenchIsland[]} */
export const heavyIslands = (rows) => [
  { app: 'ledger', id: 'ledger', props: { rows, work: ROW_WORK } },
  { app: 'roster', id: 'roster', props: { rows, work: ROW_WORK } },
]

/** About 25 ms of render: the heavy apps at HEAVY_ROWS (about 220 KB of HTML) */
export const HEAVY = heavyIslands(HEAVY_ROWS)
/** About 5 ms of render: the heavy apps at MEDIUM_ROWS */
export const MEDIUM = heavyIslands(MEDIUM_ROWS)
/** A page as a site has them: the three light apps and a table of each heavy app at MEDIUM_ROWS */
export const MIXED = [...THREE, ...MEDIUM]

/** What a rendered island holds and its fallback does not: each app's status line */
export const RENDERED_MARK = 'data-testid="'

const attribute = (value) => value.replace(/&/g, '&amp;').replace(/'/g, '&#39;')

/** An island as a template writes it: `ssr` (or not), its props, a fallback */
/** @type {(island: BenchIsland, ssr: boolean) => string} */
export const islandTag = ({ app, id, props }, ssr) =>
  `<mariner-island name="${app}" id="${id}"${ssr ? ' ssr' : ''} props='${attribute(JSON.stringify(props))}'>` +
  `<p class="fallback">Loading ${app}…</p></mariner-island>`

/**
 * What the page records for the browser scenarios: each island's `mariner-island:mount` (time, hydrated) and every
 * error, on `window.__bench`
 */
const RECORDER = `<script>
window.__bench = { mounts: [], errors: [] }
addEventListener('mariner-island:mount', (event) => {
  window.__bench.mounts.push({ id: event.target.id, at: performance.now(), hydrated: !!(event.detail && event.detail.hydrated) })
}, true)
for (const type of ['mariner:error', 'mariner-island:error']) {
  addEventListener(type, (event) => {
    const detail = event.detail || {}
    if (detail.info === 'mismatch') return
    window.__bench.errors.push(type + ' ' + (detail.phase || '') + ' ' + String(detail.error && detail.error.message || ''))
  }, true)
}
</script>`

/** A page's text around its islands: a header, a nav, some paragraphs (about 6 KB, as a small site's page) */
const paragraphs = Array.from(
  { length: 12 },
  (_, i) =>
    `<p>Section ${i + 1}. Harbour notes for the bench: the tide tables, the log and the buoy's readings are islands ` +
    `of three microfrontends, rendered by Mariner as the page passes. This paragraph is the site's own text, ` +
    `written by its template, so the page has the weight of a real one around the islands.</p>`,
).join('\n')

const nav = `<nav><ul>${Array.from({ length: 16 }, (_, i) => `<li><a href="/section/${i + 1}">Section ${i + 1}</a></li>`).join('')}</ul></nav>`

const STYLE = 'body{font:16px/1.5 system-ui,sans-serif;margin:0 auto;max-width:60rem;padding:1rem}'

/**
 * A page's parts around its islands, for a backend that writes the page from a template of its own (the Go and Python
 * backends, scenarios/backends.ts): the same page as `pageHtml`'s, its islands written by the backend's helper
 */
export const PAGE_PARTS = { recorder: RECORDER, nav, paragraphs, style: STYLE }

/**
 * An app's cargo as a backend embeds it in the page (`<script type="application/json" data-mariner="cargo"
 * data-app>`, `<` escaped): the proxy sends it as the render call's cargo, runs none and writes no second script
 */
/** @type {(app: string, data: unknown) => string} */
export const cargoScript = (app, data) =>
  `<script type="application/json" data-mariner="cargo" data-app="${app}">` +
  `${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`

/**
 * The cached scenarios' islands (scenarios/cached.ts): a page's islands with props that differ by `variant` (one of a
 * few hundred: each its own key in the render cache), the light page's three apps or the heavy page's two
 */
/** @type {(islands: BenchIsland[], variant: number) => BenchIsland[]} */
export const variedIslands = (islands, variant) =>
  islands.map((island) => ({
    ...island,
    props:
      island.app === 'buoy' ? { ...island.props, station: `Bench · Pier ${variant}` } : { ...island.props, variant },
  }))

/**
 * A page: the recorder, Mariner's `importmap.js` and island runtime (`async`, as a streamed page needs) from `root`
 * on the page's own origin, the islands among the site's text; `cargo`: the apps' cargo scripts in its head
 */
/** @type {(options: { islands: BenchIsland[], ssr: boolean, root: string, title?: string, cargo?: string }) => string} */
export const pageHtml = ({ islands, ssr, root, title = 'Mariner bench', cargo = '' }) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">` +
  `<title>${title}</title>${RECORDER}<script src="${root}/importmap.js"></script>` +
  `<script type="module" async src="${root}/mariner-island.js"></script>` +
  `<style>${STYLE}</style>${cargo}</head>` +
  `<body><header><h1>${title}</h1>${nav}</header><main>\n` +
  islands.map((island, i) => `<section>${islandTag(island, ssr)}</section>\n${i < 2 ? paragraphs : ''}`).join('\n') +
  `\n</main><footer><p>The site's footer.</p></footer></body></html>`

/** A JSON answer of about 2 KB (what passes through the proxy untouched) */
export const JSON_BODY = JSON.stringify({
  items: Array.from({ length: 24 }, (_, i) => ({ id: i + 1, name: `item ${i + 1}`, price: (i + 1) * 3.5 })),
})

/**
 * A big page for the scanner: `size` characters of the site's text with an island every 8 KB (its props in a JSON
 * script child every other one), attributes, a script and a comment per block
 */
/** @type {(size: number) => string} */
export const scannerPage = (size) => {
  const head =
    `<!doctype html><html><head><meta charset="utf-8"><title>scan</title>` +
    `<script type="application/json" data-mariner="cargo" data-app="buoy">{"station":"x"}</script></head><body>`
  const blocks = []
  let length = head.length
  for (let i = 0; length < size; i++) {
    const island =
      i % 2 === 0
        ? islandTag(THREE[i % 3], true)
        : `<mariner-island name="${THREE[i % 3].app}" ssr><script type="application/json">{"n":${i}}</script>` +
          `<p>fallback</p></mariner-island>`
    const block =
      `<section class="block block-${i}" data-index="${i}" aria-label="Block ${i}">` +
      `<!-- block ${i} --><h2 id="h-${i}">Block ${i}</h2>${island}` +
      `<script>window.block${i} = { at: ${i}, text: "</p> < & >" }</script>` +
      paragraphs.slice(0, 7000) +
      `<img src="/img/${i}.png" alt="picture ${i}" width="64" height="64"><br></section>`
    blocks.push(block)
    length += block.length
  }
  return `${head}${blocks.join('')}</body></html>`
}
