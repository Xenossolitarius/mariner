import { readFileSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { type InputOptions, type Plugin, rolldown } from 'rolldown'
import { dts } from 'rolldown-plugin-dts'
import { FILES } from '../../constants'
import { type MarinerProject, loadMarinerConfigFile } from '../../setup'
import { declarationSources, isSvelteFile, isVueFile } from '../dev/sources'
import type { GenerateTypesOptions, ServerOptions } from '../options'
import { poolSize, withoutConfigs, WorkerPool } from '../worker-pool'
import { generateMarinerTypeFile, routeCount } from './combine'
import type { DeclarationTool, EmitterChoice } from './emitter'
import type { GenerateAppReport, GenerateReport } from './events'
import { appTsconfig, mappedExtensions } from './tsconfig'

// Only the app's own files are bundled into its declarations. Package and virtual
// imports (vue, pinia, mariner-fe/navigator, navigator:*) stay as imports.
export const isExternalTypeImport = (id: string) => !id.startsWith('.') && !path.isAbsolute(id) && !id.startsWith('\0')

/** What a type worker reports about an app: the tool that wrote its declarations, and why not a better one */
export type DeclarationsEvent = { type: 'declarations'; tool: DeclarationTool; note?: string }

/** `declare global` in a module: an augmentation of the page's globals (Lighthouse's `MarinerState`, `Window`) */
const DECLARES_GLOBAL = /\bdeclare\s+global\b/

/** A script file's specifier as a declaration import names it: `.ts`/`.tsx` without, `.mts` as `.mjs` */
const DECLARATION_SPECIFIER: [RegExp, string][] = [
  [/\.d\.ts$|\.tsx?$/, ''],
  [/(?:\.d)?\.mts$/, '.mjs'],
  [/(?:\.d)?\.cts$/, '.cjs'],
]

/**
 * The TypeScript modules the navigator reaches (`declarationSources`, the entry left out) that augment the global
 * scope, as imports relative to the entry (`./src/cart`). rolldown-plugin-dts keeps a module's declarations only
 * for the types the entry names, so an app's `declare global { interface MarinerState … }` in a module whose
 * types the navigator never names would not reach `.mariner/mariner.d.ts`: {@link keepGlobalAugmentations}
 * imports them from the entry's declarations. JavaScript and `.vue` files are left out
 */
export const globalAugmentations = (entry: string, sources = declarationSources(entry)) => {
  const specifiers: string[] = []
  for (const file of sources) {
    if (path.normalize(file) === path.normalize(entry)) continue
    const rule = DECLARATION_SPECIFIER.find(([pattern]) => pattern.test(file))
    if (!rule) continue
    let text: string
    try {
      text = readFileSync(file, 'utf8')
    } catch {
      continue
    }
    if (!DECLARES_GLOBAL.test(text)) continue
    const relative = path.relative(path.dirname(entry), file.replace(rule[0], rule[1])).split(path.sep).join('/')
    specifiers.push(relative.startsWith('.') ? relative : `./${relative}`)
  }
  return specifiers
}

/**
 * The entry's declarations import the modules that augment the global scope (`globalAugmentations`), for their
 * side effects: rolldown-plugin-dts then keeps their `declare global` blocks (and what those name)
 */
export const keepGlobalAugmentations = (specifiers: string[]): Plugin => ({
  name: 'mariner-keep-global-augmentations',
  transform: {
    order: 'pre',
    filter: { id: /\.d\.[cm]?ts$/ },
    handler(code, id) {
      if (!this.getModuleInfo(id)?.isEntry) return null
      return `${code}\n${specifiers.map((specifier) => `import ${JSON.stringify(specifier)};`).join('\n')}\n`
    },
  },
})

/**
 * Rolldown with rolldown-plugin-dts over one input: the declarations bundled into `{outDir}/index.d.ts`, with
 * the global augmentations of the modules `augmentations` names (`globalAugmentations`)
 */
export const bundleDeclarations = async (
  input: string,
  cwd: string,
  outDir: string,
  plugins: InputOptions['plugins'],
  augmentations: string[] = [],
) => {
  const bundle = await rolldown({
    input: { index: input },
    cwd,
    external: isExternalTypeImport,
    logLevel: 'warn',
    plugins: augmentations.length > 0 ? [keepGlobalAugmentations(augmentations), plugins] : plugins,
  })
  try {
    await bundle.write({ dir: outDir, format: 'es' })
  } finally {
    await bundle.close()
  }
}

/**
 * One app's declarations, bundled into `{typesDir}/{app}/index.d.ts` (default `.mariner/` in the working
 * directory). A navigator whose declarations can come from `.vue` files gets the tool `chooseEmitter` picks
 * from the app's install (`vue-declarations.ts`): its Vue-aware declaration emit, run into a temp dir and
 * bundled from there, or the compiler-sfc sidecars; one from `.svelte` files the svelte/compiler sidecars
 * (`svelte-declarations.ts`); any other, rolldown-plugin-dts with the app's TypeScript.
 * `emit` gets the tool (and the note of a fallback)
 */
export const generateTypes = async (
  options: ServerOptions & Pick<GenerateTypesOptions, 'typesDir'>,
  project: MarinerProject,
  emit?: (event: DeclarationsEvent) => void,
): Promise<EmitterChoice | undefined> => {
  const config = (await loadMarinerConfigFile(options.env, project.root))?.config
  if (!config) return

  const outDir = path.join(options.typesDir ?? path.join(process.cwd(), FILES.typeDir), project.mariner!)
  await fs.rm(outDir, { recursive: true, force: true })
  const entry = path.join(project.root, project.navigator!)

  const sources = declarationSources(entry)
  const vueFiles = sources.filter(isVueFile)
  const augmentations = globalAugmentations(entry, sources)
  const svelteFiles = sources.filter(isSvelteFile)
  const tsconfig = appTsconfig(project.root, entry)
  if (vueFiles.length > 0 || (svelteFiles.length === 0 && tsconfig && mappedExtensions(tsconfig).length > 0)) {
    // A chunk of its own: only a navigator whose declarations can come from .vue files, or whose tsconfig has content
    // mappers (TypeScript 7.1+: rolldown-plugin-dts takes no such config), loads the Vue tools' code
    const { vueDeclarations } = await import('./vue-declarations')
    return vueDeclarations({
      project,
      entry,
      vueFiles,
      outDir,
      emit,
      bundle: (input, cwd, dir, plugins) => bundleDeclarations(input, cwd, dir, plugins, augmentations),
    })
  }
  if (svelteFiles.length > 0) {
    // A chunk of its own too: only a navigator whose declarations can come from .svelte files loads it
    const { svelteDeclarations } = await import('./svelte-declarations')
    return svelteDeclarations({
      project,
      entry,
      svelteFiles,
      outDir,
      emit,
      bundle: (input, cwd, dir, plugins) => bundleDeclarations(input, cwd, dir, plugins, augmentations),
    })
  }
  emit?.({ type: 'declarations', tool: 'typescript' })
  // Declarations only: rolldown-plugin-dts runs the project's TypeScript against the app's own tsconfig (tsc on
  // TS 5/6, tsgo on TS 7), so no Vite plugins are involved
  const plugins = [dts({ dtsOnly: true, cwd: project.root, tsconfig: tsconfig ?? undefined })]
  await bundleDeclarations(entry, project.root, outDir, plugins, augmentations)
  return { tool: 'typescript' }
}

const since = (started: number) => Math.round(performance.now() - started)

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

const isDeclarationsEvent = (event: unknown): event is DeclarationsEvent =>
  (event as DeclarationsEvent | null)?.type === 'declarations'

/**
 * `sail generate` (and `sail dev`, `keep`ing the other apps' declarations): each TypeScript app's
 * declarations on a worker, then `.mariner/mariner.d.ts`. `log` gets the thread count, the workers' lines
 * and the outcome. Without `onEvent` it rejects with the first app that fails; with it, every app runs,
 * each reported, and it resolves with the report (the combined file is written only when every app
 * succeeded; with `keep`, when any did). With `typesDir` (`sail build --types`) each app's declarations
 * stay in `{typesDir}/{app}/index.d.ts` and nothing is combined
 */
export const createTypeGeneratorServer = async (
  options: GenerateTypesOptions,
  log?: (message: string) => void,
): Promise<GenerateReport> => {
  const started = performance.now()
  const { onEvent } = options
  const sent = { ...withoutConfigs(options), onEvent: undefined, routes: undefined }
  const tsProjects = sent.projects.filter((project) => !project.isJs)
  const skipped = sent.projects.filter((project) => project.isJs).map((project) => project.mariner!)
  const threads = Math.min(poolSize(options.threads), Math.max(1, tsProjects.length))
  onEvent?.({ type: 'start', threads, apps: tsProjects.map((project) => project.mariner!), skipped })

  // With a log of its own (the dev console), the workers' lines (TypeScript notices) go there too
  const pool = new WorkerPool<GenerateTypesOptions>(
    'server/generate-types/worker.mjs',
    onEvent ? threads : options.threads,
    onEvent ? () => {} : log,
    onEvent ? (line) => onEvent({ type: 'log', task: '', level: 'info', message: line }) : log,
  )
  const generate = async (project: MarinerProject): Promise<GenerateAppReport> => {
    const name = project.mariner!
    let appStarted = performance.now()
    let used: Pick<GenerateAppReport, 'tool' | 'note'> = {}
    try {
      await pool.run(
        { options: sent, project },
        {
          onEvent: (event) => {
            if (isDeclarationsEvent(event)) used = { tool: event.tool, ...(event.note && { note: event.note }) }
          },
          ...(onEvent && {
            onStart: () => {
              appStarted = performance.now()
              onEvent({ type: 'task-start', task: name })
            },
            onOutput: (line: string) => onEvent({ type: 'log', task: name, level: 'info', message: line }),
          }),
        },
      )
      const ms = since(appStarted)
      onEvent?.({ type: 'task-end', task: name, ms, ...used })
      return { name, status: 'generated', ms, ...used }
    } catch (error) {
      if (!onEvent) throw error
      const report: GenerateAppReport = {
        name,
        status: 'failed',
        ms: since(appStarted),
        error: messageOf(error),
        ...used,
      }
      onEvent({ type: 'task-end', task: name, ms: report.ms, error: report.error, ...used })
      return report
    }
  }

  let apps: GenerateAppReport[]
  try {
    apps = await Promise.all(tsProjects.map(generate))
  } finally {
    await pool.close()
  }
  apps.push(...skipped.map((name): GenerateAppReport => ({ name, status: 'skipped', ms: 0 })))

  const ok = apps.every((app) => app.status !== 'failed')
  if (options.typesDir) return { ok, threads, ms: since(started), apps, file: null }
  const combine = ok || (!!options.keep && apps.some((app) => app.status === 'generated'))
  // `MarinerRoutes`: every app's tables, read by Mariner's parser (a chunk loaded only now), JavaScript apps too
  const routes = !combine
    ? {}
    : options.routes
      ? await options.routes()
      : await (await import('../helm/dev-routes')).appsRoutesOf(sent.projects)
  const combined = combine
    ? await generateMarinerTypeFile(onEvent ? () => {} : log, { keep: options.keep, routes })
    : null
  const file = combined && path.relative(process.cwd(), combined.file).split(path.sep).join('/')
  const named = routeCount(routes)
  if (combine) onEvent?.({ type: 'combined', file, apps: combined?.apps ?? [], ...(named > 0 && { routes: named }) })
  return { ok, threads, ms: since(started), apps, file }
}
