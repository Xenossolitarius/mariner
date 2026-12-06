import fs from 'node:fs/promises'
import path from 'node:path'
import { rolldown } from 'rolldown'
import { dts } from 'rolldown-plugin-dts'
import { FILES } from '../../constants'
import { type MarinerProject, loadMarinerConfigFile } from '../../setup'
import type { GenerateTypesOptions, ServerOptions } from '../options'
import { poolSize, withoutConfigs, WorkerPool } from '../worker-pool'
import { generateMarinerTypeFile } from './combine'
import type { GenerateAppReport, GenerateReport } from './events'

// Only the app's own files are bundled into its declarations. Package and virtual
// imports (vue, pinia, mariner-fe/navigator, navigator:*) stay as imports.
export const isExternalTypeImport = (id: string) => !id.startsWith('.') && !path.isAbsolute(id) && !id.startsWith('\0')

export const generateTypes = async (options: ServerOptions, project: MarinerProject) => {
  const config = (await loadMarinerConfigFile(options.env, project.root))?.config
  if (!config) return

  const outDir = path.join(process.cwd(), FILES.typeDir, project.mariner!)
  await fs.rm(outDir, { recursive: true, force: true })

  // Declarations only: rolldown-plugin-dts runs the project's TypeScript against the
  // app's own tsconfig (tsc on TS 5/6, tsgo on TS 7), so no Vite plugins are involved.
  const bundle = await rolldown({
    input: { index: path.join(project.root, project.navigator!) },
    cwd: project.root,
    external: isExternalTypeImport,
    logLevel: 'warn',
    plugins: [dts({ dtsOnly: true, cwd: project.root })],
  })
  try {
    await bundle.write({ dir: outDir, format: 'es' })
  } finally {
    await bundle.close()
  }
}

const since = (started: number) => Math.round(performance.now() - started)

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/**
 * `sail generate` (and `sail dev`, `keep`ing the other apps' declarations): each TypeScript app's
 * declarations on a worker, then `.mariner/mariner.d.ts`. `log` gets the thread count, the workers' lines
 * and the outcome. Without `onEvent` it rejects with the first app that fails; with it, every app runs,
 * each reported, and it resolves with the report (the combined file is written only when every app
 * succeeded; with `keep`, when any did)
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
    try {
      await pool.run(
        { options: sent, project },
        onEvent && {
          onStart: () => {
            appStarted = performance.now()
            onEvent({ type: 'task-start', task: name })
          },
          onOutput: (line) => onEvent({ type: 'log', task: name, level: 'info', message: line }),
        },
      )
      const ms = since(appStarted)
      onEvent?.({ type: 'task-end', task: name, ms })
      return { name, status: 'generated', ms }
    } catch (error) {
      if (!onEvent) throw error
      const report: GenerateAppReport = { name, status: 'failed', ms: since(appStarted), error: messageOf(error) }
      onEvent({ type: 'task-end', task: name, ms: report.ms, error: report.error })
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
  const combine = ok || (!!options.keep && apps.some((app) => app.status === 'generated'))
  const combined = combine ? await generateMarinerTypeFile(onEvent ? () => {} : log, { keep: options.keep }) : null
  const file = combined && path.relative(process.cwd(), combined.file).split(path.sep).join('/')
  if (combine) onEvent?.({ type: 'combined', file, apps: combined?.apps ?? [] })
  return { ok, threads, ms: since(started), apps, file }
}
