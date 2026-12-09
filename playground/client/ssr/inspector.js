// What each island of the page got from the server and what the browser did with it. A module before the island
// runtime's: modules run in order once the document is parsed, so this one sees the islands as the server sent them,
// before any of them starts. On a streamed page (`/?stream=1`) it is a classic script below the islands, run as the
// parser reaches it: each island has `stream` and its fallback, and its HTML, `src` and cargo arrive with its app's
// result (the runtime removes `stream`), read then, with the time. In order (`&order=in`) it is a classic script in
// the head: each island arrives in its place, complete when the parser adds the marker after it, read then. Streamed,
// it says whether the island's stylesheet loaded and its module was asked for before its HTML came (resource timing:
// the start part put both in the head before any render)

const cargoOf = (app) => {
  const script = document.querySelector(`script[type="application/json"][data-mariner="cargo"][data-app="${app}"]`)
  if (!script) return null
  try {
    return JSON.parse(script.textContent ?? 'null')
  } catch {
    return null
  }
}

/**
 * The module the island loads: the one its `src` names (the render service pins the release that rendered it, an
 * inline app's with `?mariner_cargo=page`: the page has its cargo), else `navigator.js` next to the runtime
 */
const codeOf = (island) => {
  const src = island.getAttribute('src')
  if (!src) return { file: 'navigator.js', pinned: false }
  const url = new URL(src, location.href)
  return {
    file: url.pathname.split('/').pop(),
    pinned: true,
    pageCargo: url.searchParams.has('mariner_cargo'),
    release: island.dataset.release,
  }
}

/** What the server gave the island: read when it arrives (at once, or when a streamed island gets its result) */
const fromServer = (island, app) => ({
  html: island.hasAttribute('ssr') ? new Blob([island.innerHTML]).size : 0,
  code: codeOf(island),
  cargo: cargoOf(app),
  // The server's first element: still the island's after a hydration that adopted the server's nodes
  first: island.firstElementChild,
})

const rowFor = (island, arrived) => {
  const app = island.getAttribute('name') ?? '?'
  const streamed = island.hasAttribute('stream')
  return {
    island,
    app,
    ...(streamed ? { html: 0, code: codeOf(island), cargo: null, first: null } : fromServer(island, app)),
    arrived,
    state: streamed ? 'streaming' : 'waiting',
    kept: null,
    times: {},
    mismatches: 0,
    errors: [],
  }
}
const rows = [...document.querySelectorAll('mariner-island')].map((island) => rowFor(island, undefined))
const rowOf = (target) => rows.find((row) => row.island === target || row.island.contains(target))

const cell = (row, ...children) => {
  const td = document.createElement('td')
  td.append(...children)
  row.append(td)
  return td
}
const pill = (text, tone) => {
  const span = document.createElement('span')
  span.className = `pill${tone ? ` ${tone}` : ''}`
  span.textContent = text
  return span
}
const ms = (value) => (value === undefined ? '—' : `${value.toFixed(1)} ms`)

/** A streamed island's stylesheet (loaded) and module (asked for) against its HTML's arrival, by resource timing */
const early = (row) => {
  if (row.arrived === undefined) return '—'
  const entry = (url) => url && performance.getEntriesByName(new URL(url, location.href).href, 'resource')[0]
  const css = entry(document.querySelector(`link[data-mariner-css="${row.app}"]`)?.getAttribute('href'))
  const module = entry(row.island.getAttribute('src'))
  if (!module) return 'module not asked yet'
  const ahead = module.startTime < row.arrived && (!css || css.responseEnd < row.arrived)
  const text = `${css ? `CSS loaded at ${Math.round(css.responseEnd)} ms · ` : ''}module asked at ${Math.round(module.startTime)} ms`
  const span = pill(ahead ? 'yes' : 'no', ahead ? 'good' : 'bad')
  span.title = text
  return [span, ` ${text}`]
}

let drawing = false
const draw = () => {
  if (drawing) return
  drawing = true
  requestAnimationFrame(() => {
    drawing = false
    const body = document.getElementById('inspector-rows')
    if (!body) return
    body.replaceChildren(
      ...rows.map((row) => {
        const tr = document.createElement('tr')
        cell(tr, row.app)
        cell(
          tr,
          row.html
            ? `${(row.html / 1024).toFixed(1)} kB${row.arrived === undefined ? '' : ` · arrived at ${Math.round(row.arrived)} ms`}`
            : row.state === 'streaming'
              ? 'streaming…'
              : 'none',
        )
        cell(tr, ...[early(row)].flat())
        const code = cell(tr, row.code.pinned ? `${row.code.file} · pinned` : row.code.file)
        if (row.code.release)
          code.title = `release ${row.code.release}${row.code.pageCargo ? ', cargo from the page' : ''}`
        cell(tr, row.cargo ? `embedded · run ${row.cargo.run ?? '?'}` : 'fetched by the app')
        cell(
          tr,
          pill(
            row.state,
            row.state === 'hydrated' || row.state === 'mounted' ? 'good' : row.state === 'failed' && 'bad',
          ),
        )
        cell(tr, row.kept === null ? '—' : pill(row.kept ? 'yes' : 'no', row.kept ? 'good' : 'bad'))
        cell(tr, ms(row.times.import))
        cell(tr, ms(row.times.hydrate ?? row.times.mount))
        cell(tr, row.html ? pill(String(row.mismatches), row.mismatches ? 'bad' : 'good') : '—')
        cell(tr, row.errors.length ? row.errors.join(' · ') : 'none').className = 'errors'
        return tr
      }),
    )
  })
}

document.addEventListener(
  'mariner-island:mount',
  (event) => {
    const row = rowOf(event.target)
    if (!row) return
    row.state = event.detail?.hydrated ? 'hydrated' : 'mounted'
    // In order, an island can arrive before the runtime moved its app's head part (its cargo) into the head
    row.cargo ??= cargoOf(row.app)
    row.kept = row.first ? row.island.firstElementChild === row.first : null
    draw()
  },
  true,
)
// A streamed island's result arrived (the runtime removed `stream`; the hydration it starts is still to come), or the
// document ended without one (it mounts over its fallback)
const arrivals = new MutationObserver((records) => {
  for (const { target } of records) {
    const row = rows.find((one) => one.island === target)
    if (!row || row.state !== 'streaming' || target.hasAttribute('stream')) continue
    Object.assign(row, fromServer(target, row.app), { arrived: performance.now(), state: 'waiting' })
    draw()
  }
})
for (const row of rows) if (row.state === 'streaming') arrivals.observe(row.island, { attributeFilter: ['stream'] })
// In order: an island arrives in its place, complete once the parser adds the marker after it
new MutationObserver((records) => {
  for (const record of records) {
    for (const node of record.addedNodes) {
      const island = node.localName === 'mariner-swap' ? node.previousElementSibling : null
      if (island?.localName !== 'mariner-island' || rows.some((row) => row.island === island)) continue
      rows.push(rowFor(island, performance.now()))
      draw()
    }
  }
}).observe(document, { childList: true, subtree: true })
// The table comes after the islands; the resources' timing as it is recorded
document.addEventListener('DOMContentLoaded', draw)
new PerformanceObserver(draw).observe({ type: 'resource' })

// The island relays its app's errors (a mismatch: `info: 'mismatch'`, the app runs on) and adds its own (import)
document.addEventListener(
  'mariner-island:error',
  (event) => {
    const row = rowOf(event.target)
    if (!row) return
    const detail = event.detail ?? {}
    if (detail.info === 'mismatch') row.mismatches += 1
    else {
      row.errors.push(`${detail.phase}: ${detail.error?.message ?? detail.error}`)
      if (detail.phase === 'import' || detail.phase === 'mount' || detail.phase === 'hydrate') row.state = 'failed'
    }
    draw()
  },
  true,
)
// The island's and the adapters' measures: `mariner:{app}:import`, `:hydrate`, `:mount`, in the order the islands start
new PerformanceObserver((list) => {
  for (const entry of list.getEntries()) {
    const [, app, phase] = /^mariner:([\w-]+):(import|hydrate|mount)$/.exec(entry.name) ?? []
    const row = app && rows.find((one) => one.app === app && one.times[phase] === undefined)
    if (row) row.times[phase] = entry.duration
  }
  draw()
}).observe({ type: 'measure', buffered: true })

draw()
