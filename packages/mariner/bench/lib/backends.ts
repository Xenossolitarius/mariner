import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { BENCH_DIR, PORTS, RENDER_SECRET, RENDER_SOCKET, REPO_ROOT, ROOT, WORKSPACE } from './config'
import { fetchOnce } from './load'
import { HEAVY, PAGE_PARTS, THREE } from './pages.mjs'
import { start, waitFor, type Server } from './processes'

// The backends in front of Mariner's page endpoint (scenarios/backends.ts): a backend package's middleware and template
// helper in a small app of its language (Go's net/http, servers/go; Python's ASGI under uvicorn, servers/python),
// writing the bench's pages with their islands `ssr`, and `sail serve --render` alone (no proxy) on its port, whose page
// endpoint (`POST /bench/_mariner/page`) the middleware calls.
//
// A client is the package's code a backend runs: `json`, the package as of JSON_REVISION (the page endpoint's JSON
// form: the page in a JSON body, the answer a JSON object), read from git; the others the package as the working tree
// has it, with its stream mode (MARINER_STREAM: `buffered`, `in-order`, `any-order`). Python's also with the ASGI
// path's client named (`in-order-threads`: PYTHON_HTTP, BENCH_PYTHON_HTTP in servers/python/app.py). Go's also over
// Mariner's Unix socket (`in-order-socket`: MARINER_RENDER_SOCKET, the render server's RENDER_SOCKET), both ends' socket
// buffers raised to 128 KiB where the system's are lower (the package's and Mariner's default), and with the system's
// (`in-order-socket-os`: MARINER_RENDER_SOCKET_BUFFER=off, Mariner's `--socket-buffer off`)

/** The revision whose packages speak the page endpoint's JSON form (BENCH_JSON_REVISION: another) */
export const JSON_REVISION = process.env.BENCH_JSON_REVISION || '78c191d'

export const CLIENTS = ['json', 'buffered', 'in-order', 'any-order'] as const
export type Client = (typeof CLIENTS)[number]

/**
 * The ASGI path's clients a Python scenario may name: `threads` the WSGI path's `http.client` client in worker threads
 * (the package without its `asgi` extra), `aiohttp` the extra's; a client without one is the package's default (here,
 * with the extra installed, aiohttp)
 */
export const PYTHON_HTTP = ['threads', 'aiohttp'] as const
type PythonHttp = (typeof PYTHON_HTTP)[number]
const STREAMS = ['buffered', 'in-order', 'any-order'] as const
/** Python's clients: Go's, then each stream mode with each ASGI client named (`in-order-threads`) */
export const PYTHON_CLIENTS: readonly string[] = [
  ...CLIENTS,
  ...STREAMS.flatMap((mode) => PYTHON_HTTP.map((http) => `${mode}-${http}`)),
]
/**
 * Go's clients: the four, then the pipe buffered and in order over Mariner's Unix socket (`in-order-socket`), and the
 * same with the system's socket buffers at both ends (`in-order-socket-os`)
 */
export const GO_CLIENTS: readonly string[] = [
  ...CLIENTS,
  'buffered-socket',
  'in-order-socket',
  'buffered-socket-os',
  'in-order-socket-os',
]
/**
 * A client's stream mode (`in-order-threads`: `in-order`), the ASGI client it names, whether it calls over the
 * socket (`-socket`), and whether both ends keep the system's socket buffers (`-socket-os`)
 */
export const clientParts = (
  client: string,
): { mode: string; http?: PythonHttp; socket?: true; systemBuffers?: true } => {
  if (client.endsWith('-socket-os'))
    return { ...clientParts(client.slice(0, -'-socket-os'.length)), socket: true, systemBuffers: true }
  if (client.endsWith('-socket')) return { ...clientParts(client.slice(0, -'-socket'.length)), socket: true }
  const http = PYTHON_HTTP.find((name) => client.endsWith(`-${name}`))
  return http ? { mode: client.slice(0, -http.length - 1), http } : { mode: client }
}

/** The bench's dir for the backends: the pages' JSON, each language's builds */
const BACKENDS_DIR = path.join(WORKSPACE, 'backends')
const PAGES_FILE = path.join(BACKENDS_DIR, 'pages.json')

/** The pages a backend writes, at `/{name}`: the light page (`/three`) and the heavy one (`/heavy`), as the site's */
export const writePages = () => {
  const pages = {
    root: ROOT,
    ...PAGE_PARTS,
    pages: {
      three: { title: 'Mariner bench', islands: THREE },
      heavy: { title: 'Mariner bench', islands: HEAVY },
    },
  }
  const text = `${JSON.stringify(pages, null, 2)}\n`
  fs.mkdirSync(BACKENDS_DIR, { recursive: true })
  if (!fs.existsSync(PAGES_FILE) || fs.readFileSync(PAGES_FILE, 'utf8') !== text) fs.writeFileSync(PAGES_FILE, text)
  return PAGES_FILE
}

/** Whether git has the JSON client's revision (a shallow clone may not) */
const hasRevision = () =>
  spawnSync('git', ['cat-file', '-e', `${JSON_REVISION}^{commit}`], { cwd: REPO_ROOT }).status === 0

/**
 * A package's source for a client: the working tree's dir, or the revision's copy (`git archive`, extracted once into
 * the bench's dir)
 */
const sourceOf = (dir: string, client: string) => {
  if (client !== 'json') return path.join(REPO_ROOT, dir)
  const target = path.join(BACKENDS_DIR, 'sources', JSON_REVISION)
  const extracted = path.join(target, dir)
  if (fs.existsSync(path.join(extracted, '.bench-extracted'))) return extracted
  fs.rmSync(extracted, { recursive: true, force: true })
  fs.mkdirSync(target, { recursive: true })
  const archive = spawnSync('git', ['archive', '--format=tar', JSON_REVISION, dir], {
    cwd: REPO_ROOT,
    maxBuffer: 64 << 20,
  })
  if (archive.status !== 0) throw new Error(`git archive ${JSON_REVISION} ${dir} failed:\n${archive.stderr.toString()}`)
  const untar = spawnSync('tar', ['-x', '-C', target], { input: archive.stdout })
  if (untar.status !== 0) throw new Error(`extracting ${dir} at ${JSON_REVISION} failed:\n${untar.stderr.toString()}`)
  fs.writeFileSync(path.join(extracted, '.bench-extracted'), `${JSON_REVISION}\n`)
  return extracted
}

/** The files of a dir (not its tests), sorted: what a build's stamp hashes */
const sourceFiles = (dir: string, extension: string) =>
  fs
    .readdirSync(dir)
    .filter((name) => name.endsWith(extension) && !name.endsWith(`_test${extension}`))
    .sort()
    .map((name) => path.join(dir, name))

// Go

const GO_MODULE = 'github.com/xenossolitarius/mariner/integrations/go'
const goVersion = () => spawnSync('go', ['version'], { encoding: 'utf8' }).stdout?.trim()

/** Why the Go backend cannot run here */
export const goMissing = (client: string) => {
  if (!goVersion()) return 'no go (https://go.dev/dl/)'
  if (client === 'json' && !hasRevision()) return `no ${JSON_REVISION} in git (the JSON client's revision)`
  return undefined
}

/**
 * The Go backend's binary for a client: servers/go/main.go built against the module's source (a go.mod of its own
 * with a `replace`), again when the source, the app or Go changed
 */
const goBinary = (client: string) => {
  const source = sourceOf('integrations/go', client)
  const dir = path.join(BACKENDS_DIR, 'go', client === 'json' ? `json-${JSON_REVISION}` : 'tree')
  const app = path.join(BENCH_DIR, 'servers/go/main.go')
  const goMod = `module mariner-bench-go\n\ngo 1.22\n\nrequire ${GO_MODULE} v0.0.0\n\nreplace ${GO_MODULE} => ${source}\n`
  const stamp = createHash('sha256')
    .update(goMod)
    .update(goVersion() ?? '')
  for (const file of [app, ...sourceFiles(source, '.go')]) stamp.update(file).update(fs.readFileSync(file))
  const digest = stamp.digest('hex')
  const binary = path.join(dir, 'server')
  const stampFile = path.join(dir, '.bench-stamp')
  if (fs.existsSync(binary) && fs.existsSync(stampFile) && fs.readFileSync(stampFile, 'utf8') === digest) return binary
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'go.mod'), goMod)
  fs.copyFileSync(app, path.join(dir, 'main.go'))
  const built = spawnSync('go', ['build', '-o', binary, '.'], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, GOTOOLCHAIN: 'local', GOFLAGS: '-mod=mod' },
  })
  if (built.status !== 0) throw new Error(`go build (${client}) failed:\n${built.stdout}\n${built.stderr}`)
  fs.writeFileSync(stampFile, digest)
  return binary
}

/** Builds the Go backend for each client that can run here (before a scenario's budget starts) */
export const prepareGo = (clients: readonly string[]) => {
  writePages()
  for (const client of clients) if (!goMissing(client)) goBinary(client)
}

/** The page endpoint's settings a backend package reads (the render endpoint's URL: the package asks its page one) */
const packageEnv = (client: string): Record<string, string> => {
  const { mode, socket, systemBuffers } = clientParts(client)
  return {
    MARINER_RENDER_URL: `http://localhost:${PORTS.render}${ROOT}/_mariner/render`,
    MARINER_RENDER_SECRET: RENDER_SECRET,
    MARINER_RENDER_TIMEOUT: '5',
    MARINER_STREAM: mode === 'json' || mode === 'buffered' ? '' : mode,
    // Over the socket (the URL still names the path and Host); else none, whatever the bench's environment has
    MARINER_RENDER_SOCKET: socket ? RENDER_SOCKET : '',
    // The system's socket buffers (`-socket-os`), else the package's default (128 KiB where the system's are lower)
    MARINER_RENDER_SOCKET_BUFFER: systemBuffers ? 'off' : '',
  }
}

/** The pages it serves, at once, with each app's status line: a page whose islands rendered */
const rendered = (port: number) => async () => {
  const answer = await fetchOnce(port, { path: '/three' })
  return answer.status === 200 && ['tides', 'logbook', 'buoy'].every((app) => answer.body.includes(`${app}-status`))
}

/** The Go backend for a client on its port, ready once a page came back rendered (start Mariner's first) */
export const goServer = async (client: string): Promise<Server> => {
  const server = start(
    `go backend (${client})`,
    goBinary(client),
    ['-port', String(PORTS.go), '-pages', writePages()],
    {
      env: { ...process.env, ...packageEnv(client) },
    },
  )
  await waitFor(server, 'a rendered page', rendered(PORTS.go), 30_000)
  return server
}

// Python

/**
 * The Python backend's packages besides the one measured: uvicorn (h11 and asyncio, no extras), Jinja2 and the
 * package's `asgi` extra (aiohttp)
 */
const PYTHON_REQUIREMENTS = ['uvicorn==0.56.0', 'Jinja2==3.1.6', 'aiohttp==3.14.5']
const pythonCommand = () => process.env.BENCH_PYTHON || 'python3'
const pythonVersion = () => spawnSync(pythonCommand(), ['--version'], { encoding: 'utf8' }).stdout?.trim()

/** Why the Python backend cannot run here */
export const pythonMissing = (client: string) => {
  const version = pythonVersion()
  if (!version) return 'no python3 (BENCH_PYTHON: another)'
  const [, major = '0', minor = '0'] = /Python (\d+)\.(\d+)/.exec(version) ?? []
  if (Number(major) < 3 || (Number(major) === 3 && Number(minor) < 10)) return `${version}: the package needs 3.10+`
  if (client === 'json' && !hasRevision()) return `no ${JSON_REVISION} in git (the JSON client's revision)`
  return undefined
}

/** The Python backend's venv (its packages from PyPI or pip's cache), made again when Python or them changed: its python */
const pythonVenv = () => {
  const venv = path.join(BACKENDS_DIR, 'python', 'venv')
  const python = path.join(venv, 'bin', 'python')
  const stamp = `${pythonVersion()}\n${PYTHON_REQUIREMENTS.join('\n')}\n`
  const stampFile = path.join(venv, '.bench-stamp')
  if (fs.existsSync(python) && fs.existsSync(stampFile) && fs.readFileSync(stampFile, 'utf8') === stamp) return python
  fs.rmSync(venv, { recursive: true, force: true })
  const made = spawnSync(pythonCommand(), ['-m', 'venv', venv], { encoding: 'utf8' })
  if (made.status !== 0) throw new Error(`python3 -m venv failed:\n${made.stderr}`)
  const installed = spawnSync(
    python,
    ['-m', 'pip', 'install', '--quiet', '--disable-pip-version-check', ...PYTHON_REQUIREMENTS],
    { encoding: 'utf8' },
  )
  if (installed.status !== 0)
    throw new Error(`pip install ${PYTHON_REQUIREMENTS.join(' ')} failed:\n${installed.stderr}`)
  fs.writeFileSync(stampFile, stamp)
  return python
}

/** Makes the Python backend's venv and each client's source that can run here (before a scenario's budget starts) */
export const preparePython = (clients: readonly string[]) => {
  writePages()
  if (pythonMissing('buffered')) return
  pythonVenv()
  for (const client of clients) if (!pythonMissing(client)) sourceOf('integrations/python', client)
}

/** The Python backend for a client on its port (the package from PYTHONPATH), ready once a page came back rendered */
export const pythonServer = async (client: string): Promise<Server> => {
  const source = sourceOf('integrations/python', client)
  const { http } = clientParts(client)
  const server = start(
    `python backend (${client})`,
    pythonVenv(),
    [path.join(BENCH_DIR, 'servers/python/app.py'), '--port', String(PORTS.python), '--pages', writePages()],
    {
      env: {
        ...process.env,
        ...packageEnv(client),
        PYTHONPATH: path.join(source, 'src'),
        // The working tree's package left as it is
        PYTHONDONTWRITEBYTECODE: '1',
        ...(http && { BENCH_PYTHON_HTTP: http }),
      },
    },
  )
  await waitFor(server, 'a rendered page', rendered(PORTS.python), 30_000)
  return server
}
