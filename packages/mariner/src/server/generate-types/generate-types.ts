import fs from 'node:fs/promises'
import path from 'node:path'
import { rolldown } from 'rolldown'
import { dts } from 'rolldown-plugin-dts'
import { FILES } from '../../constants'
import { type MarinerProject, loadMarinerConfigFile } from '../../setup'
import type { GenerateTypesOptions, ServerOptions } from '../options'
import { WorkerPool } from '../worker-pool'
import { generateMarinerTypeFile } from './combine'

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

export const createTypeGeneratorServer = async (options: GenerateTypesOptions) => {
  const pool = new WorkerPool<GenerateTypesOptions>('server/generate-types/worker.mjs', options.threads)
  const tsProjects = options.projects.filter((project) => !project.isJs)
  await Promise.all(tsProjects.map((project) => pool.run({ options, project })))
  await pool.close()
  await generateMarinerTypeFile()
}
