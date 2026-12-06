import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import net from 'node:net'

vi.mock('@clack/prompts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@clack/prompts')>()),
  confirm: vi.fn(),
}))

vi.mock('../ui', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ui')>()),
  ui: { warn: vi.fn() },
}))

import * as clack from '@clack/prompts'
import { findFreePort, isPortFree, resolvePort } from './port'
import { CliError } from '../errors'
import { Session } from '../prompt/session'

const HOST = '127.0.0.1'
let busy: net.Server
let port: number

beforeEach(async () => {
  vi.clearAllMocks()
  busy = net.createServer()
  await new Promise<void>((resolve) => busy.listen(0, HOST, resolve))
  port = (busy.address() as net.AddressInfo).port
})

afterEach(async () => {
  await new Promise((resolve) => busy.close(resolve))
})

describe('isPortFree / findFreePort', () => {
  it('tells a port another server listens on from a free one', async () => {
    expect(await isPortFree(port, HOST)).toBe(false)
    const next = await findFreePort(port, HOST)
    expect(next).toBeGreaterThan(port)
    expect(await isPortFree(next!, HOST)).toBe(true)
  })
})

describe('resolvePort', () => {
  it('keeps a free port without asking', async () => {
    const free = (await findFreePort(port, HOST))!
    expect(await resolvePort(new Session('dev', { interactive: true }), free, HOST)).toBe(free)
    expect(clack.confirm).not.toHaveBeenCalled()
  })

  it('in a terminal, offers the next free port', async () => {
    vi.mocked(clack.confirm).mockResolvedValue(true)
    const session = new Session('dev', { interactive: true })

    const picked = await resolvePort(session, port, HOST)

    expect(picked).toBeGreaterThan(port)
    expect(vi.mocked(clack.confirm).mock.calls[0][0].message).toBe(`Port ${port} is in use. Use ${picked} instead?`)
    expect(session.answers).toEqual({ port: picked })
  })

  it('in a terminal, declining fails naming --port', async () => {
    vi.mocked(clack.confirm).mockResolvedValue(false)
    await expect(resolvePort(new Session('dev', { interactive: true }), port, HOST)).rejects.toThrow(
      `Port ${port} is in use on ${HOST}`,
    )
  })

  it('without a terminal, fails with the flag and a free port to pass', async () => {
    const error = await resolvePort(new Session('dev', { interactive: false }), port, HOST).catch(
      (reason: unknown) => reason,
    )
    expect(error).toBeInstanceOf(CliError)
    expect((error as CliError).message).toBe(`Port ${port} is in use on ${HOST}`)
    expect((error as CliError).hint).toMatch(/^Pass a free port: sail dev --port \d+$/)
    expect(clack.confirm).not.toHaveBeenCalled()
  })

  it('with --yes, takes the next free port', async () => {
    const session = new Session('dev', { interactive: true, yes: true })
    const picked = await resolvePort(session, port, HOST)
    expect(picked).toBeGreaterThan(port)
    expect(session.assumed).toBe(true)
    expect(clack.confirm).not.toHaveBeenCalled()
  })
})
