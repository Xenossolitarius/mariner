import { existsSync } from 'node:fs'
import { join } from 'node:path'
import readline from 'node:readline'
import { Worker } from 'node:worker_threads'
import { marinerPackage } from '../../utils/package-root'
import { describeError } from './page'
import type { ThreadData, ThreadSpawner } from './pool'

// The render pool's threads on Node (Bun and Deno have `node:worker_threads` too): each a `Worker` running the
// package's built `dist/server/render/thread.mjs`. Loaded with a dynamic import when the first call needs a thread

export { createRenderPool, threadCache } from './pool'

/** The built thread module (`src/server/render/thread.ts`), in the package's `dist/` (also when run from the sources) */
export const threadFile = () => join(marinerPackage().root, 'dist', 'server', 'render', 'thread.mjs')

/**
 * Threads over the dir `data` names; a thread that has no work keeps no process alive (`unref`). `output`: where the
 * lines their code prints go (`sail build --prerender`: stdout may be the JSON report's); without it, the process's own
 */
export const nodeSpawner = (data: ThreadData, output?: (line: string) => void): ThreadSpawner => {
  const file = threadFile()
  if (!existsSync(file)) throw new Error(`${file} is not built: run pnpm build in mariner-fe`)
  return (events) => {
    const worker = new Worker(file, { workerData: data, ...(output && { stdout: true, stderr: true }) })
    if (output) {
      for (const input of [worker.stdout, worker.stderr]) {
        readline.createInterface({ input, crlfDelay: Infinity }).on('line', (line) => line.trim() && output(line))
      }
    }
    worker.unref()
    let ended = false
    const end = (reason: string) => {
      if (ended) return
      ended = true
      events.exit(reason)
    }
    worker.on('message', events.message)
    worker.on('error', (error) => end(describeError(error)))
    worker.on('exit', (code) => end(`exit code ${code}`))
    return {
      post: (message) => worker.postMessage(message),
      terminate: () => {
        ended = true
        void worker.terminate()
      },
    }
  }
}
