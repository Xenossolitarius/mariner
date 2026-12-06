import fs from 'node:fs/promises'
import path from 'node:path'
import { type InputOptions, rolldown } from 'rolldown'
import { dts } from 'rolldown-plugin-dts'
import { FILES } from '../../constants'
import { type MarinerProject, loadMarinerConfigFile } from '../../setup'
import { declarationSources, isVueFile } from '../dev/sources'
import type { GenerateTypesOptions, ServerOptions } from '../options'
import { poolSize, withoutConfigs, WorkerPool } from '../worker-pool'
import { generateMarinerTypeFile } from './combine'
import type { DeclarationTool, EmitterChoice } from './emitter'
import type { GenerateAppReport, GenerateReport } from './events'

// Only the app's own files are bundled into its declarations. Package and virtual
// imports (vue, pinia, mariner-fe/navigator, navigator:*) stay as imports.
export const isExternalTypeImport = (id: string) => !id.startsWith('.') && !path.isAbsolute(id) && !id.startsWith('\0')

/** What a type worker reports about an app: the tool that wrote its declarations, and why not a better one */
export type DeclarationsEvent = { type: 'declarations'; tool: DeclarationTool; note?: string }

/** Rolldown with rolldown-plugin-dts over one input: the declarations bundled into `{outDir}/index.d.ts` */
export const bundleDeclarations = async (
  input: string,
  cwd: string,
  outDir: string,
  plugins: InputOptions['plugins'],
) => {
  const bundle = await rolldown({
    input: { index: input },
    cwd,
    external: isExternalTypeImport,
    logLevel: 'warn',
    plugins,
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
 * bundled from there, or the compiler-sfc sidecars; any other, rolldown-plugin-dts with the app's TypeScript.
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

  const vueFiles = declarationSources(entry).filter(isVueFile)
  if (vueFiles.length > 0) {
    // A chunk of its own: only a navigator whose declarations can come from .vue files loads the Vue tools' code
    const { vueDeclarations } = await import('./vue-declarations')
    return vueDeclarations({ project, entry, vueFiles, outDir, emit, bundle: bundleDeclarations })
  }
  emit?.({ type: 'declarations', tool: 'typescript' })
  // Declarations only: rolldown-plugin-dts runs the project's TypeScript against the app's own tsconfig (tsc on
  // TS 5/6, tsgo on TS 7), so no Vite plugins are involved
  await bundleDeclarations(entry, project.root, outDir, [dts({ dtsOnly: true, cwd: project.root })])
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
  const sent = { ...withoutConfigs(options), onEvent: undefined }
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
  const combined = combine ? await generateMarinerTypeFile(onEvent ? () => {} : log, { keep: options.keep }) : null
  const file = combined && path.relative(process.cwd(), combined.file).split(path.sep).join('/')
  if (combine) onEvent?.({ type: 'combined', file, apps: combined?.apps ?? [] })
  return { ok, threads, ms: since(started), apps, file }
}
