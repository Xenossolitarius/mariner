import { parentPort } from 'node:worker_threads'
import { generateTypes } from './generate-types'
import { answerTask, type TaskPayload } from '../worker-pool'

parentPort?.on('message', ({ options, project }: TaskPayload) =>
  answerTask(
    () => generateTypes(options, project),
    (message) => parentPort?.postMessage(message),
  ),
)
