import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { parentPort, Worker, workerData } from 'node:worker_threads'
import type { MarinerProject } from '../setup'
import { onDeno } from '../utils/runtime'
import type { ServerOptions } from './options'

export type TaskPayload<Options extends ServerOptions = ServerOptions> = {
  options: Options
  project: MarinerProject
}

/** What a task's caller hears while it runs (each optional) */
export type TaskHooks<Event = unknown> = {
  /** A worker took the task (it may have waited in the queue until then) */
  onStart?: () => void
  /** The worker reported something about the task (`emit` in `answerTask`) */
  onEvent?: (event: Event) => void
  /**
   * A line the worker printed while it ran the task, when the pool captures the workers' output. Lines
   * a worker prints go to its running task, else to the last one it ran: stdout is a stream of its own,
   * so a line printed just before the answer can arrive after it
   */
  onOutput?: (line: string) => void
}

type Task<Options extends ServerOptions> = {
  payload: TaskPayload<Options>
  hooks: TaskHooks
  resolve: () => void
  reject: (error: Error) => void
}

/** What a worker answers for a task: nothing, or why it failed */
export type TaskResult = { error?: { message: string; stack?: string } }

/** What a worker posts: an event of the task it runs, then its answer; on Deno what it prints too (`postsOutput`) */
export type WorkerMessage = { event: unknown } | { output: string } | ({ done: true } & TaskResult)

/** What a worker is started with: whether it posts what it prints (Deno does not capture a thread's output) */
export type WorkerStart = { postsOutput?: boolean }

/**
 * The worker side: runs the task and answers, with the error when it throws (the worker lives on).
 * `emit` posts an event of the task (JSON-safe data) to the pool, before the answer.
 */
export const answerTask = async (
  task: (emit: (event: unknown) => void) => Promise<unknown>,
  post: (message: WorkerMessage) => void,
) => {
  try {
    await task((event) => post({ event }))
    post({ done: true })
  } catch (error) {
    post({
      done: true,
      error: error instanceof Error ? { message: error.message, stack: error.stack } : { message: String(error) },
    })
  }
}

/** A worker of a pool: runs each task the pool sends it (`answerTask`) */
export const answerTasks = <Options extends ServerOptions>(
  run: (payload: TaskPayload<Options>, emit: (event: unknown) => void) => Promise<unknown>,
) => {
  const post = (message: WorkerMessage) => parentPort?.postMessage(message)
  const printing = (workerData as WorkerStart | null)?.postsOutput
    ? import('./worker-output').then(({ postOutput }) => postOutput((output) => post({ output })))
    : undefined
  parentPort?.on('message', async (payload: TaskPayload<Options>) => {
    if (printing) await printing
    await answerTask((emit) => run(payload, emit), post)
  })
}

/** The threads a pool works with: `--threads`, else half the cores, at most 4; never none */
export const poolSize = (size?: number) => Math.max(1, size ?? Math.min(Math.floor(os.cpus().length / 2), 4))

/**
 * The options as a worker gets them: the apps without their loaded configs, which the worker loads
 * itself. A config a Vite server has used cannot be sent: Vite attaches itself to its plugins (in
 * `sail dev`, where `t` runs, plugin-vue's options point at the running server), a circular structure
 */
export const withoutConfigs = <Options extends ServerOptions>(options: Options): Options => {
  const bare = (project: MarinerProject): MarinerProject => ({ ...project, configFile: null })
  return {
    ...options,
    setup: { ...options.setup, projects: options.setup.projects.map(bare) },
    projects: options.projects.map(bare),
    fleetGroups: options.fleetGroups?.map((group) => ({ ...group, projects: group.projects.map(bare) })),
  }
}

/**
 * The package's built `dist/`, where the workers are. This file (src/server/) and the CLI bundle it
 * ends up in (dist/cli/index.mjs) both sit two levels below the package root, so the CLI run from
 * source uses the built workers too.
 */
const distDir = () => path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../dist')

/**
 * Runs tasks on a fixed set of worker threads, one task per worker at a time. A task the worker
 * fails rejects with the worker's error; a worker that crashes is replaced.
 */
export class WorkerPool<Options extends ServerOptions = ServerOptions> {
  private workers: Worker[] = []
  private idle: Worker[] = []
  private queue: Task<Options>[] = []
  private running = new Map<Worker, Task<Options>>()
  /** The task each worker ran last: its output may arrive after its answer */
  private last = new Map<Worker, Task<Options>>()
  private closed = false
  private readonly file: string

  /**
   * @param workerFile the worker's path in `dist/` (`server/build/worker.mjs`)
   * @param log where the pool says how many threads it works with
   * @param output where the workers' own stdout and stderr lines go (a task's `onOutput` first);
   *   without it they share the process's
   */
  constructor(
    workerFile: string,
    size?: number,
    log: (message: string) => void = console.log,
    private readonly output?: (line: string) => void,
  ) {
    const count = poolSize(size)
    log(`Working with ${count} threads`)

    this.file = path.join(distDir(), workerFile)
    for (let i = 0; i < count; i++) this.spawn()
  }

  private spawn() {
    const { output } = this
    // Deno's threads print to the terminal even when their output is captured: they post it instead
    const posted = output && onDeno() ? new PassThrough() : undefined
    const start: WorkerStart = { postsOutput: true }
    const worker = new Worker(this.file, output && (posted ? { workerData: start } : { stdout: true, stderr: true }))
    if (output) {
      const forward = (line: string) => {
        if (!line.trim()) return
        const onOutput = (this.running.get(worker) ?? this.last.get(worker))?.hooks.onOutput
        if (onOutput) onOutput(line)
        else output(line)
      }
      for (const input of posted ? [posted] : [worker.stdout, worker.stderr]) {
        readline.createInterface({ input, crlfDelay: Infinity }).on('line', forward)
      }
    }
    worker.on('message', (message: WorkerMessage) => {
      if ('output' in message) posted?.write(message.output)
      else this.answered(worker, message)
    })
    worker.on('error', (error: unknown) =>
      this.crashed(worker, error instanceof Error ? error : new Error(String(error))),
    )
    this.workers.push(worker)
    this.idle.push(worker)
  }

  private answered(worker: Worker, message: Exclude<WorkerMessage, { output: string }>) {
    const task = this.running.get(worker)
    if (!task) return
    if ('event' in message) {
      task.hooks.onEvent?.(message.event)
      return
    }
    this.running.delete(worker)
    this.last.set(worker, task)
    this.idle.push(worker)
    if (message.error) {
      const error = new Error(message.error.message)
      if (message.error.stack) error.stack = message.error.stack
      task.reject(error)
    } else {
      task.resolve()
    }
    this.dispatch()
  }

  private crashed(worker: Worker, error: Error) {
    const task = this.running.get(worker)
    this.running.delete(worker)
    worker.removeAllListeners('message')
    this.workers = this.workers.filter((other) => other !== worker)
    this.idle = this.idle.filter((other) => other !== worker)
    task?.reject(error)
    if (this.closed) return
    this.spawn()
    this.dispatch()
  }

  /** Runs a task on the next free worker; `hooks` hear its start, its events and its output lines */
  run<Event = unknown>(payload: TaskPayload<Options>, hooks: TaskHooks<Event> = {}): Promise<void> {
    return new Promise((resolve, reject) => {
      // Workers get a structured clone: a JSON round trip drops what cannot be cloned (functions in loaded configs)
      const sent = JSON.parse(JSON.stringify(payload)) as TaskPayload<Options>
      this.queue.push({ payload: sent, hooks: hooks as TaskHooks, resolve, reject })
      this.dispatch()
    })
  }

  private dispatch() {
    while (this.idle.length > 0 && this.queue.length > 0) {
      const worker = this.idle.shift()!
      const task = this.queue.shift()!
      this.running.set(worker, task)
      task.hooks.onStart?.()
      worker.postMessage(task.payload)
    }
  }

  async close() {
    this.closed = true
    await Promise.all(this.workers.map((worker) => worker.terminate()))
  }
}
