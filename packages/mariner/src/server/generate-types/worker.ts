import { parentPort } from 'node:worker_threads'
import { generateTypes } from './generate-types'
import type { GenerateTypesOptions } from '../options'
import { answerTask, type TaskPayload } from '../worker-pool'

// The tool that wrote each app's declarations goes to the pool as an event (`sail generate` shows it)
parentPort?.on('message', ({ options, project }: TaskPayload<GenerateTypesOptions>) =>
  answerTask(
    (emit) => generateTypes(options, project, emit),
    (message) => parentPort?.postMessage(message),
  ),
)
