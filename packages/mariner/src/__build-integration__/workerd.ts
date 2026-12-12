import { type ChildProcess, spawn } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import type { Readable } from 'node:stream'

// Cloudflare's own runtime for the integration tests: the output of a Nitro `cloudflare-module` build served by
// `workerd`, the open-source runtime Workers run on (a devDependency, the binary alone). Its native config is written
// from the `wrangler.json` Nitro generates, rather than that file given to it: workerd refuses its `rules`, and allows
// a Worker from a `wrangler.json` no private address, where the tests' site is

const text = (value: string) => JSON.stringify(value) // Cap'n Proto's text literals are JSON's for what is used here

/** The Worker of a build's output dir as workerd's config: every module by its path, the network, a free port */
const configOf = (dir: string, bindings: Record<string, string>) => {
  const wrangler = JSON.parse(fs.readFileSync(path.join(dir, 'wrangler.json'), 'utf-8')) as {
    main: string
    compatibility_date: string
    compatibility_flags?: string[]
  }
  const modules = fs
    .readdirSync(dir, { recursive: true, encoding: 'utf-8' })
    .map((file) => file.split(path.sep).join('/'))
    .filter((file) => file.endsWith('.mjs') && fs.statSync(path.join(dir, file)).isFile())
    // The first module is the Worker's entry
    .sort((a, b) => Number(b === wrangler.main) - Number(a === wrangler.main))
  return `using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [
    (name = "worker", worker = .worker),
    (name = "internet", network = (allow = ["public", "private"])),
  ],
  sockets = [(name = "http", address = "127.0.0.1:0", http = (), service = "worker")],
);

const worker :Workerd.Worker = (
  modules = [
${modules.map((file) => `    (name = ${text(file)}, esModule = embed ${text(file)}),`).join('\n')}
  ],
  compatibilityDate = ${text(wrangler.compatibility_date)},
  compatibilityFlags = [${(wrangler.compatibility_flags ?? []).map(text).join(', ')}],
  bindings = [${Object.entries(bindings)
    .map(([name, value]) => `(name = ${text(name)}, text = ${text(value)})`)
    .join(', ')}],
  globalOutbound = "internet",
);
`
}

/** A Worker served by workerd: its URL, what it logged, what stops it */
export type Workerd = { origin: string; output: () => string; stop: () => Promise<void> }

/**
 * Serves the `cloudflare-module` output in `dir` (Nitro's `.output/server`) with workerd, on a port of the system's;
 * `bindings` are the Worker's variables. Rejects with what workerd said when it does not listen
 */
export const startWorkerd = async (dir: string, bindings: Record<string, string> = {}): Promise<Workerd> => {
  const config = path.join(dir, 'workerd.capnp')
  fs.writeFileSync(config, configOf(dir, bindings))
  // The binary itself: the package's bin is a Node script in front of it, which passes no descriptor on
  const { default: binary } = createRequire(import.meta.url)('workerd') as { default: string }
  const child: ChildProcess = spawn(binary, ['serve', config, '--control-fd=3'], {
    stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
  })
  let output = ''
  child.stdout!.on('data', (chunk: Buffer) => (output += chunk.toString()))
  child.stderr!.on('data', (chunk: Buffer) => (output += chunk.toString()))
  const exited = new Promise<void>((resolve) => {
    child.once('exit', () => resolve())
    child.once('error', (error) => {
      output += String(error)
      resolve()
    })
  })
  const stop = async () => {
    child.kill('SIGKILL')
    await exited
  }
  // The control descriptor: a JSON line per socket once it listens
  const listening = new Promise<number>((resolve) => {
    let lines = ''
    ;(child.stdio[3] as Readable).on('data', (chunk: Buffer) => {
      lines += chunk.toString()
      const port = /"port":\s*(\d+)/.exec(lines)?.[1]
      if (port) resolve(Number(port))
    })
  })
  const timer = setTimeout(() => child.kill('SIGKILL'), 30_000)
  const port = await Promise.race([listening, exited])
  clearTimeout(timer)
  if (port === undefined) throw new Error(`workerd did not listen:\n${output}`)
  return { origin: `http://127.0.0.1:${port}`, output: () => output, stop }
}
