import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { tmpdir } from 'node:os'
import type { AddressInfo } from 'node:net'
import { createServer, type ViteDevServer } from 'vite'
import { resolveCargo } from '../resolve-cargo'
import type { MarinerProject } from '../../../setup'

// A real Vite dev server, requested over HTTP the way a browser loads a page: the navigator, then
// the cargo module it imports, revalidating both (If-None-Match) on the next load

// Vite reports files by their real path (/private/var/… on macOS)
const root = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'mariner-cargo-dev-')))
const runLog = path.join(root, 'runs.log')

const project: MarinerProject = {
  root,
  configFile: null,
  mariner: 'app',
  packageJson: null,
  navigator: 'navigator.ts',
  isJs: false,
  isValid: true,
}

let vite: ViteDevServer
let server: http.Server
let origin: string

const get = async (url: string, etag?: string) => {
  const response = await fetch(`${origin}${url}`, { headers: etag ? { 'if-none-match': etag } : {} })
  return { status: response.status, etag: response.headers.get('etag') ?? undefined, code: await response.text() }
}

const runs = () => (fs.existsSync(runLog) ? fs.readFileSync(runLog, 'utf8').trim().split('\n').length : 0)

beforeAll(async () => {
  fs.writeFileSync(path.join(root, 'navigator.ts'), 'export const data = useCargo()\n')
  // A variable of the app's .env file, which its code gets and so does its cargo's run
  fs.writeFileSync(path.join(root, '.env'), 'MARINER_TEST_DEV_FILE=file\n')
  fs.writeFileSync(
    path.join(root, 'cargo.ts'),
    [
      "import fs from 'node:fs'",
      'export const cargo = () => {',
      `  fs.appendFileSync(${JSON.stringify(runLog)}, 'run\\n')`,
      '  return { id: crypto.randomUUID(), file: import.meta.env.MARINER_TEST_DEV_FILE ?? null }',
      '}',
    ].join('\n'),
  )

  vite = await createServer({
    root,
    configFile: false,
    envPrefix: 'MARINER_',
    logLevel: 'silent',
    appType: 'custom',
    server: { middlewareMode: true, ws: false },
    optimizeDeps: { noDiscovery: true, include: [] },
    plugins: [resolveCargo({ projects: [project] })],
  })
  server = http.createServer(vite.middlewares)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
  await vite?.close()
  await new Promise((resolve) => server?.close(resolve))
  fs.rmSync(root, { recursive: true, force: true })
})

describe('resolveCargo in a Vite dev server', () => {
  it('runs the cargo once for every page load', async () => {
    const navigator = await get('/navigator.ts')
    const cargoUrl = navigator.code.match(/from "([^"]*virtual:mariner-cargo[^"]*)"/)?.[1]
    expect(cargoUrl).toBeDefined()

    const ids: string[] = []
    let etag: string | undefined
    for (let load = 1; load <= 3; load += 1) {
      if (load > 1) await get('/navigator.ts', navigator.etag)
      const cargo = await get(cargoUrl!, etag)
      expect(cargo.status).toBe(200)
      const data = JSON.parse(cargo.code.match(/export default (\{.*\})/)![1]) as { id: string; file: string | null }
      expect(data.file).toBe('file')
      ids.push(data.id)
      etag = cargo.etag
    }

    expect(new Set(ids).size).toBe(3)
    expect(runs()).toBe(3)
  })
})
