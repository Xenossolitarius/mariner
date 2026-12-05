import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import type { MarinerProject } from '../setup'
import type { ServerOptions } from './options'

export type TaskPayload<Options extends ServerOptions = ServerOptions> = {
  options: Options
  project: MarinerProject
}

type Task<Options extends ServerOptions> = {
  payload: TaskPayload<Options>
  resolve: () => void
}

/**
 * The package's built `dist/`, where the workers are. This file (src/server/) and the CLI bundle it
 * ends up in (dist/cli/index.mjs) both sit two levels below the package root, so the CLI run from
 * source uses the built workers too.
 */
const distDir = () => path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../dist')

/** Runs tasks on a fixed set of worker threads, one task per worker at a time */
export class WorkerPool<Options extends ServerOptions = ServerOptions> {
  private workers: Worker[] = []
  private idle: Worker[] = []
  private queue: Task<Options>[] = []

  /** @param workerFile the worker's path in `dist/` (`server/build/worker.mjs`) */
  constructor(workerFile: string, size?: number) {
    // Half the cores, at most 4, unless --threads says otherwise; never none
    const count = Math.max(1, size ?? Math.min(Math.floor(os.cpus().length / 2), 4))
    console.log(`Working with ${count} threads`)

    const file = path.join(distDir(), workerFile)
    for (let i = 0; i < count; i++) {
      const worker = new Worker(file)
      this.workers.push(worker)
      this.idle.push(worker)
    }
  }

  run(payload: TaskPayload<Options>): Promise<void> {
    return new Promise((resolve) => {
      // Workers get a structured clone: a JSON round trip drops what cannot be cloned (functions in loaded configs)
      this.queue.push({ payload: JSON.parse(JSON.stringify(payload)) as TaskPayload<Options>, resolve })
      this.dispatch()
    })
  }

  private dispatch() {
    while (this.idle.length > 0 && this.queue.length > 0) {
      const worker = this.idle.shift()!
      const task = this.queue.shift()!
      worker.once('message', () => {
        this.idle.push(worker)
        task.resolve()
        this.dispatch()
      })
      worker.postMessage(task.payload)
    }
  }

  async close() {
    await Promise.all(this.workers.map((worker) => worker.terminate()))
  }
}
