import { describe, it, expect, afterEach } from 'vitest'
import { Command } from 'commander'
import {
  commandEnv,
  distOption,
  ENV,
  envTurnsOff,
  hostnameOption,
  normalizeRootBase,
  openOption,
  originOption,
  parseCacheSize,
  parseNames,
  parseOpen,
  parseOrigin,
  parsePort,
  parseThreads,
  parseTimeout,
  parseWarm,
  parseWorkers,
  portOption,
  publicUrlOption,
  proxyCacheOption,
  proxyOptions,
  renderOptions,
  SECRET_ENV,
  selectionOptions,
  socketOptions,
  threadsOption,
  warmOption,
  workersOption,
} from './options'

afterEach(() => {
  for (const name of Object.values(ENV)) delete process.env[name]
})

describe('normalizeRootBase', () => {
  it('drops the slashes around the base path, which URLs and dist paths add themselves', () => {
    expect(normalizeRootBase('cdn')).toBe('cdn')
    expect(normalizeRootBase('/cdn')).toBe('cdn')
    expect(normalizeRootBase('/cdn/')).toBe('cdn')
    expect(normalizeRootBase('//static/mfe//')).toBe('static/mfe')
    expect(normalizeRootBase(' /cdn ')).toBe('cdn')
    expect(normalizeRootBase('/')).toBe('')
  })
})

describe('parsers', () => {
  it('parsePort takes 1 to 65535', () => {
    expect(parsePort('3001')).toBe(3001)
    expect(parsePort(' 80 ')).toBe(80)
    for (const value of ['0', '65536', 'abc', '30.5', '-1', '']) {
      expect(() => parsePort(value), value).toThrow('A port is a whole number from 1 to 65535.')
    }
  })

  it('parseTimeout takes a whole number of milliseconds from 1', () => {
    expect(parseTimeout('1500')).toBe(1500)
    expect(parseTimeout(' 1 ')).toBe(1)
    for (const value of ['0', '-1', '1.5', '3s', '']) {
      expect(() => parseTimeout(value), value).toThrow('A timeout is a whole number of milliseconds from 1.')
    }
  })

  it('parseCacheSize takes bytes from 1 KiB, k, m or g as binary units, or off', () => {
    expect(parseCacheSize('2048')).toBe(2048)
    expect(parseCacheSize('64m')).toBe(64 * 1024 * 1024)
    expect(parseCacheSize(' 1.5 GiB ')).toBe(1.5 * 1024 ** 3)
    expect(parseCacheSize('512KB')).toBe(512 * 1024)
    for (const value of ['off', 'none', 'FALSE', 'no', '0']) expect(parseCacheSize(value), value).toBe(false)
    for (const value of ['1023', '1k5', '-1m', 'm', '64 t', '']) {
      expect(() => parseCacheSize(value), value).toThrow('A cache size is a number of bytes from 1024')
    }
  })

  it('parseThreads takes a whole number from 1', () => {
    expect(parseThreads('4')).toBe(4)
    expect(() => parseThreads('0')).toThrow()
    expect(() => parseThreads('two')).toThrow()
  })

  it('parseOpen takes a URL or a path on the dev server; no value (or 1, true) is the dev index, 0/false none', () => {
    expect(parseOpen('http://localhost:8080')).toBe('http://localhost:8080/')
    expect(parseOpen(' https://example.test/page?x=1 ')).toBe('https://example.test/page?x=1')
    expect(parseOpen('/')).toBe('/')
    expect(parseOpen('/demo/index.html')).toBe('/demo/index.html')
    for (const value of ['', 'true', 'TRUE', '1', 'yes']) expect(parseOpen(value), value).toBe(true)
    for (const value of ['0', 'false', 'no']) expect(parseOpen(value), value).toBe(false)
    for (const value of ['localhost:8080', 'ftp://example.test/', 'page.html', '//cdn.example.test/']) {
      expect(() => parseOpen(value), value).toThrow('A URL (http://localhost:8080/) or a path on the dev server')
    }
  })

  it('parseOrigin takes an http(s) origin, without a trailing slash, and refuses anything more', () => {
    expect(parseOrigin('http://192.168.1.20:3000')).toBe('http://192.168.1.20:3000')
    expect(parseOrigin(' https://dev.example.test/ ')).toBe('https://dev.example.test')
    expect(parseOrigin('http://[::1]:3000')).toBe('http://[::1]:3000')
    expect(() => parseOrigin('192.168.1.20:3000')).toThrow('is not a URL')
    expect(() => parseOrigin('ftp://192.168.1.20')).toThrow('not an http(s) origin')
    expect(() => parseOrigin('nope')).toThrow('is not a URL')
    expect(() => parseOrigin('http://192.168.1.20:3000/mfe')).toThrow('only the protocol, host and port')
    expect(() => parseOrigin('http://x.test/?a=1')).toThrow('only the protocol, host and port')
  })

  it('parseNames splits commas, and adds up repeated flags, each name once', () => {
    expect(parseNames('app1')).toEqual(['app1'])
    expect(parseNames('app1, app2,')).toEqual(['app1', 'app2'])
    expect(parseNames('app2,app3', ['app1', 'app2'])).toEqual(['app1', 'app2', 'app3'])
  })
})

describe('commandEnv', () => {
  it('is the Vite command and default mode the command loads apps with', () => {
    expect(commandEnv('dev')).toEqual({ command: 'serve', mode: 'development' })
    expect(commandEnv('generate')).toEqual({ command: 'serve', mode: 'development' })
    expect(commandEnv('build')).toEqual({ command: 'build', mode: 'production' })
    expect(commandEnv('build', 'staging')).toEqual({ command: 'build', mode: 'staging' })
  })
})

const parse = async (argv: string[]) => {
  const command = new Command('test').action(() => {})
  selectionOptions(command)
  portOption(command, 3000)
  hostnameOption(command, 'localhost')
  threadsOption(command)
  publicUrlOption(command, 'Public URL')
  distOption(command)
  openOption(command)
  originOption(command)
  await command.parseAsync(argv, { from: 'user' })
  return command
}

describe('options', () => {
  it('-n takes one app, a list, or the flag repeated', async () => {
    expect((await parse(['-n', 'app1'])).opts().navigator).toEqual(['app1'])
    expect((await parse(['-n', 'app1,app2'])).opts().navigator).toEqual(['app1', 'app2'])
    expect((await parse(['-n', 'app1', '--navigator', 'app2'])).opts().navigator).toEqual(['app1', 'app2'])
  })

  it('environment variables set the defaults (SAIL_, so they never reach the apps), and flags win', async () => {
    Object.assign(process.env, {
      SAIL_PORT: '4000',
      SAIL_HOSTNAME: '0.0.0.0',
      SAIL_FLEET: 'shared-vue',
      SAIL_MODE: 'staging',
      SAIL_ROOT_BASE: '/mfe/',
      SAIL_PUBLIC_URL: 'https://cdn.example.com',
      SAIL_DIST: 'out',
      SAIL_THREADS: '2',
      SAIL_OPEN: 'http://localhost:8080',
      SAIL_ORIGIN: 'http://192.168.1.20:4000/',
    })

    const fromEnv = await parse([])
    expect(fromEnv.opts()).toEqual({
      port: 4000,
      hostname: '0.0.0.0',
      fleet: 'shared-vue',
      mode: 'staging',
      rootBase: 'mfe',
      publicUrl: 'https://cdn.example.com',
      dist: 'out',
      threads: 2,
      open: 'http://localhost:8080/',
      origin: 'http://192.168.1.20:4000',
    })
    expect(fromEnv.getOptionValueSource('port')).toBe('env')

    const flags = await parse(['-p', '3001', '-f', 'test'])
    expect(flags.opts()).toMatchObject({ port: 3001, fleet: 'test' })
    expect(flags.getOptionValueSource('port')).toBe('cli')
  })

  it('--open without a value opens the dev index; with one, that page', async () => {
    expect((await parse(['--open'])).opts().open).toBe(true)
    expect((await parse(['-o', '--all'])).opts()).toMatchObject({ open: true, all: true })
    expect((await parse(['--open', 'http://localhost:5500/demo'])).opts().open).toBe('http://localhost:5500/demo')
    process.env.SAIL_OPEN = '/'
    expect((await parse([])).opts().open).toBe('/')
    expect((await parse(['--open', 'http://localhost:5500/'])).opts().open).toBe('http://localhost:5500/')
  })

  it('without flags or environment variables, the defaults apply', async () => {
    expect((await parse([])).opts()).toEqual({ port: 3000, hostname: 'localhost', dist: 'dist' })
  })

  it('names the environment variable in the help', async () => {
    expect((await parse([])).helpInformation()).toContain('env: SAIL_PORT')
  })
})

describe('sail serve --render (server rendering, experimental)', () => {
  const parseRender = async (argv: string[]) => {
    const command = new Command('serve')
      .action(() => {})
      .exitOverride()
      .configureOutput({ writeErr: () => {} })
    renderOptions(command)
    await command.parseAsync(argv, { from: 'user' })
    return command.opts()
  }

  it('is off by default; --render-origin takes an origin, --render-timeout milliseconds', async () => {
    expect(await parseRender([])).toEqual({})
    expect(
      await parseRender(['--render', '--render-origin', 'https://cdn.example.com/', '--render-timeout', '1500']),
    ).toEqual({ render: true, renderOrigin: 'https://cdn.example.com', renderTimeout: 1500 })
    await expect(parseRender(['--render-origin', 'https://cdn.example.com/mfe'])).rejects.toThrow()
  })

  it('takes the origin, the timeout and the cache from SAIL_RENDER_*, never the flag or the secret', async () => {
    Object.assign(process.env, {
      SAIL_RENDER_ORIGIN: 'https://static.example.com',
      SAIL_RENDER_TIMEOUT: '800',
      SAIL_RENDER_CACHE: '16m',
      SAIL_RENDER_SECRET: 's3cret',
    })
    expect(await parseRender([])).toEqual({
      renderOrigin: 'https://static.example.com',
      renderTimeout: 800,
      renderCache: 16 * 1024 * 1024,
    })
    expect(await parseRender(['--render-cache', 'off'])).toMatchObject({ renderCache: false })
  })

  it('--render-threads takes a whole number from 1, or SAIL_RENDER_THREADS', async () => {
    expect(await parseRender(['--render-threads', '2'])).toEqual({ renderThreads: 2 })
    await expect(parseRender(['--render-threads', '0'])).rejects.toThrow()
    await expect(parseRender(['--render-threads', '1.5'])).rejects.toThrow()
    process.env.SAIL_RENDER_THREADS = '3'
    expect(await parseRender([])).toEqual({ renderThreads: 3 })
    expect(ENV.renderThreads).toBe('SAIL_RENDER_THREADS')
  })

  it('keeps the secrets apart: read by the commands, never an option default', () => {
    expect(ENV.renderSecret).toBe('SAIL_RENDER_SECRET')
    expect(SECRET_ENV).toEqual(['SAIL_OVERRIDE_SECRET', 'SAIL_RENDER_SECRET'])
  })
})

describe('sail serve --proxy (server rendering, experimental)', () => {
  const parseProxy = async (argv: string[]) => {
    const command = new Command('serve')
      .action(() => {})
      .exitOverride()
      .configureOutput({ writeErr: () => {} })
    proxyOptions(command)
    await command.parseAsync(argv, { from: 'user' })
    return command.opts()
  }

  it('is off by default; --proxy takes an origin, --proxy-mode a mode, --proxy-base a path', async () => {
    expect(await parseProxy([])).toEqual({})
    expect(
      await parseProxy(['--proxy', 'http://localhost:8000/', '--proxy-mode', 'in-order', '--proxy-base', '/shop/']),
    ).toEqual({ proxy: 'http://localhost:8000', proxyMode: 'in-order', proxyBase: '/shop' })
    expect((await parseProxy(['--proxy-base', '/'])).proxyBase).toBe('')
    await expect(parseProxy(['--proxy', 'http://localhost:8000/site'])).rejects.toThrow()
    // A site on a Unix socket: unix: and its path (made absolute and checked when the command runs)
    expect((await parseProxy(['--proxy', ' unix: run/site.sock '])).proxy).toBe('unix:run/site.sock')
    expect((await parseProxy(['--proxy', 'unix:/run/site.sock'])).proxy).toBe('unix:/run/site.sock')
    // unix: alone is refused when the command runs (steps/socket.ts siteOrigin)
    expect((await parseProxy(['--proxy', 'unix:'])).proxy).toBe('unix:')
    expect((await parseProxy(['--proxy-mode', 'any-order'])).proxyMode).toBe('any-order')
    expect(await parseProxy(['--island-redirects'])).toEqual({ islandRedirects: true })
    expect(await parseProxy(['--island-actions'])).toEqual({ islandActions: true })
    await expect(parseProxy(['--proxy-mode', 'sideways'])).rejects.toThrow()
    await expect(parseProxy(['--proxy-base', 'shop'])).rejects.toThrow('A path from the site root')
    await expect(parseProxy(['--proxy-base', '/shop?x=1'])).rejects.toThrow()
  })

  it('takes each from its variable: SAIL_PROXY, SAIL_PROXY_MODE, SAIL_PROXY_BASE', async () => {
    Object.assign(process.env, {
      SAIL_PROXY: 'https://www.example.com',
      SAIL_PROXY_MODE: 'in-order',
      SAIL_PROXY_BASE: '/docs',
    })
    expect(await parseProxy([])).toEqual({
      proxy: 'https://www.example.com',
      proxyMode: 'in-order',
      proxyBase: '/docs',
    })
    process.env.SAIL_PROXY_MODE = 'streamed'
    await expect(parseProxy([])).rejects.toThrow()
  })

  it('--proxy-cache (sail serve only) takes a size or off, or SAIL_PROXY_CACHE', async () => {
    const parseCache = async (argv: string[]) => {
      const command = new Command('serve')
        .action(() => {})
        .exitOverride()
        .configureOutput({ writeErr: () => {} })
      proxyCacheOption(command)
      await command.parseAsync(argv, { from: 'user' })
      return command.opts()
    }
    expect(await parseCache([])).toEqual({})
    expect(await parseCache(['--proxy-cache', '32m'])).toEqual({ proxyCache: 32 * 1024 * 1024 })
    expect(await parseCache(['--proxy-cache', 'off'])).toEqual({ proxyCache: false })
    await expect(parseCache(['--proxy-cache', '12'])).rejects.toThrow()
    process.env.SAIL_PROXY_CACHE = '1g'
    expect(await parseCache([])).toEqual({ proxyCache: 1024 * 1024 * 1024 })
  })
})

describe('sail serve --workers', () => {
  const parseWorkersOption = async (argv: string[]) => {
    const command = new Command('serve')
      .action(() => {})
      .exitOverride()
      .configureOutput({ writeErr: () => {} })
    workersOption(command)
    await command.parseAsync(argv, { from: 'user' })
    return command.opts()
  }

  it('parseWorkers takes a whole number from 1, or auto (any case)', () => {
    expect(parseWorkers('4')).toBe(4)
    expect(parseWorkers(' 1 ')).toBe(1)
    expect(parseWorkers('auto')).toBe('auto')
    expect(parseWorkers(' AUTO ')).toBe('auto')
    for (const value of ['0', '-2', '2.5', 'two', 'all', '']) {
      expect(() => parseWorkers(value), value).toThrow('Workers is a whole number from 1, or auto (one per core).')
    }
  })

  it('is none by default (one process); --workers and SAIL_WORKERS take a count or auto, the flag winning', async () => {
    expect(await parseWorkersOption([])).toEqual({})
    expect(await parseWorkersOption(['--workers', '4'])).toEqual({ workers: 4 })
    expect(await parseWorkersOption(['--workers', 'auto'])).toEqual({ workers: 'auto' })
    await expect(parseWorkersOption(['--workers', '0'])).rejects.toThrow()
    process.env.SAIL_WORKERS = 'auto'
    expect(await parseWorkersOption([])).toEqual({ workers: 'auto' })
    expect(await parseWorkersOption(['--workers', '2'])).toEqual({ workers: 2 })
    process.env.SAIL_WORKERS = 'many'
    await expect(parseWorkersOption([])).rejects.toThrow()
  })
})

describe('sail serve --warm', () => {
  const parseWarmOption = async (argv: string[]) => {
    const command = new Command('serve')
      .action(() => {})
      .exitOverride()
      .configureOutput({ writeErr: () => {} })
    warmOption(command)
    await command.parseAsync(argv, { from: 'user' })
    return command.opts()
  }

  it('parseWarm takes none, modules or render (any case)', () => {
    expect(parseWarm('none')).toBe('none')
    expect(parseWarm(' Modules ')).toBe('modules')
    expect(parseWarm('RENDER')).toBe('render')
    for (const value of ['', 'all', 'module', 'true', '1']) {
      expect(() => parseWarm(value), value).toThrow('Warm is none, modules or render.')
    }
  })

  it("is none by default (the handler's modules); --warm and SAIL_WARM take a level, the flag winning", async () => {
    expect(await parseWarmOption([])).toEqual({})
    expect(await parseWarmOption(['--warm', 'render'])).toEqual({ warm: 'render' })
    await expect(parseWarmOption(['--warm', 'some'])).rejects.toThrow()
    process.env.SAIL_WARM = 'none'
    expect(await parseWarmOption([])).toEqual({ warm: 'none' })
    expect(await parseWarmOption(['--warm', 'modules'])).toEqual({ warm: 'modules' })
  })
})

describe('envTurnsOff (SAIL_SSR)', () => {
  it('turns a default off with 0, false, off or no (any case, spaces around); anything else leaves it on', () => {
    expect(['0', 'false', 'OFF', ' no '].map(envTurnsOff)).toEqual([true, true, true, true])
    expect([undefined, '', '1', 'true', 'on', 'yes'].map(envTurnsOff)).toEqual([
      false,
      false,
      false,
      false,
      false,
      false,
    ])
    expect(ENV.ssr).toBe('SAIL_SSR')
  })
})

describe('--socket (sail serve, sail dev)', () => {
  const parseSocket = async (argv: string[]) => {
    const command = new Command('serve')
      .action(() => {})
      .exitOverride()
      .configureOutput({ writeErr: () => {} })
    socketOptions(command, 'A socket')
    await command.parseAsync(argv, { from: 'user' })
    return command.opts()
  }

  it('is off by default; --socket, --socket-mode and --socket-buffer taken as text, checked when the command runs', async () => {
    expect(await parseSocket([])).toEqual({})
    expect(await parseSocket(['--socket', ' run/m.sock ', '--socket-mode', '600', '--socket-buffer', '256k'])).toEqual({
      socket: ' run/m.sock ',
      socketMode: '600',
      socketBuffer: '256k',
    })
  })

  it('takes each from its variable: SAIL_SOCKET, SAIL_SOCKET_MODE, SAIL_SOCKET_BUFFER', async () => {
    Object.assign(process.env, { SAIL_SOCKET: '/run/mariner.sock', SAIL_SOCKET_MODE: '666', SAIL_SOCKET_BUFFER: 'off' })
    expect(await parseSocket([])).toEqual({ socket: '/run/mariner.sock', socketMode: '666', socketBuffer: 'off' })
    expect([ENV.socket, ENV.socketMode, ENV.socketBuffer]).toEqual([
      'SAIL_SOCKET',
      'SAIL_SOCKET_MODE',
      'SAIL_SOCKET_BUFFER',
    ])
  })
})
