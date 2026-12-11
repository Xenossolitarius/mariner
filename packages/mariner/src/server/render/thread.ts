import { parentPort, workerData } from 'node:worker_threads'
import { answerThread, type FromThread, type ThreadData } from './pool'
import { rendererService } from './renderer'
import type { ServiceCargoRun } from './service'

// A render pool's thread (server rendering, experimental; `pool.ts`, `pool-node.ts`): the render service over the
// dir on disk, answering the main thread's calls with their parts as they come (a streamed call's start, app and rest
// parts), then the result with each app's head part apart (the main thread merges a call's groups in page order)

const port = parentPort
if (!port) throw new Error('mariner-fe/server/render/thread runs in a render thread')
const data = workerData as ThreadData
const post = (message: FromThread) => port.postMessage(message)

const { service } = rendererService({
  dist: data.dist,
  rootBase: data.rootBase,
  ...(data.origin !== undefined && { origin: data.origin }),
  ...(data.overrides !== undefined && { overrides: data.overrides }),
  ...(data.overrideSecret !== undefined && { overrideSecret: data.overrideSecret }),
  ...(data.canary !== undefined && { canary: data.canary }),
  ...(data.releaseTtl !== undefined && { releaseTtl: data.releaseTtl }),
  ...(data.timeout !== undefined && { timeout: data.timeout }),
  ...(data.cache !== undefined && { cache: data.cache }),
  ...(data.cargoRuns && {
    onCargoRun: (app: string, run: ServiceCargoRun) => post({ type: 'cargo', app, run }),
  }),
})

port.on('message', answerThread(service, post))
post({ type: 'ready' })
