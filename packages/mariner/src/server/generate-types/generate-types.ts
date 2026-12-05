import fs from 'node:fs/promises'
import path from 'node:path'
import { rolldown } from 'rolldown'
import { dts } from 'rolldown-plugin-dts'
import { ServerOptions } from '../server'
import { MarinerProject, loadMarinerConfigFile } from '../..'
import { FILES } from '../../constants'
import { generateMarinerTypeFile } from './combine'
import WorkerPool from '../worker-pool'

// Only the app's own files are bundled into its declarations. Package and virtual
// imports (vue, pinia, mariner-fe/navigator, navigator:*) stay as imports.
export const isExternalTypeImport = (id: string) => !id.startsWith('.') && !path.isAbsolute(id) && !id.startsWith('\0')

export const generateTypes = async (serverOps: ServerOptions, project: MarinerProject) => {
  const config = (await loadMarinerConfigFile(serverOps.commands, project.root))?.config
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

export const createTypeGeneratorServer = async (options: ServerOptions) => {
  const pool = new WorkerPool('server/generate-types/worker.mjs', options.commands.threads)
  const tsProjects = options.projects.filter((project) => !project.isJs)
  await Promise.all(tsProjects.map((project) => pool.run({ options, project })))
  await pool.close()
  await generateMarinerTypeFile()
}
