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
  parseNames,
  parseOpen,
  parseOrigin,
  parsePort,
  parseThreads,
  parseTimeout,
  portOption,
  publicUrlOption,
  proxyOptions,
  renderOptions,
  SECRET_ENV,
  selectionOptions,
  threadsOption,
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

  it('takes the origin and the timeout from SAIL_RENDER_ORIGIN and SAIL_RENDER_TIMEOUT, never the flag or the secret', async () => {
    Object.assign(process.env, {
      SAIL_RENDER_ORIGIN: 'https://static.example.com',
      SAIL_RENDER_TIMEOUT: '800',
      SAIL_RENDER_SECRET: 's3cret',
    })
    expect(await parseRender([])).toEqual({ renderOrigin: 'https://static.example.com', renderTimeout: 800 })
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
    expect((await parseProxy(['--proxy-mode', 'any-order'])).proxyMode).toBe('any-order')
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
