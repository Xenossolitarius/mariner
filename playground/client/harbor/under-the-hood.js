// ⚓ Under the hood: Harbor's explanation of itself, beside the shop. A plain module of the host page (not an app, no
// framework): it reads what Mariner reports on the page and shows it, live. Its sources, all public:
// - Helm (`mariner-fe/helm`, by the import map's name): `inspect()` for each live app's match of the URL, and the
//   `mariner-helm:navigate` event after each navigation
// - Lighthouse (`mariner-fe/lighthouse`): the cart beacon (`lighthouse(key)`), `inspect()` for its owners, last writer
//   and log, `on` for the cart's events
// - the islands' events (`mariner-island:mount`, `mariner-island:error`), `mariner:error`, and the performance
//   timeline (the `mariner:{app}:import|mount|hydrate` measures, the shared packages' requests); an island that came
//   as HTML (the showcase's, prerendered, or the server's, `pnpm client:harbor:ssr`) says `hydrated`, its `:hydrate`
//   measure in the Mount column
// - the import map script for the "Try it" buttons: the overlay (`window.__MARINER__.dev`), the releases
//   (`window.__MARINER__.releases`), and whether the map takes `?mariner=` overrides (its `// mariner-overrides: on` line)
// It is served next to the host page ({base}/under-the-hood.js) and imported by it before the islands start
import { inspect as inspectLighthouse, lighthouse, on } from 'mariner-fe/lighthouse'
import { inspect as inspectHelm } from 'mariner-fe/helm'

const DOCS = 'https://xenossolitarius.github.io/mariner/guide/'
const CART = 'harbor:cart'
const CART_ADD = 'harbor:cart:add'
const KEEP = { navigations: 6, log: 8, errors: 6 }

const hood = document.getElementById('under-the-hood')
const mapScript = document.getElementById('harbor-mariner')
const base = (mapScript?.dataset.base || '').replace(/\/+$/, '')
const page = () => window.__MARINER__ ?? {}

// ── Drawing: each section when its data changed, once per frame ─────────────────────────────────────────────────────

const pending = new Set()
let frame = 0

const schedule = (draw) => {
  pending.add(draw)
  frame ||= requestAnimationFrame(() => {
    frame = 0
    const draws = [...pending]
    pending.clear()
    for (const one of draws) one()
  })
}

// ── DOM helpers ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** Children as given (nested lists flattened), without `false`, `null` and `undefined` */
const nodes = (children) =>
  children.flat(Infinity).filter((child) => child !== false && child !== null && child !== undefined)

/** An element: `h('p', { class: 'x' }, 'text', child)` */
const h = (tag, props = {}, ...children) => {
  const element = document.createElement(tag)
  for (const [name, value] of Object.entries(props)) {
    if (value === false || value === null || value === undefined) continue
    if (name.startsWith('on')) element.addEventListener(name.slice(2), value)
    else element.setAttribute(name, value === true ? '' : String(value))
  }
  element.append(...nodes(children))
  return element
}

/** Replaces an element's children */
const fill = (element, ...children) => element.replaceChildren(...nodes(children))

const code = (text) => h('code', {}, text)

/** A link to a guide of the docs, in a new tab (the demo stays where it is) */
const guide = (path, text) =>
  h(
    'a',
    { class: 'hood-guide', href: `${DOCS}${path}`, target: '_blank', rel: 'noopener' },
    text,
    h('span', { class: 'hood-visually-hidden' }, ' (opens in a new tab)'),
  )

/**
 * A value that differs from one visit to the next (a time of day, a duration), marked `data-varies`: the E2E tests'
 * screenshot of the page draws these as blank pills of one width, so the image changes only when the page does
 */
const varies = (text) => h('span', { 'data-varies': '' }, text)

/** A time of day (Lighthouse's and the panel's times are `Date.now()`) */
const time = (at) =>
  varies(
    new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }),
  )

const ms = (value) => (value === undefined ? '—' : varies(`${Math.max(0, Math.round(value))} ms`))

/** A URL as the shop sees it: its path under the page base, and its query */
const under = (href) => {
  const url = new URL(href, location.href)
  const path = url.pathname.startsWith(`${base}/`) ? url.pathname.slice(base.length) : url.pathname
  return `${path || '/'}${url.search}`
}

const appName = (app) => (app ? code(app) : h('span', { class: 'hood-muted' }, 'the page'))

/** A section: its heading, a guide link, one line on what it shows, and the part redrawn when its data changes */
const section = (id, title, lede, links) => {
  const body = h('div', { class: 'hood-body' })
  const element = h(
    'section',
    { class: 'hood-section', 'aria-labelledby': `hood-${id}` },
    h(
      'div',
      { class: 'hood-section-head' },
      h('h3', { id: `hood-${id}` }, title),
      h('p', { class: 'hood-links' }, links),
    ),
    h('p', { class: 'hood-lede' }, lede),
    body,
  )
  return { element, body }
}

// ── What the panel knows ─────────────────────────────────────────────────────────────────────────────────────────────

const state = {
  /** `mariner-helm:navigate` details, newest first */
  navigations: [],
  /** The cart's log: Lighthouse's writes and the `harbor:cart:add` events, newest first */
  log: [],
  /** `mariner:error` and `mariner-island:error`, newest first */
  errors: [],
  /** Each island element's state, from its events */
  islands: new WeakMap(),
  /** The latest `mariner:{app}:import` and `:mount` (or `:hydrate`) measures, by app */
  measures: new Map(),
  /** Whether an island hydrated HTML the page came with: the note names `:hydrate` then */
  hydrated: false,
  /** Each shared module requested, by URL: how many times */
  shared: new Map(),
}

// ── Navigation: Helm ─────────────────────────────────────────────────────────────────────────────────────────────────

const navigation = section(
  'navigation',
  'Navigation',
  'One page router, Helm, under each app’s own (catalog’s vue-router, orders’ React Router, help’s plain routes): a link to another app is one history entry, no reload.',
  [guide('helm', 'Helm')],
)

const drawNavigation = () => {
  const matches = inspectHelm()
    .matches()
    .filter((match) => match.app)
  const params = (match) =>
    Object.entries(match.params)
      .map(([name, value]) => `${name} ${value}`)
      .join(', ')
  fill(
    navigation.body,
    h(
      'dl',
      { class: 'hood-facts' },
      h('dt', {}, 'Route'),
      h(
        'dd',
        {},
        matches.length
          ? matches.map((match, index) => [
              index > 0 && ', ',
              code(match.app),
              ` ${match.name}`,
              params(match) && h('span', { class: 'hood-muted' }, ` · ${params(match)}`),
            ])
          : h('span', { class: 'hood-muted' }, `no app has a route at ${under(location.href)}`),
      ),
      h('dt', {}, 'Page base'),
      h('dd', {}, base ? code(base) : h('span', { class: 'hood-muted' }, 'none (the site root)')),
    ),
    state.navigations.length
      ? h(
          'ol',
          { class: 'hood-list', 'aria-label': 'Navigations, newest first' },
          state.navigations.map((nav) =>
            h(
              'li',
              {},
              appName(nav.app),
              ' → ',
              code(under(nav.to)),
              h('span', { class: 'hood-meta' }, `${nav.type} · `, ms(nav.ms)),
            ),
          ),
        )
      : h('p', { class: 'hood-empty' }, 'No navigation yet: follow a link in the shop.'),
  )
}

document.addEventListener('mariner-helm:navigate', ({ detail }) => {
  state.navigations = [detail, ...state.navigations].slice(0, KEEP.navigations)
  schedule(drawNavigation)
})

// ── Shared state: Lighthouse ─────────────────────────────────────────────────────────────────────────────────────────

const cart = lighthouse(CART)

const sharedState = section(
  'state',
  'Shared state',
  'The cart is one Lighthouse beacon for every app on the page, in any framework. Its owner writes it; the others call its actions.',
  [guide('lighthouse', 'Lighthouse')],
)

const euro = (value) => `€${value}`

const cartValue = (lines) => {
  if (!Array.isArray(lines)) return h('span', { class: 'hood-muted' }, String(lines))
  if (lines.length === 0) return h('span', { class: 'hood-muted' }, 'empty: [ ]')
  const count = lines.reduce((sum, line) => sum + line.qty, 0)
  const total = lines.reduce((sum, line) => sum + line.qty * line.price, 0)
  return [
    h(
      'ul',
      { class: 'hood-lines' },
      lines.map((line) =>
        h('li', {}, `${line.qty} × ${line.name}`, h('span', { class: 'hood-meta' }, euro(line.qty * line.price))),
      ),
    ),
    h('span', { class: 'hood-muted' }, `${count} ${count === 1 ? 'item' : 'items'} · ${euro(total)}`),
  ]
}

const sourceText = { init: 'its definition', persist: 'restored from sessionStorage', sync: 'synced from another tab' }

/** What made the beacon's last write when no action did: its definition, persistence or sync (from the log) */
const sourceOf = (info) =>
  state.log.find((entry) => entry.type === 'write' && entry.at === info.at && entry.app === info.writer)?.source

const logLine = (entry) =>
  entry.type === 'event'
    ? h(
        'li',
        {},
        appName(entry.app),
        ' emitted ',
        code(entry.name),
        entry.payload?.name && ` · ${entry.payload.name}`,
        h('span', { class: 'hood-meta' }, time(entry.at)),
      )
    : h(
        'li',
        {},
        entry.source === 'sync' || entry.source === 'persist'
          ? h('span', { class: 'hood-muted' }, sourceText[entry.source])
          : [
              appName(entry.app),
              entry.action ? [' via ', code(`${entry.action}()`)] : entry.source === 'init' ? ' defined it' : ' set it',
            ],
        entry.same && h('span', { class: 'hood-muted' }, ' (no change)'),
        h('span', { class: 'hood-meta' }, time(entry.at)),
      )

const drawState = () => {
  const info = inspectLighthouse()
    .beacons()
    .find((beacon) => beacon.key === CART)
  const owners = info?.owners ?? cart.owners
  fill(
    sharedState.body,
    h(
      'dl',
      { class: 'hood-facts' },
      h('dt', {}, 'Beacon'),
      h('dd', {}, code(CART)),
      h('dt', {}, 'Owner'),
      h(
        'dd',
        {},
        info?.defined
          ? owners?.length
            ? owners.map((owner, index) => [index > 0 && ', ', code(owner)])
            : h('span', { class: 'hood-muted' }, 'anyone')
          : h('span', { class: 'hood-muted' }, 'not defined yet (catalog defines it when it loads)'),
      ),
      info?.actions.length > 0 && [
        h('dt', {}, 'Actions'),
        h(
          'dd',
          {},
          info.actions.map((action, index) => [index > 0 && ' ', code(`${action}()`)]),
        ),
      ],
      h('dt', {}, 'Last write'),
      h(
        'dd',
        {},
        info?.writer !== undefined
          ? [
              appName(info.writer),
              info.action
                ? [' via ', code(`${info.action}()`)]
                : sourceOf(info) && h('span', { class: 'hood-muted' }, ` (${sourceText[sourceOf(info)]})`),
              info.at !== undefined && h('span', { class: 'hood-meta' }, time(info.at)),
            ]
          : h('span', { class: 'hood-muted' }, 'none yet'),
      ),
      h('dt', {}, 'Value'),
      h('dd', {}, cartValue(cart.peek())),
    ),
    h(
      'p',
      { class: 'hood-note' },
      'Shallow: every write replaces the array, so a reader re-renders only when it changed.',
    ),
    state.log.length
      ? h('ol', { class: 'hood-list', 'aria-label': 'The cart’s log, newest first' }, state.log.map(logLine))
      : h('p', { class: 'hood-empty' }, 'Nothing logged yet: add something to the cart.'),
  )
}

const remember = (entry) => {
  state.log = [entry, ...state.log].slice(0, KEEP.log)
  schedule(drawState)
}

// The log from the page's start (the page sets `window.__MARINER__.lighthouse.record`), then each new entry: the
// cart's writes from the inspector, its events from `on` (with what was added)
for (const entry of inspectLighthouse().log()) if (entry.type === 'write' && entry.key === CART) remember(entry)
inspectLighthouse().subscribe((entry) => {
  if (entry?.type === 'write' && entry.key === CART) remember(entry)
  else schedule(drawState)
})
on(CART_ADD, (payload, meta) => remember({ type: 'event', name: CART_ADD, payload, app: meta.app, at: meta.at }))
cart.subscribe(() => schedule(drawState))

// ── Islands and loads: the islands' events, the performance timeline ───────────────────────────────────────────────

const loads = section(
  'loads',
  'Islands & loads',
  [
    'Each ',
    code('<mariner-island>'),
    ' imports its app and mounts it in place. The shared packages come from one URL each, for every app on the page.',
  ],
  [guide('islands', 'Islands'), guide('shared-dependencies', 'Shared dependencies')],
)

const islandState = (island) => {
  const name = island.getAttribute('name')
  const known = state.islands.get(island)
  if (known) return known
  const loading = island.getAttribute('loading')
  if (state.measures.get(name)?.import !== undefined) return { tone: 'loaded', text: 'loaded' }
  if (loading === 'visible') return { tone: 'waiting', text: 'waits to scroll into view' }
  if (loading === 'idle') return { tone: 'waiting', text: 'waits for an idle moment' }
  return { tone: 'loading', text: 'loading' }
}

const sharedPackages = () => {
  const packages = new Map()
  for (const [url, count] of state.shared) {
    const path = new URL(url).pathname
    const rest = path.slice(path.indexOf('/_shared/') + '/_shared/'.length)
    const name = rest.split('/')[0]
    const files = packages.get(name) ?? []
    files.push({ file: rest.slice(name.length + 1) + new URL(url).search, count })
    packages.set(name, files)
  }
  // By name: the order the requests ended in differs from one load to the next
  for (const files of packages.values()) files.sort((a, b) => a.file.localeCompare(b.file))
  return [...packages].sort(([a], [b]) => a.localeCompare(b))
}

const drawLoads = () => {
  const islands = [...document.querySelectorAll('mariner-island')]
  const releases = page().releases ?? {}
  const packages = sharedPackages()
  const modules = packages.reduce((sum, [, files]) => sum + files.length, 0)
  const twice = packages.flatMap(([, files]) => files).filter((file) => file.count > 1).length
  fill(
    loads.body,
    h(
      'table',
      { class: 'hood-table' },
      h('caption', { class: 'hood-visually-hidden' }, 'The islands on this page, with their performance measures'),
      h(
        'thead',
        {},
        h(
          'tr',
          {},
          h('th', { scope: 'col' }, 'App'),
          h('th', { scope: 'col' }, 'State'),
          h('th', { scope: 'col' }, 'Import'),
          h('th', { scope: 'col' }, 'Mount'),
        ),
      ),
      h(
        'tbody',
        {},
        islands.map((island) => {
          const name = island.getAttribute('name') ?? ''
          const measured = state.measures.get(name) ?? {}
          const { tone, text } = islandState(island)
          return h(
            'tr',
            {},
            h(
              'th',
              { scope: 'row' },
              code(name),
              releases[name] && h('span', { class: 'hood-release' }, releases[name]),
            ),
            h('td', {}, h('span', { class: 'hood-state', 'data-tone': tone }, text)),
            h('td', { class: 'hood-number' }, ms(measured.import)),
            h('td', { class: 'hood-number' }, ms(measured.mount)),
          )
        }),
      ),
    ),
    h(
      'p',
      { class: 'hood-note' },
      'From the performance measures: ',
      code('mariner:{app}:import'),
      ' by the island, ',
      code(':mount'),
      state.hydrated ? [' (', code(':hydrate'), ' for the HTML the page came with)'] : [],
      ' by the Vue and React adapters (header and promo are plain TypeScript).',
    ),
    h('h4', {}, 'Shared packages'),
    packages.length
      ? [
          h(
            'p',
            { class: 'hood-summary', 'data-tone': twice ? 'failed' : 'ok' },
            twice
              ? `${twice} of ${modules} shared modules fetched more than once`
              : `${modules} shared ${modules === 1 ? 'module' : 'modules'}, each fetched once for the whole page`,
          ),
          h(
            'ul',
            { class: 'hood-packages' },
            packages.map(([name, files]) =>
              h(
                'li',
                {},
                code(name),
                h(
                  'ul',
                  {},
                  files.map(({ file, count }) =>
                    h(
                      'li',
                      {},
                      h('span', { class: 'hood-file' }, file),
                      h('span', { class: 'hood-meta', 'data-count': count }, `×${count}`),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ]
      : h('p', { class: 'hood-empty' }, 'No shared package loaded yet.'),
  )
}

const settle = (island, value) => {
  state.islands.set(island, value)
  schedule(drawLoads)
}

document.addEventListener('mariner-island:mount', (event) => {
  // `hydrated`: the island took over the HTML the page came with (prerendered or the server's) instead of building it
  if (event.detail?.hydrated) state.hydrated = true
  settle(event.target, { tone: 'mounted', text: event.detail?.hydrated ? 'hydrated' : 'mounted' })
})
document.addEventListener('mariner-island:error', (event) =>
  settle(event.target, { tone: 'failed', text: `failed (${event.detail?.phase ?? 'error'})` }),
)
// An island put in later (chaos relaunched) or taken out: the table follows the page
new MutationObserver((records) => {
  if (
    records.some((record) =>
      [...record.addedNodes, ...record.removedNodes].some((node) => node.nodeName === 'MARINER-ISLAND'),
    )
  )
    schedule(drawLoads)
}).observe(document.body, { childList: true, subtree: true })

const timeline = new PerformanceObserver((list) => {
  for (const entry of list.getEntries()) {
    if (entry.entryType === 'measure') {
      const found = /^mariner:(.+):(import|mount|hydrate)$/.exec(entry.name)
      if (!found) continue
      const [, app, phase] = found
      // A hydration is the island's start, as a mount is: the same column
      state.measures.set(app, { ...state.measures.get(app), [phase === 'import' ? 'import' : 'mount']: entry.duration })
    } else if (entry.entryType === 'resource' && entry.name.includes('/_shared/')) {
      state.shared.set(entry.name, (state.shared.get(entry.name) ?? 0) + 1)
    }
  }
  schedule(drawLoads)
})
for (const type of ['measure', 'resource']) {
  try {
    timeline.observe({ type, buffered: true })
  } catch {
    // An older browser: the section stays without it
  }
}

// ── Errors ───────────────────────────────────────────────────────────────────────────────────────────────────────────

const errors = section(
  'errors',
  'Errors',
  [
    'An app’s error stays in its island: the adapter reports ',
    code('mariner:error'),
    ', the island relays it as ',
    code('mariner-island:error'),
    ' and shows its fallback again.',
  ],
  [guide('navigators#errors-and-fallbacks', 'Errors'), guide('islands#events-and-errors', 'Island events')],
)

const drawErrors = () => {
  fill(
    errors.body,
    state.errors.length
      ? h(
          'ol',
          { class: 'hood-list hood-errors', 'aria-label': 'Errors, newest first' },
          state.errors.map((error) =>
            h(
              'li',
              {},
              code(error.type),
              ' ',
              error.app && [code(error.app), ' '],
              error.phase && h('span', { class: 'hood-muted' }, `${error.phase} `),
              error.release && h('span', { class: 'hood-release' }, error.release),
              h('span', { class: 'hood-meta' }, time(error.at)),
              h('span', { class: 'hood-message' }, error.message),
            ),
          ),
        )
      : h('p', { class: 'hood-empty' }, 'No errors. Press “Break me” on the chaos card below deck to see one.'),
  )
}

const report = (event) => {
  const detail = event.detail ?? {}
  const error = detail.error
  state.errors = [
    {
      type: event.type,
      app: detail.app ?? detail.name ?? '',
      phase: detail.phase ?? '',
      release: detail.release,
      message: error instanceof Error ? error.message : String(error ?? detail.info ?? ''),
      at: Date.now(),
    },
    ...state.errors,
  ].slice(0, KEEP.errors)
  schedule(drawErrors)
}

document.addEventListener('mariner:error', report)
document.addEventListener('mariner-island:error', report)

// ── Try it ───────────────────────────────────────────────────────────────────────────────────────────────────────────

const status = h('p', { class: 'hood-status', role: 'status' })

const tryIt = section('try', 'Try it', 'A few things the shop does not show by itself.', [])

/** A button, described by its hint (what it does, or why it is off) */
const action = (label, hint, onclick) =>
  h('button', { type: 'button', class: 'hood-button', 'aria-describedby': hint, onclick }, label)

/** The overlay `importmap.js` sets up (`sail dev`, and builds with `--overlay`): opened with its own shortcut */
const overlayButton = action('Open the overlay', 'hood-overlay-hint', () => {
  const dev = page().dev
  if (!dev?.open)
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'M', code: 'KeyM', altKey: true, shiftKey: true, bubbles: true }),
    )
})
const overlayNote = h('p', { class: 'hood-hint', id: 'hood-overlay-hint' })

const tabButton = action('Open a second tab', 'hood-tab-hint', () => {
  // With the opener, the new tab starts with a copy of this one's sessionStorage: the cart and the orders placed here
  window.open(location.href, '_blank')
})

const promoButton = action('Run promo v2', 'hood-promo-hint', () => {})
const promoNote = h('p', { class: 'hood-hint', id: 'hood-promo-hint' })

const reloadWith = (choice) => {
  // A reload, not a link: Helm would take a link to a route as a same-document navigation, and the import map is read
  // once per page load. With the slash the page puts back: the showcase's `{route}/index.html` answers it directly, no
  // static host's redirect to the slash URL in between (the page drops it again)
  const params = location.search
    .slice(1)
    .split('&')
    .filter((part) => part && !part.startsWith('mariner='))
  const path = location.pathname.endsWith('/') ? location.pathname : `${location.pathname}/`
  history.replaceState(history.state, '', `${path}?${[...params, `mariner=${choice}`].join('&')}${location.hash}`)
  location.reload()
}

const setUpTryIt = async () => {
  const mariner = page()
  const dev = mariner.dev

  if (dev && typeof dev.show === 'function') {
    fill(
      overlayNote,
      'Or press ',
      h('kbd', {}, 'Alt'),
      '+',
      h('kbd', {}, 'Shift'),
      '+',
      h('kbd', {}, 'M'),
      dev.mode === 'build'
        ? ': each app’s releases, the islands, errors, Lighthouse and Helm.'
        : ': each app’s cargo, the islands, errors, Lighthouse and Helm.',
    )
  } else {
    overlayButton.disabled = true
    fill(overlayNote, 'This build has no overlay (', code('sail build --overlay'), ' adds it).')
  }

  // Releases are a build's: sail dev runs every app from its source
  if (dev?.mode === 'dev') {
    promoButton.disabled = true
    fill(
      promoNote,
      'A build feature: ',
      code('sail dev'),
      ' runs each app from its source. In a build made with ',
      code('--overrides'),
      ' (the showcase), ',
      code('?mariner=promo@v2'),
      ' runs promo’s v2 release, through the import map.',
    )
    return
  }

  const running = mariner.releases?.promo
  const live = dev?.history?.promo?.live ?? null
  let overrides = false
  try {
    const source = await (await fetch(mapScript.src)).text()
    overrides = /^\/\/ mariner-overrides: on$/m.test(source)
  } catch {
    // Unknown: the button stays, the map says what it did with ?mariner= in the console
    overrides = true
  }
  if (!overrides) {
    promoButton.disabled = true
    fill(promoNote, 'This build’s import map takes no overrides (', code('sail build --overrides'), ' adds them).')
    return
  }
  const onV2 = running !== undefined && live !== null ? running !== live : running === 'v2'
  promoButton.textContent = onV2 ? 'Back to the live promo' : 'Run promo v2'
  promoButton.onclick = () => {
    status.textContent = onV2 ? 'Reloading with promo’s live release…' : 'Reloading with promo v2…'
    reloadWith(onV2 ? 'promo@current' : 'promo@v2')
  }
  fill(
    promoNote,
    'promo runs ',
    running ? code(running) : 'its live release',
    live && running === live ? ' (live)' : onV2 ? ' (an override, kept for this tab)' : '',
    '. ',
    code(onV2 ? '?mariner=promo@current' : '?mariner=promo@v2'),
    onV2
      ? ' goes back to the live one.'
      : ' picks its other release in the browser: the import map points promo at it.',
  )
}

fill(
  tryIt.body,
  h(
    'ul',
    { class: 'hood-try' },
    h(
      'li',
      {},
      overlayButton,
      overlayNote,
      h('p', { class: 'hood-links' }, guide('dev-server#the-dev-overlay', 'The overlay')),
    ),
    h(
      'li',
      {},
      tabButton,
      h(
        'p',
        { class: 'hood-hint', id: 'hood-tab-hint' },
        'The cart follows you: it syncs between tabs and stays for the session.',
      ),
      h('p', { class: 'hood-links' }, guide('lighthouse#persistence-and-sync', 'Persistence and sync')),
    ),
    h('li', {}, promoButton, promoNote, h('p', { class: 'hood-links' }, guide('releases#overrides', 'Overrides'))),
  ),
  status,
)

// ── The panel: a column beside the shop on wide screens, a drawer on narrow ones ───────────────────────────────────

const toggle = h(
  'button',
  { type: 'button', class: 'hood-toggle', 'aria-expanded': 'false', 'aria-controls': 'hood-sheet' },
  'Under the hood',
)
const close = h('button', { type: 'button', class: 'hood-close', 'aria-label': 'Close Under the hood' }, '×')
const title = h('h2', { id: 'hood-title', tabindex: '-1' }, 'Under the hood')

const open = (on) => {
  hood.toggleAttribute('data-open', on)
  toggle.setAttribute('aria-expanded', String(on))
  if (on) title.focus()
  else toggle.focus()
}

toggle.addEventListener('click', () => open(!hood.hasAttribute('data-open')))
close.addEventListener('click', () => open(false))
hood.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && hood.hasAttribute('data-open')) open(false)
})

fill(
  hood,
  toggle,
  h(
    'div',
    { class: 'hood-sheet', id: 'hood-sheet' },
    h('div', { class: 'hood-head' }, title, close),
    h(
      'p',
      { class: 'hood-intro' },
      'What Mariner is doing on this page, as it happens. Six apps, three frameworks, one page.',
    ),
    navigation.element,
    sharedState.element,
    loads.element,
    errors.element,
    tryIt.element,
  ),
)
hood.setAttribute('aria-labelledby', 'hood-title')
hood.removeAttribute('aria-label')
hood.dataset.ready = ''

inspectHelm().subscribe(() => schedule(drawNavigation))
for (const draw of [drawNavigation, drawState, drawLoads, drawErrors]) schedule(draw)
void setUpTryIt()
