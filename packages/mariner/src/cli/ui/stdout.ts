import { consoleThroughStreams } from '../../utils/console-streams'

type WriteStream = NodeJS.WritableStream
type Write = WriteStream['write']

/**
 * Puts `replace(original)` as the stream's `write`; `original` writes as the stream did (bound to it).
 * Returns the undo, which puts back exactly what was there: a `write` of the stream's own (another
 * tool's), or none (the prototype's). `console` comes along for the process's streams: Bun's and Deno's would write past
 * them
 */
export const replaceWrite = (stream: WriteStream, replace: (original: Write) => Write) => {
  const own = Object.getOwnPropertyDescriptor(stream, 'write')
  stream.write = replace(stream.write.bind(stream) as Write)
  const ownConsole = stream === process.stdout || stream === process.stderr ? consoleThroughStreams() : undefined
  return () => {
    ownConsole?.()
    if (own) Object.defineProperty(stream, 'write', own)
    else Reflect.deleteProperty(stream, 'write')
  }
}

let reserved: { write: (text: string) => void; release: () => void } | undefined

/**
 * `--json`: stdout carries one JSON document and nothing else. Until `releaseStdout()`, everything else
 * written to stdout (clack, console.log, Vite, a plugin) goes to stderr; `writeStdout` still reaches
 * stdout. Calling it again keeps the first reservation.
 */
export const reserveStdout = (stdout: WriteStream = process.stdout, stderr: WriteStream = process.stderr) => {
  if (reserved) return
  let original: Write | undefined
  const restore = replaceWrite(stdout, (write) => {
    original = write
    return ((...args: Parameters<Write>) => stderr.write(...args)) as Write
  })
  reserved = {
    write: (text) => original?.(text),
    release: () => {
      restore()
      reserved = undefined
    },
  }
}

/** Writes to stdout itself, also while it is reserved for --json */
export const writeStdout = (text: string) => {
  if (reserved) reserved.write(text)
  else process.stdout.write(text)
}

/** Gives stdout back to every writer */
export const releaseStdout = () => reserved?.release()

/** stdout is reserved for --json: what a command prints for people goes to stderr */
export const stdoutReserved = () => reserved !== undefined
