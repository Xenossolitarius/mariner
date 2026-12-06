import { parentPort } from 'node:worker_threads'
import { buildNavigator } from './build'
import type { BuildServerOptions } from '../options'
import { answerTask, type TaskPayload } from '../worker-pool'

// Vite's lines and the cargo's runs go to the pool as events: the build reports them by app
parentPort?.on('message', ({ options, project }: TaskPayload<BuildServerOptions>) =>
  answerTask(
    (emit) => buildNavigator(options, project, emit),
    (message) => parentPort?.postMessage(message),
  ),
)
