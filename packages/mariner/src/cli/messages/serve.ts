import { isInteractive, renderBox, style } from '../ui'

/*
 * What `sail serve` prints as it starts: its warnings and its ready box. A module of its own (not ./index.ts): only the
 * serve command's lazy chunk loads it, which keeps the CLI's startup code small.
 */

export const STARTING_SERVE = 'Starting production server...'

const readyBox = (
  title: string,
  color: 'green' | 'cyan',
  url: string,
  navigators: string[],
  preview?: string,
  notes: string[] = [],
) => {
  if (!isInteractive()) {
    return [
      `${title}: ${url}`,
      ...navigators.map((navigator) => `  ${navigator}`),
      ...(preview ? [`  preview: ${preview}`] : []),
      ...notes.map((note) => `  ${note}`),
    ].join('\n')
  }
  const apps = navigators.map((navigator) => `  ${style('green', '➜')} ${style('bold', navigator)}`).join('\n')
  const previews = preview ? `\n\n${style('dim', 'Preview pages:')}\n  ${style('green', '➜')} ${preview}` : ''
  const noted = notes.length > 0 ? `\n\n${notes.map((note) => style('yellow', note)).join('\n')}` : ''
  return renderBox(
    `${style(['green', 'bold'], url)}\n\n${style('dim', 'Navigators:')}\n${apps}${previews}${noted}`,
    ` ${title} `,
    {
      titleAlign: 'center',
      rounded: true,
      contentPadding: 2,
      formatBorder: (text) => style(color, text),
    },
  )
}

/**
 * `preview`: the preview pages' URL (`sail serve --preview`); `overrides`: `--overrides`, signed with a secret or not;
 * `render`: `--render`'s endpoint, and whether callers need the secret
 */
export const SERVE_READY = (
  url: string,
  navigators: string[],
  preview?: string,
  overrides?: 'on' | 'signed',
  render?: { endpoint: string; secret: boolean },
  proxy?: { origin: string; mode: string; root: string },
  workers?: number,
  probes?: { health: string; ready: string; warm: WarmSummary },
) =>
  readyBox('Mariner Serve', 'cyan', url, navigators, preview, [
    ...(overrides ? [OVERRIDES_ON(overrides)] : []),
    ...(render ? [RENDER_ON(render.endpoint, render.secret)] : []),
    ...(proxy ? [PROXY_ON(proxy.origin, proxy.mode, proxy.root)] : []),
    ...(workers ? [WORKERS_ON(workers)] : []),
    ...(probes ? [PROBES_ON(probes.health, probes.ready), ...WARMED(probes.warm, workers)] : []),
  ])

/** What warming did, as the ready box says it (a cluster: the slowest worker's time, each failure once) */
export type WarmSummary = {
  level: string
  ms: number
  cargo: number
  modules: number
  rendered: number
  failures: { app: string; what: string; error: string }[]
}

/** The health and readiness probes (experimental) */
export const PROBES_ON = (health: string, ready: string) =>
  `health: GET ${health} (the process answers) · GET ${ready} (warm, not stopping; experimental)`

const counted = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`

/** `--warm`: what was imported (and rendered) before ready, and what was left cold */
export const WARMED = (warm: WarmSummary, workers?: number) => {
  if (warm.level === 'none')
    return ['warm: none (--warm none): each module is imported by the first request that needs it']
  const done = [
    counted(warm.cargo, 'cargo module'),
    counted(warm.modules, 'server module'),
    ...(warm.level === 'render' ? [`${counted(warm.rendered, 'app')} rendered once`] : []),
  ].join(', ')
  return [
    `warm: ${warm.level} in ${warm.ms} ms${workers ? ' (the slowest worker; each warms before it listens)' : ''}: ${done}`,
    ...warm.failures.map(
      (failure) =>
        `warm: ${failure.app ? `${failure.app}'s ${failure.what}` : 'the dist dir'} failed, left cold: ${failure.error}`,
    ),
  ]
}

/** Ctrl+C or SIGTERM without workers */
export const SERVE_STOPPING =
  'stopping: /_mariner/ready answers 503, the requests being answered finish (10 s at most); Ctrl+C again to exit now'

/** `sail serve --workers <n>` (n > 1): the processes sharing the port */
export const WORKERS_ON = (workers: number) =>
  `workers: ${workers} processes answer the port (node:cluster), each the whole server with its own caches`

/** A worker died: another starts after `delay` ms */
export const WORKER_RESTART = (pid: number | undefined, how: string | number | null, delay: number) =>
  `worker ${pid ?? '?'} exited (${typeof how === 'number' ? `code ${how}` : (how ?? 'unknown')}): another starts in ${delay} ms`

/** The worker started in place of one that died listens (warmed first) */
export const WORKER_REPLACED = (pid: number | undefined, ms?: number) =>
  `worker ${pid ?? '?'} answers in its place${ms === undefined ? '' : ` (warmed in ${ms} ms first)`}`

/** Workers kept dying */
export const WORKERS_GAVE_UP = (deaths: number) =>
  `workers keep exiting (${deaths} times within 30 s): stopping. The lines above say why; run sail serve without --workers to see one process fail`

/** Ctrl+C or SIGTERM with workers */
export const WORKERS_STOPPING = (workers: number) =>
  `stopping ${workers} worker${workers === 1 ? '' : 's'}: each finishes the requests it is answering (10 s at most); Ctrl+C again to exit now`

/** `sail serve --proxy`: Mariner in front of the site (server rendering, experimental) */
export const PROXY_ON = (origin: string, mode: string, root: string) =>
  `proxy: ${origin} answers every path outside ${root}/, its pages' ssr islands rendered here (${mode}; experimental)`

/** `sail serve --proxy` or `sail dev --proxy` without `--rootBase` */
export const PROXY_NEEDS_ROOT_BASE =
  "--proxy needs --rootBase: the paths under /{rootBase}/ are Mariner's, all others the site's. Run with one, such as --rootBase mfe (sail serve: the one the build used)"

/** `sail serve --render`: where a backend asks for its islands (server rendering, experimental) */
export const RENDER_ON = (endpoint: string, secret: boolean) =>
  `render: POST ${endpoint} (experimental; ${secret ? 'Authorization: Bearer SAIL_RENDER_SECRET' : 'no secret: anyone who reaches this server can call it'})`

/** `sail serve --render` without `SAIL_RENDER_SECRET` */
export const RENDER_NO_SECRET =
  'SAIL_RENDER_SECRET is not set: anyone who reaches this server can call its render endpoint. Set it and send Authorization: Bearer <secret> from the backend, or keep the server where only the backend reaches it'

/** `SAIL_RENDER_SECRET` without `--render` */
export const RENDER_SECRET_UNUSED =
  'SAIL_RENDER_SECRET is set, but the render endpoint is off: pass --render to answer it'

/** Options (or their variables) for what is off: `--render-origin` without `--render`, `--proxy-base` without `--proxy` */
export const OPTIONS_UNUSED = (options: string[], what: string, flag: string) =>
  `${options.join(' and ')} ${options.length > 1 ? 'apply' : 'applies'} to ${what}, which is off: pass ${flag}`

/** `sail serve --overrides`: what testers can do */
export const OVERRIDES_ON = (kind: 'on' | 'signed') =>
  kind === 'signed'
    ? 'overrides: signed only (Mariner-Release header, /_mariner/override; sail releases sign)'
    : 'overrides: on (Mariner-Release header, /_mariner/override, ?mariner=): anyone can pick any release here'

/** `SAIL_OVERRIDE_SECRET` without `--overrides` */
export const OVERRIDE_SECRET_UNUSED =
  'SAIL_OVERRIDE_SECRET is set, but overrides are off: pass --overrides to take signed overrides'
