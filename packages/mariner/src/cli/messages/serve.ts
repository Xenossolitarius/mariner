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
) =>
  readyBox('Mariner Serve', 'cyan', url, navigators, preview, [
    ...(overrides ? [OVERRIDES_ON(overrides)] : []),
    ...(render ? [RENDER_ON(render.endpoint, render.secret)] : []),
    ...(proxy ? [PROXY_ON(proxy.origin, proxy.mode, proxy.root)] : []),
  ])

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
