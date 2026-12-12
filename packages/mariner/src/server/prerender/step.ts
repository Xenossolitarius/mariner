import path from 'node:path'
import { prerenderEntries } from '../../config/ssr-prerender'
import type { MarinerProject } from '../../setup'
import type { BuildWarning, PrerenderedAppReport, ReleasesReport } from '../build/events'
import { readAppManifest, readRecords } from '../releases/records'
import { describeError } from '../render/page'
import { readAppManifests } from '../shared/shared-dir'
import { removePrerendered } from './files'
import type { PrerenderTarget } from './prerender'

// What `sail build` does around its prerendered HTML: which apps it renders, and what it says of the files there were

type AppWarning = { app: string; warning: BuildWarning }

const warningOf = (app: string, message: string): AppWarning => ({ app, warning: { code: 'prerender', message } })

/** `--prerender` without an app to render: said once, as the build's */
export const NOTHING_TO_PRERENDER =
  'nothing to write: no app of this build renders on the server (ssr: true in its mariner.config)'

/** `--no-release` in a dir whose app has releases: what renders an app takes its live release, and there is none */
export const PRERENDER_NEEDS_RELEASE = (app: string) =>
  `${app} has releases in this dir and --no-release records none of this build, so it cannot be rendered: build it without --no-release`

export const PRERENDERED_GONE = (app: string) =>
  `its prerendered HTML (the release's before) is gone from ${app}/prerendered/: this build wrote none of it (--prerender)`

/** `prerender: []`, or a function that gave no render */
export const PRERENDER_NO_RENDERS = 'its ssr.prerender lists no render: no HTML is written'

export const PRERENDERED_OUTDATED = (app: string, others: string[]) =>
  `its prerendered HTML holds ${others.join(', ')} as before this build: build ${app} with --prerender too`

/** An app whose routes are elsewhere: its files hold an island without content */
export const PRERENDERED_EMPTY = (files: string[]) =>
  `rendered nothing into ${files.join(', ')}: an app with routes needs the path of one (ssr: { prerender: [{ name, url: '/shop/42' }] })`

/** The apps whose prerendered HTML is empty */
export const emptyWarnings = (apps: PrerenderedAppReport[]): AppWarning[] =>
  apps.flatMap(({ name, files }) => {
    const empty = files.filter((file) => file.empty).map((file) => `${file.name}.html`)
    return empty.length > 0 ? [warningOf(name, PRERENDERED_EMPTY(empty))] : []
  })

/**
 * The apps this build prerenders, with their renders (a config's function is called here, the apps' at once) and
 * releases, and what it says about the others. A list that cannot be made is its app's failure alone
 */
export const prerenderTargets = async (
  distRoot: string,
  projects: MarinerProject[],
  built: string[],
  releases: ReleasesReport | null,
): Promise<{ targets: PrerenderTarget[]; warnings: AppWarning[] }> => {
  const recorded = readRecords(distRoot)
  const found = await Promise.all(
    built.map(async (app): Promise<PrerenderTarget | undefined> => {
      const config = projects.find((one) => one.mariner === app)?.configFile?.config ?? {}
      const release = releases?.apps.find((one) => one.name === app)?.id
      const target = { app, ...(release !== undefined && { release }) }
      try {
        const entries = await prerenderEntries(config)
        return entries && { ...target, entries }
      } catch (error) {
        return { ...target, entries: [], error: describeError(error) }
      }
    }),
  )
  const targets = found.filter((target) => target !== undefined)
  const homeless = targets.find((target) => target.release === undefined && recorded.has(target.app))
  if (homeless) throw new Error(PRERENDER_NEEDS_RELEASE(homeless.app))
  return {
    targets,
    warnings:
      targets.length === 0
        ? [warningOf('--prerender', NOTHING_TO_PRERENDER)]
        : targets.flatMap(({ app, entries, error }) =>
            entries.length === 0 && error === undefined ? [warningOf(app, PRERENDER_NO_RENDERS)] : [],
          ),
  }
}

/**
 * The apps built now whose live release has no prerendered HTML: the files in their dir are the release's before, so
 * they go. A warning for each that had some (`before`)
 */
export const removeOutdated = async (distRoot: string, built: string[], before: ReadonlySet<string>) => {
  const warnings: AppWarning[] = []
  for (const app of built) {
    if (!before.has(app) || readAppManifest(distRoot, app)?.ssr?.prerendered) continue
    await removePrerendered(path.join(distRoot, app))
    warnings.push(warningOf(app, PRERENDERED_GONE(app)))
  }
  return warnings
}

/** The apps not built now whose prerendered HTML holds an app that was (its server module imports or bundles it) */
export const outdatedWarnings = (distRoot: string, built: string[]): AppWarning[] =>
  readAppManifests(distRoot).flatMap((manifest) => {
    if (!manifest.ssr?.prerendered || built.includes(manifest.name)) return []
    const others = [...(manifest.ssr.imports ?? []), ...(manifest.ssr.bundles ?? [])].filter((app) =>
      built.includes(app),
    )
    return others.length > 0 ? [warningOf(manifest.name, PRERENDERED_OUTDATED(manifest.name, others))] : []
  })
