import type { PrerenderedAppReport, PrerenderReport } from '../../server/build/events'
import { formatDuration, joinParts } from '../progress/format'

// Prerendering (`sail build --prerender`, server rendering, experimental): the build's lines. A module of its own (not
// ./index.ts): only the build's lazy chunk loads it, which keeps the CLI's startup code small

/** `--prerender`: the step's live row */
export const PRERENDERING = 'prerender  rendering the apps'

/** An app's renders in one line: its name alone for the one `default`, else the names (more than four: how many) */
const prerenderedApp = ({ name, files }: PrerenderedAppReport) => {
  const written = files.filter((file) => file.error === undefined)
  if (written.length === 1 && written[0]!.name === 'default') return name
  return `${name} (${written.length > 4 ? `${written.length} files` : written.map((file) => file.name).join(', ')})`
}

/** `--prerender`: what it wrote, and where (a release not live: in its own dir, until it goes live) */
export const PRERENDERED = (prerender: PrerenderReport) => {
  const apps = prerender.apps.filter((app) => app.files.some((file) => file.error === undefined))
  const waiting = apps.filter((app) => !app.live)
  return joinParts([
    `prerendered: ${apps.length > 0 ? apps.map(prerenderedApp).join(', ') : 'nothing'}`,
    waiting.length > 0 && waiting.length === apps.length ? 'not live (--no-promote)' : false,
    formatDuration(prerender.ms),
  ])
}

/** A file that was not written, or an app none was written of (its list failed) */
export const PRERENDER_FAILED = (fileOrApp: string, error: string) =>
  `${fileOrApp.includes('/') ? fileOrApp : `the HTML of ${fileOrApp}`} not written: ${error}`

export const PRERENDER_STEP_FAILED = (error: string) => `prerendering failed: ${error}`

export const PRERENDER_SKIPPED = 'nothing prerendered: the apps were not linked, or their releases not recorded'

/** After a build: the apps whose prerendered HTML holds cargo that runs per request elsewhere, as it was now */
export const PRERENDERED_CARGO = (apps: string[]) =>
  `cargo in the prerendered HTML: ${apps.join(', ')} (run once, now: build again for newer data)`
