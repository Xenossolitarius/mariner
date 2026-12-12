import { Console } from 'node:console'
import { onBun, onDeno } from './runtime'

type Methods = Record<string, unknown>

const own = new Map<string, unknown>()
let uses = 0

/**
 * Makes `console` write through `process.stdout` and `process.stderr`, as Node's always does: Bun's and Deno's writes to
 * the terminal itself, so a `write` put in their place (`--json`, the live task list, a worker's captured output) never
 * saw it. Returns the undo; several may overlap. Nothing to do on Node
 */
export const consoleThroughStreams = (): (() => void) => {
  if (!onBun() && !onDeno()) return () => {}
  const target = console as unknown as Methods
  if (uses++ === 0) {
    const methods = new Console(process.stdout, process.stderr) as unknown as Methods
    for (const [name, method] of Object.entries(methods)) {
      if (typeof method !== 'function' || typeof target[name] !== 'function') continue
      own.set(name, target[name])
      target[name] = method
    }
  }
  let undone = false
  return () => {
    if (undone) return
    undone = true
    if (--uses > 0) return
    for (const [name, method] of own) target[name] = method
    own.clear()
  }
}
