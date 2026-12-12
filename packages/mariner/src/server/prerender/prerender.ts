import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { SsrPrerenderEntry } from '../../config/ssr'
import { FILES } from '../../constants'
import { RENDERED_ATTRIBUTE } from '../../constants/render'
import { escapeHtml } from '../../navigator/escape'
import type { PrerenderedAppReport, PrerenderedFileReport } from '../build/events'
import type { AppManifest } from '../build/manifest'
import { readAppManifest, readRecord, readRecords, releaseDir, writeRecord } from '../releases/records'
import type { RenderedIsland, RenderIslandsResult } from '../render/call'
import { jsonLoss } from '../render/json'
import { describeError } from '../render/page'
import { createRenderPool } from '../render/pool'
import { nodeSpawner } from '../render/pool-node'
import { rendererService } from '../render/renderer'
import { placePrerendered, prerenderedDir } from './files'
import { writeLivePrerendered } from './settle'

// `sail build --prerender` (server rendering, experimental): each `ssr` app built now is rendered once per entry of its
// config (`ssr: { prerender }`) by the render service, in render threads, as a page view of its own, and the result is
// written beside the app's other files: `{name}.html`, the island ready to include in any page, and `{name}.json`, the
// same as the render endpoint answers it. After the releases are recorded, so the HTML names the release's module

/** How long one render may take, its cargo and loaders included: a build waits longer than a visitor */
export const PRERENDER_TIMEOUT = 30_000

/**
 * The site of a prerendered page's URL: no visitor asks for it, so a render that reads the request's origin reads this
 * one. Its path (and the page base) is what routes match
 */
const PRERENDER_ORIGIN = 'http://localhost'

/** An app to prerender: its renders, and the release the build recorded of it (none: `--no-release`) */
export type PrerenderTarget = { app: string; entries: SsrPrerenderEntry[]; release?: string }

export type PrerenderOptions = {
  /** `dist/{rootBase}`, linked, its releases recorded */
  distRoot: string
  /** The dist dir, and the path under it and in URLs */
  dist: string
  rootBase?: string
  /** `--public-url`'s origin: the HTML's URLs are on it (none: root-relative) */
  origin?: string
  /** `--prerender-base`: the path the pages are under, which the apps' routes match below and link with */
  base?: string
  threads: number
  targets: PrerenderTarget[]
  /** A line the apps' code printed while it rendered */
  onOutput?: (line: string) => void
}

const attributesOf = (attributes: Record<string, string>) =>
  Object.entries(attributes)
    .map(([name, value]) => (value === '' ? ` ${name}` : ` ${name}="${escapeHtml(value)}"`))
    .join('')

/**
 * The island of a render as a page includes it: the head part (its stylesheets, its cargo and state as JSON scripts),
 * then the tag with the app's HTML. No script that runs: the page loads Mariner's runtime itself, once
 */
export const prerenderedHtml = ({ head, islands }: Pick<RenderIslandsResult, 'head' | 'islands'>) => {
  const [{ app, id, attributes, html }] = islands as [RenderedIsland]
  const tag = attributesOf({ ...(id !== undefined && { id }), name: app, ...attributes })
  return `${head}${head ? '\n' : ''}<mariner-island${tag}>${html ?? ''}</mariner-island>\n`
}

/**
 * A render as its file keeps it: the render endpoint's answer, with everything the tag needs in `attributes` (the
 * entry's props and `loading`, and the mark of an island that is rendered already: a page that passes a proxy or a
 * backend's package later is not rendered again for it), and nothing of the call it came from (a page that includes it depends on no request,
 * and two builds of the same code write the same file)
 */
const keptResult = (entry: SsrPrerenderEntry, result: RenderIslandsResult): RenderIslandsResult => {
  const [island] = result.islands as [RenderedIsland]
  const { app, id, html, attributes, release } = island
  return {
    islands: [
      {
        app,
        ...(id !== undefined && { id }),
        html: html!,
        attributes: {
          ...(entry.props !== undefined && { props: JSON.stringify(entry.props) }),
          ...(entry.loading !== undefined && { loading: entry.loading }),
          ...attributes,
          [RENDERED_ATTRIBUTE]: '',
        },
        ...(release !== undefined && { release }),
        ms: 0,
      },
    ],
    head: result.head,
    context: '',
    cacheControl: 'no-cache',
    cookies: [],
  }
}

/** The apps whose cargo a render of `app` reads: its own, and those of the apps its server module imports or bundles */
const cargoApps = (distRoot: string, app: string) => {
  const found = new Set([app])
  for (const name of found) {
    const ssr = readAppManifest(distRoot, name)?.ssr
    for (const other of [...(ssr?.imports ?? []), ...(ssr?.bundles ?? [])]) found.add(other)
  }
  return found
}

/** HTML with nothing in it but comments (a framework's placeholder) */
const isBlank = (html: string) => html.replace(/<!--[\s\S]*?-->/g, '').trim() === ''

/** A cargo run the build saw: its value, or why it failed */
type CargoRun = { data: unknown; error?: string }

/**
 * Renders the targets and writes their files: into the release's dir and, when it is live, the app's (`--no-release`:
 * the app's only), named in the manifests. A render that fails is in the report and has no file; the others are
 * written. An app's first render goes alone: its cargo runs once for all its renders (a value JSON gives back is handed
 * to the next ones, any other runs again)
 */
export const prerenderApps = async (options: PrerenderOptions): Promise<PrerenderedAppReport[]> => {
  const { distRoot, rootBase = '', base = '', origin } = options
  // Every app's live release, whatever canary is on: the files are for every visitor
  const canary = Object.fromEntries([...readRecords(distRoot).keys()].map((app) => [app, null]))
  const settings = {
    dist: options.dist,
    rootBase,
    ...(origin && { origin }),
    // Each call names the release it renders: the one built now may not be live (`--no-promote`)
    overrides: true,
    canary,
    timeout: PRERENDER_TIMEOUT,
    cache: false as const,
  }
  const runs = new Map<string, CargoRun>()
  const { service, state, dispose } = rendererService(settings)
  const renders = options.targets.reduce((count, target) => count + target.entries.length, 0)
  const threads = Math.max(1, Math.min(options.threads, renders))
  const pool = createRenderPool({
    threads,
    main: service,
    state,
    timeout: PRERENDER_TIMEOUT,
    cache: false,
    onCargoRun: (app, { data, error }) => runs.set(app, { data, ...(error !== undefined && { error }) }),
    spawner: () => Promise.resolve(nodeSpawner({ ...settings, cargoRuns: true }, options.onOutput)),
  })

  // As many renders at once as there are threads: a render's time starts when a thread has it
  let free = threads
  const waiting: (() => void)[] = []
  const turn = async <T>(run: () => Promise<T>) => {
    if (free > 0) free--
    else await new Promise<void>((resolve) => waiting.push(resolve))
    try {
      return await run()
    } finally {
      const next = waiting.shift()
      if (next) next()
      else free++
    }
  }

  const render = async (
    target: PrerenderTarget,
    entry: SsrPrerenderEntry,
  ): Promise<{ file: PrerenderedFileReport; result?: RenderIslandsResult }> => {
    const { app, release } = target
    const started = performance.now()
    const file = {
      name: entry.name,
      ...(entry.url !== undefined && { url: entry.url }),
      file: `${app}/${FILES.prerenderedDir}/${entry.name}.html`,
    }
    const failed = (error: string) => ({
      file: { ...file, bytes: 0, ms: Math.round(performance.now() - started), error },
    })
    const loss = entry.props === undefined ? undefined : jsonLoss(entry.props)
    if (loss !== undefined) return failed(`its props are JSON only (${loss} is not)`)
    // The cargo of the apps rendered before, run once: the same data in every file of the build
    const cargo: Record<string, unknown> = {}
    for (const [name, run] of runs)
      if (run.error === undefined && jsonLoss(run.data) === undefined) cargo[name] = run.data
    if (entry.cargo !== undefined) cargo[app] = entry.cargo
    let result: RenderIslandsResult
    try {
      result = await pool.renderIslands(
        {
          islands: [{ app, id: entry.id ?? `${app}-${entry.name}`, ...(entry.props && { props: entry.props }) }],
          request: {
            url: `${PRERENDER_ORIGIN}${base}${entry.url ?? '/'}`,
            ...(release !== undefined && { headers: { 'mariner-release': `${app}@${release}` } }),
          },
          cargo,
          base,
        },
        { context: false },
      )
    } catch (error) {
      return failed(describeError(error))
    }
    const [island] = result.islands
    // A page cannot say its data is missing: no file without it
    for (const name of cargoApps(distRoot, app)) {
      const cargoError = name === app && entry.cargo !== undefined ? undefined : runs.get(name)?.error
      if (cargoError !== undefined) {
        return failed(`${name === app ? 'its cargo' : `the cargo of ${name}, which it imports,`} failed: ${cargoError}`)
      }
    }
    if (!island || island.html === undefined) return failed(island?.error ?? 'it rendered nothing')
    const kept = keptResult(entry, result)
    const bytes = Buffer.byteLength(prerenderedHtml(kept))
    const ms = Math.round(performance.now() - started)
    return { file: { ...file, bytes, ms, ...(isBlank(island.html) && { empty: true }) }, result: kept }
  }

  try {
    return await Promise.all(
      options.targets.map(async (target) => {
        const [first, ...others] = target.entries
        const rendered = first ? [await turn(() => render(target, first))] : []
        rendered.push(...(await Promise.all(others.map((entry) => turn(() => render(target, entry))))))
        const results = rendered.flatMap(({ file, result }) => (result ? [{ file, result }] : []))
        const live = await writeResults(distRoot, target, results)
        return {
          name: target.app,
          ...(target.release !== undefined && { release: target.release }),
          live,
          files: rendered.map(({ file }) => file),
        }
      }),
    )
  } finally {
    pool.close()
    await dispose()
  }
}

/** The app's files on disk and in its manifests; whether the app's dir has them (its live release's) */
const writeResults = async (
  distRoot: string,
  { app, release }: PrerenderTarget,
  results: { file: PrerenderedFileReport; result: RenderIslandsResult }[],
) => {
  const prerendered = results.map(({ file }) => ({ name: file.name, ...(file.url !== undefined && { url: file.url }) }))
  const withPrerendered = (manifest: AppManifest): AppManifest => {
    const { prerendered: _before, ...ssr } = manifest.ssr!
    return { ...manifest, ssr: { ...ssr, ...(prerendered.length > 0 && { prerendered }) } }
  }
  const write = async (dir: string) => {
    await fsp.mkdir(prerenderedDir(dir), { recursive: true })
    for (const { file, result } of results) {
      await fsp.writeFile(path.join(prerenderedDir(dir), `${file.name}.html`), prerenderedHtml(result))
      await fsp.writeFile(path.join(prerenderedDir(dir), `${file.name}.json`), `${JSON.stringify(result)}\n`)
    }
  }
  const liveManifest = readAppManifest(distRoot, app)
  const appDir = path.join(distRoot, app)
  const manifestFile = path.join(appDir, FILES.manifest)
  const writeManifest = (manifest: AppManifest) =>
    fsp.writeFile(manifestFile, `${JSON.stringify(withPrerendered(manifest), null, 2)}\n`)

  const record = release === undefined ? null : readRecord(distRoot, app, release)
  if (!record) {
    await write(appDir)
    await placePrerendered({
      manifest: withPrerendered(liveManifest!),
      from: appDir,
      to: appDir,
      entry: liveManifest!.entry,
    })
    await writeManifest(liveManifest!)
    return true
  }
  const dir = releaseDir(distRoot, app, record.id)
  const kept = { ...record, manifest: withPrerendered(record.manifest) }
  await write(dir)
  await placePrerendered({ manifest: kept.manifest, from: dir, to: dir, entry: record.manifest.entry })
  await writeRecord(distRoot, kept)
  if (liveManifest?.release?.id !== record.id || !fs.existsSync(manifestFile)) return false
  await writeLivePrerendered(distRoot, kept, liveManifest.ownPins === true)
  await writeManifest(liveManifest)
  return true
}
