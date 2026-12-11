import type { DevApp } from '../../server/dev/index-page'
import type { AppChanges } from '../live/reselect'
import { isInteractive, labelColor, renderBox, style } from '../ui'
import { SSR_NOTE } from './index'

/*
 * What `sail dev`'s console prints: the ready box, the keys, opening, restarting and its other lines. A module of its
 * own (not ./index.ts): only the dev console's lazy chunk loads it, which keeps the CLI's startup code small.
 */

/** Shared dependencies, in the ready box (the label of their lines) */
export const SHARED_LABEL = '_shared'

/** The preview pages, in the ready box */
export const PREVIEW_LABEL = '_preview'

/** The render endpoint (server rendering, experimental), in the ready box when an `ssr` app runs */
export const RENDER_LABEL = '_render'

/** Mariner in front of the site (`--proxy`, server rendering, experimental), in the ready box */
export const PROXY_LABEL = '_proxy'

/** `sail dev --socket` (server rendering, experimental), in the ready box: the render and page endpoints there too */
export const SOCKET_LABEL = '_socket'

/** `sail dev --proxy`: the site's origin, the root it leaves to Mariner, the pages' mode when the site names none */
export type DevProxyLine = { origin: string; root: string; mode: string }

const modeOf = (app: Pick<DevApp, 'fleet'>) => (app.fleet ? `fleet ${app.fleet}` : 'isolated')

/** Every cell but a row's last padded to its column's width (a row's last cell may span the rest) */
const aligned = (rows: string[][]) => {
  const widths: number[] = []
  for (const row of rows) row.slice(0, -1).forEach((cell, i) => (widths[i] = Math.max(widths[i] ?? 0, cell.length)))
  return rows.map((row) => row.map((cell, i) => (i < row.length - 1 ? cell.padEnd(widths[i]) : cell)))
}

/**
 * `sail dev` is ready. In a terminal, a box titled with the dev server's URL: per app its name (in its
 * label color), mode (isolated, or its shared fleet), `ssr` for an app that renders on the server (a column only
 * when one does) and navigator URL, then the shared packages served, the preview pages' path and, when an `ssr` app
 * runs, the render endpoint (`render`: its URL), and with `--proxy` the site behind it (`proxy`). Otherwise plain
 * lines: `Mariner Dev: url`, an aligned line per app, the shared packages, the previews, the render endpoint and the
 * proxy.
 */
export const DEV_READY = (
  url: string,
  apps: DevApp[],
  shared: string[] = [],
  preview?: string,
  render?: string,
  proxy?: DevProxyLine,
  socket?: { path: string; renderUrl: string },
) => {
  const interactive = isInteractive()
  const path = (full?: string) => (full?.startsWith(url) ? full.slice(url.length) : full)
  const previewPath = path(preview)
  const ssr = apps.some((app) => app.ssr)
  const rows = aligned([
    ...apps.map((app) => [app.name, modeOf(app), ...(ssr ? [app.ssr ? SSR_NOTE : ''] : []), app.navigator]),
    ...(shared.length > 0 ? [[SHARED_LABEL, shared.join(interactive ? style('dim', ' · ') : ', ')]] : []),
    ...(previewPath && apps.length > 0
      ? [[PREVIEW_LABEL, `${previewPath}${interactive ? style('dim', '/{app}') : ''}`]]
      : []),
    ...(render && ssr ? [[RENDER_LABEL, `${interactive ? style('dim', 'POST') : 'POST'} ${path(render)}`]] : []),
    ...(proxy
      ? [
          [
            PROXY_LABEL,
            `${proxy.origin} ${interactive ? style('dim', `outside ${proxy.root}/ · ${proxy.mode}`) : `outside ${proxy.root}/ (${proxy.mode})`}`,
          ],
        ]
      : []),
    ...(socket
      ? [
          [
            SOCKET_LABEL,
            `${socket.path} ${interactive ? style('dim', `POST ${new URL(socket.renderUrl).pathname} (and /page)`) : `(POST ${new URL(socket.renderUrl).pathname} and /page)`}`,
          ],
        ]
      : []),
  ])
  if (!interactive) return [`Mariner Dev: ${url}`, ...rows.map((row) => `  ${row.join('  ')}`)].join('\n')

  const lines = rows.map(([name, ...rest], i) => {
    const label = style([labelColor(name.trim()), 'bold'], name)
    if (i >= apps.length) return [label, ...rest].join('   ')
    // An app's row: its mode dim, its ssr note in color, its navigator URL
    const [mode, ...more] = rest
    const navigator = more.pop()!
    return [label, style('dim', mode), ...more.map((note) => style('cyan', note)), navigator].join('   ')
  })
  return renderBox(lines.join('\n'), ` Mariner dev · ${url} `, {
    rounded: true,
    contentPadding: 2,
    formatBorder: (text) => style('green', text),
  })
}

/** The dev console's keys, in the order the hint lists them */
export const SHORTCUT_KEYS = [
  { key: 'o', name: 'open' },
  { key: 'u', name: 'urls' },
  { key: 'r', name: 'restart' },
  { key: 't', name: 'types' },
  { key: 'l', name: 'request log' },
  { key: 'c', name: 'clear' },
  { key: 'q', name: 'quit' },
] as const

/** The line under the ready box: every key and what it does, in a word */
export const SHORTCUTS_HINT =
  '  ' +
  SHORTCUT_KEYS.map(({ key, name }) => `${style('bold', key)} ${style('dim', name)}`).join(style('dim', ' · ')) +
  style('dim', '   (h shows this)')

/** `h`: what each key does */
export const SHORTCUTS_HELP = (openUrl: string, requestLog: boolean) =>
  [
    style('bold', '  Shortcuts'),
    ...(
      [
        ['o', `open ${openUrl} in the browser`],
        ['u', 'show the apps and URLs again'],
        ['r', 'restart: find the apps again (new, removed, fleet.config.json) and reload their configs'],
        ['t', 'generate types (.mariner/mariner.d.ts)'],
        ['l', `turn the request log ${requestLog ? 'off' : 'on'}`],
        ['c', 'clear the screen'],
        ['q', 'quit (also Ctrl+C)'],
      ] as const
    ).map(([key, description]) => `  ${style('bold', key)}  ${style('dim', description)}`),
  ].join('\n')

export const OPENING = (url: string) => `opening ${url}`

export const OPEN_HINT = 'the dev index page; open your host page instead with --open <url> (or SAIL_OPEN)'

export const OPEN_FAILED = (url: string) => `could not open a browser (BROWSER=none?): open ${url} yourself`

export const RESTARTING = 'restarting the Vite servers...'

export const RESTARTED = (ms: number) => `restarted in ${ms} ms`

export const RESTART_FAILED = (message: string) => `restart failed: ${message}`

/** What a restart changed in the apps it runs: one line each */
export const APP_CHANGES = ({ added, removed, moved, rendered = [] }: AppChanges) => [
  ...added.map((app) => `added ${app.name} (${modeOf(app)}${app.ssr ? `, ${SSR_NOTE}` : ''}) ${app.navigator}`),
  ...removed.map((app) => `removed ${app.name}`),
  ...moved.map(({ name, from, to }) => `${name}: ${modeOf({ fleet: from })} → ${modeOf({ fleet: to })}`),
  ...rendered.map(({ name, ssr }) =>
    ssr
      ? `${name}: renders on the server now (ssr: true): its preview pages and the render endpoint`
      : `${name}: no longer renders on the server (ssr: true is gone)`,
  ),
]

export const BUSY = (what: string) => `${what} is still running`

export const GENERATING_TYPES_FOR = (apps: string[]) => `generating types: ${apps.join(', ')}`

export const NO_TYPESCRIPT_APPS = 'no TypeScript apps to generate types for'

export const TYPES_FAILED = (message: string) => `type generation failed: ${message}`

export const REQUEST_LOG = (on: boolean) => `request log ${on ? 'on' : 'off'}`
