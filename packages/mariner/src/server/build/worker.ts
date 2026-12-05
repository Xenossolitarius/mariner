import { parentPort } from 'node:worker_threads'
import { buildNavigator } from './build'
import type { BuildServerOptions } from '../options'
import type { TaskPayload } from '../worker-pool'

parentPort?.on('message', async ({ options, project }: TaskPayload<BuildServerOptions>) => {
  await buildNavigator(options, project)

  parentPort?.postMessage(undefined)
})
