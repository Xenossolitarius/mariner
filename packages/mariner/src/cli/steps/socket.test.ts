import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SOCKET_MODE } from '../../server/serve/socket-mode'
import { siteOrigin, socketSettings } from './socket'
import { ui } from '../ui'

// The socket flags as the command checks them: `--proxy unix:<path>` (the site's socket), `--socket-mode` and
// `--socket-buffer` (claiming the server's own socket is the integration test's: serve-socket.integration.test.ts)

afterEach(() => {
  vi.restoreAllMocks()
})

describe('siteOrigin', () => {
  it('leaves an http origin as it is and makes a socket path absolute', () => {
    expect(siteOrigin('http://localhost:8000')).toBe('http://localhost:8000')
    expect(siteOrigin('unix:run/site.sock')).toBe(`unix:${path.resolve('run/site.sock')}`)
    expect(siteOrigin('unix:/run/site.sock')).toBe('unix:/run/site.sock')
  })

  it("refuses a path longer than sun_path holds, naming --proxy and the platform's limit", () => {
    expect(() => siteOrigin(`unix:/${'s'.repeat(120)}.sock`)).toThrow(/^--proxy: the socket's path is \d+ bytes/)
  })

  it('refuses unix: without a path', () => {
    expect(() => siteOrigin('unix:')).toThrow("--proxy: unix: and the site's socket, such as unix:/run/site.sock")
    expect(() => siteOrigin('unix: ')).toThrow('--proxy: unix: and')
  })
})

describe('socketSettings', () => {
  it('checks --socket-mode and --socket-buffer before claiming the socket, naming the value', async () => {
    for (const mode of ['8', '1777', 'rw', '-1', '']) {
      await expect(socketSettings({ socket: 'x.sock', socketMode: mode }), mode).rejects.toThrow(
        `--socket-mode: ${JSON.stringify(mode)} is no mode`,
      )
    }
    for (const size of ['12q', '1023', '2g', '']) {
      await expect(socketSettings({ socket: 'x.sock', socketBuffer: size }), size).rejects.toThrow(
        `--socket-buffer: ${JSON.stringify(size)} is no size`,
      )
    }
    await expect(socketSettings({ socket: '  ' })).rejects.toThrow('--socket: the socket needs a path')
  })

  it('warns about --socket-mode and --socket-buffer without --socket, and checks the proxy origin alone', async () => {
    const warn = vi.spyOn(ui, 'warn').mockImplementation(() => {})
    expect(await socketSettings({ proxy: 'unix:run/site.sock', socketMode: '600', socketBuffer: 'off' })).toEqual({
      proxy: `unix:${path.resolve('run/site.sock')}`,
    })
    expect(warn).toHaveBeenCalledWith(
      '--socket-mode and --socket-buffer apply to the Unix socket, which is off: pass --socket <path>',
    )
    expect(await socketSettings({ proxy: 'http://localhost:8000' })).toEqual({ proxy: 'http://localhost:8000' })
    expect(warn).toHaveBeenCalledTimes(1)
    expect(DEFAULT_SOCKET_MODE).toBe(0o660)
  })
})
