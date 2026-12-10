import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { connectionCounts } from './connections'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-bench-connections-test-'))
const counter = pathToFileURL(path.join(import.meta.dirname, '../servers/connections.mjs')).href

// A server with the counter preloaded: it answers, and its own requests to itself open connections it counts as opened
const server = spawn(
  process.execPath,
  [
    `--import=${counter}`,
    '--input-type=module',
    '-e',
    `import http from 'node:http'
     const server = http.createServer((_, res) => res.end('ok')).listen(0, () => console.log(server.address().port))`,
  ],
  { env: { ...process.env, BENCH_CONNECTIONS_DIR: dir }, stdio: ['ignore', 'pipe', 'inherit'] },
)
const port = new Promise<number>((resolve) => server.stdout.once('data', (data: Buffer) => resolve(Number(data))))

const get = async (agent: http.Agent | false) => {
  const at = await port
  await new Promise<void>((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: at, agent }, (res) => res.resume().on('end', resolve)).on('error', reject)
  })
}

afterAll(() => {
  server.kill()
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('connectionCounts', () => {
  it('sums what the counter in each process saw: a connection per request, or one kept for all', async () => {
    await port
    const before = await connectionCounts([server.pid!], { dir })
    for (let index = 0; index < 4; index++) await get(false)
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 })
    for (let index = 0; index < 4; index++) await get(agent)
    agent.destroy()
    const after = await connectionCounts([server.pid!], { dir })
    expect(before).toEqual({ accepted: 0, opened: 0 })
    expect(after).toEqual({ accepted: 5, opened: 0 })
  })

  it('says nothing for a process without the counter', async () => {
    const plain = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], { stdio: 'ignore' })
    try {
      expect(await connectionCounts([plain.pid!], { dir, timeout: 300 })).toBeUndefined()
    } finally {
      plain.kill()
    }
  })
})
