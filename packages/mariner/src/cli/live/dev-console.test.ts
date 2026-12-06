import { describe, it, expect, vi, beforeEach } from 'vitest'
import { PassThrough } from 'node:stream'
import { stripVTControlCharacters } from 'node:util'

vi.mock('../ui/terminal', () => ({ isInteractive: vi.fn(() => false), isCI: vi.fn(() => false) }))
vi.mock('../steps/exit', () => ({ exit: vi.fn(), onExit: vi.fn(() => () => {}) }))

import type { DevServer } from '../../server/dev/dev'
import { exit, onExit } from '../steps/exit'
import { isInteractive } from '../ui/terminal'
import { devConsoleActions, startDevConsole, type DevConsoleOptions } from './dev-console'
import type { LiveLine } from './log'
import type { KeyInput } from './shortcuts'

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(isInteractive).mockReturnValue(false)
})

const fakeServer = (overrides: Partial<DevServer> = {}): DevServer => {
  let requestLog = false
  return {
    url: 'http://localhost:3000',
    indexUrl: 'http://localhost:3000/',
    bases: ['/app1'],
    apps: [{ name: 'app1', base: '/app1', navigator: '/app1/navigator.js' }],
    sharedPackages: () => ['vue@3'],
    get requestLog() {
      return requestLog
    },
    setRequestLog: vi.fn((on: boolean) => {
      requestLog = on
    }),
    restart: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  }
}

const setup = (options: Partial<DevConsoleOptions> = {}, server = fakeServer()) => {
  const lines: LiveLine[] = []
  const printed: string[] = []
  const all: DevConsoleOptions = {
    printer: { line: (line) => lines.push(line), event: vi.fn() },
    typeApps: ['app1'],
    generateTypes: vi.fn().mockResolvedValue(undefined),
    print: (text) => printed.push(stripVTControlCharacters(text)),
    openUrl: vi.fn().mockResolvedValue(true),
    clear: vi.fn(),
    ...options,
  }
  return { server, lines, printed, options: all, actions: devConsoleActions(server, all) }
}

const texts = (lines: LiveLine[]) => lines.map(({ source, level, text }) => `${level} [${source}] ${text}`)

describe('devConsoleActions', () => {
  it('l turns the request log on and off, saying so', () => {
    const { server, lines, actions } = setup()

    actions.requestLog()
    expect(server.requestLog).toBe(true)
    actions.requestLog()
    expect(server.requestLog).toBe(false)

    expect(texts(lines)).toEqual(['info [mariner] request log on', 'info [mariner] request log off'])
  })

  it('u prints the ready box again, with the shared packages known by now', () => {
    const { printed, actions } = setup()

    actions.urls()

    expect(printed).toEqual([
      'Mariner Dev: http://localhost:3000\n  app1     isolated  /app1/navigator.js\n  _shared  vue@3',
    ])
  })

  it('u in a terminal adds the shortcuts line', () => {
    vi.mocked(isInteractive).mockReturnValue(true)
    const { printed, actions } = setup({ interactive: true })

    actions.urls()

    expect(printed[0]).toContain('Mariner dev · http://localhost:3000')
    expect(printed[1]).toContain('q quit')
  })

  it('o opens the dev index page without --open, saying how to open the host page instead', async () => {
    const { options, lines, actions } = setup()

    await actions.open()

    expect(options.openUrl).toHaveBeenCalledWith('http://localhost:3000/')
    expect(texts(lines)).toEqual([
      'info [mariner] opening http://localhost:3000/',
      expect.stringContaining('--open <url> (or SAIL_OPEN)'),
    ])
  })

  it("o opens --open's page (a path is on the dev server), and warns when no browser opens", async () => {
    const { options, lines, actions } = setup({
      open: '/demo/',
      openUrl: vi.fn().mockResolvedValue(false),
    })

    await actions.open()

    expect(options.openUrl).toHaveBeenCalledWith('http://localhost:3000/demo/')
    expect(texts(lines)).toEqual([
      'info [mariner] opening http://localhost:3000/demo/',
      expect.stringMatching(/^warn \[mariner\] could not open a browser .*http:\/\/localhost:3000\/demo\//),
    ])
  })

  it('r restarts the Vite servers, timed; a failure is an error line, and a second r waits', async () => {
    let finish = () => {}
    const server = fakeServer({ restart: vi.fn(() => new Promise<void>((resolve) => (finish = resolve))) })
    const { lines, actions } = setup({}, server)

    const restart = actions.restart()
    await actions.restart()
    finish()
    await restart

    expect(server.restart).toHaveBeenCalledTimes(1)
    expect(texts(lines)).toEqual([
      'info [mariner] restarting the Vite servers...',
      'info [mariner] a restart is still running',
      expect.stringMatching(/^info \[mariner\] restarted in \d+ ms$/),
    ])

    vi.mocked(server.restart).mockRejectedValueOnce(new Error('app1: Unexpected token'))
    await actions.restart()
    expect(texts(lines).at(-1)).toBe('error [mariner] restart failed: app1: Unexpected token')
  })

  it("t generates the TypeScript apps' types, with their own lines; a failure is an error line", async () => {
    const generateTypes = vi.fn(async (log: (message: string) => void) =>
      log('Mariner type file generated successfully.'),
    )
    const { lines, actions } = setup({ typeApps: ['app1', 'shared'], generateTypes })

    await actions.types()
    generateTypes.mockRejectedValueOnce(new Error('app1: TS2307'))
    await actions.types()

    expect(texts(lines)).toEqual([
      'info [mariner] generating types: app1, shared',
      'info [mariner] Mariner type file generated successfully.',
      'info [mariner] generating types: app1, shared',
      'error [mariner] type generation failed: app1: TS2307',
    ])
  })

  it('t without TypeScript apps says so', async () => {
    const { options, lines, actions } = setup({ typeApps: [] })

    await actions.types()

    expect(options.generateTypes).not.toHaveBeenCalled()
    expect(texts(lines)).toEqual(['info [mariner] no TypeScript apps to generate types for'])
  })

  it('h lists the shortcuts, c clears, q quits through the exit path', () => {
    const { options, printed, actions } = setup()

    actions.help()
    actions.clear()
    actions.quit()

    expect(printed[0]).toContain('o  open http://localhost:3000/ in the browser')
    expect(options.clear).toHaveBeenCalled()
    expect(exit).toHaveBeenCalled()
  })
})

describe('startDevConsole', () => {
  const tty = () => Object.assign(new PassThrough(), { isTTY: true, setRawMode: vi.fn() }) as PassThrough & KeyInput

  it('without a terminal: the plain ready lines only, stdin untouched', () => {
    const input = tty()
    const { server, printed, options } = setup({ input })

    startDevConsole(server, options)

    expect(printed).toEqual([expect.stringMatching(/^Mariner Dev: http:\/\/localhost:3000\n/)])
    expect(input.setRawMode).not.toHaveBeenCalled()
    expect(options.openUrl).not.toHaveBeenCalled()
  })

  it('in a terminal: the box and the shortcuts line, keys in raw mode, restored on exit', () => {
    vi.mocked(isInteractive).mockReturnValue(true)
    const input = tty()
    const { server, printed, options } = setup({ input, interactive: true })

    const { unbind } = startDevConsole(server, options)
    input.emit('keypress', 'l', { name: 'l' })
    input.emit('keypress', '\x03', { name: 'c', ctrl: true })

    expect(printed).toHaveLength(2)
    expect(input.setRawMode).toHaveBeenCalledWith(true)
    expect(server.requestLog).toBe(true)
    expect(exit).toHaveBeenCalledTimes(1)
    expect(onExit).toHaveBeenCalledWith(unbind)
  })

  it('opens the page once ready with --open', () => {
    const { server, options } = setup({ open: 'http://localhost:5500/' })

    startDevConsole(server, options)

    expect(options.openUrl).toHaveBeenCalledWith('http://localhost:5500/')
  })
})
