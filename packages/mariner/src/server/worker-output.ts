import { consoleThroughStreams } from '../utils/console-streams'

/**
 * A pool's worker on Deno, whose threads print to the terminal even when their output is captured: posts what the
 * worker prints to the pool instead (`WorkerPool`'s `output`)
 */
export const postOutput = (post: (text: string) => void) => {
  for (const stream of [process.stdout, process.stderr]) {
    stream.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
      post(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'))
      const callback = rest.find((arg) => typeof arg === 'function') as (() => void) | undefined
      callback?.()
      return true
    }) as typeof stream.write
  }
  consoleThroughStreams()
}
