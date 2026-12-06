import { describe, it, expect, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { openBrowser, opener, openTarget } from './open'

const server = { url: 'http://localhost:3000', indexUrl: 'http://localhost:3000/cdn/' }

describe('openTarget', () => {
  it("is --open's URL, a path on the dev server, or the dev index page", () => {
    expect(openTarget('http://localhost:5500/host.html', server)).toBe('http://localhost:5500/host.html')
    expect(openTarget('/demo/', server)).toBe('http://localhost:3000/demo/')
    expect(openTarget(true, server)).toBe('http://localhost:3000/cdn/')
    expect(openTarget(undefined, server)).toBe('http://localhost:3000/cdn/')
  })
})

describe('opener', () => {
  const url = 'http://localhost:3000/'

  it("uses the platform's opener", () => {
    expect(opener(url, 'darwin', {})).toEqual({ command: 'open', args: [url] })
    expect(opener(url, 'win32', {})).toEqual({ command: 'explorer.exe', args: [url] })
    expect(opener(url, 'linux', {})).toEqual({ command: 'xdg-open', args: [url] })
  })

  it('runs the program BROWSER names; BROWSER=none opens nothing', () => {
    expect(opener(url, 'darwin', { BROWSER: 'firefox' })).toEqual({ command: 'firefox', args: [url] })
    expect(opener(url, 'linux', { BROWSER: 'none' })).toBeNull()
  })
})

describe('openBrowser', () => {
  const child = () => Object.assign(new EventEmitter(), { unref: vi.fn() })

  it('spawns the opener detached, and resolves true once it runs', async () => {
    const process = child()
    const spawn = vi.fn(() => process)

    const opened = openBrowser('http://localhost:3000/', { spawn, platform: 'darwin', env: {} })
    process.emit('spawn')

    expect(await opened).toBe(true)
    expect(spawn).toHaveBeenCalledWith('open', ['http://localhost:3000/'], { detached: true, stdio: 'ignore' })
    expect(process.unref).toHaveBeenCalled()
  })

  it('resolves false when the opener is missing, or BROWSER=none', async () => {
    const process = child()
    const opened = openBrowser('http://localhost:3000/', { spawn: () => process, platform: 'linux', env: {} })
    process.emit('error', new Error('spawn xdg-open ENOENT'))
    expect(await opened).toBe(false)

    const spawn = vi.fn()
    expect(await openBrowser('http://localhost:3000/', { spawn, env: { BROWSER: 'none' } })).toBe(false)
    expect(spawn).not.toHaveBeenCalled()
  })
})
