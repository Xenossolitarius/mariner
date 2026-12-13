import { describe, it, expect, vi } from 'vitest'

vi.mock('../ui/terminal', () => ({ isInteractive: vi.fn(() => false) }))

import {
  ENLISTING_NAVIGATORS,
  NO_NAVIGATORS_FOUND,
  NO_SELECTED_NAVIGATORS,
  NAVIGATORS_FOUND,
  SELECT_MARINERS,
  EXITING,
  INVALID_NAVIGATOR_REASON,
  MARINER_DESCRIPTION,
  STARTING_DEV_SERVER,
  BUILDING,
  GENERATING,
  BUILD_DONE,
  BUILD_FAILED,
  SHARED_BUILT_PACKAGES,
  IMPORT_MAP_ENTRIES,
  SELECTED_MODE_MESSAGE,
  USING_ALL_IGNORING_SELECTION,
  IGNORING_FLEET_NO_CONFIG,
  SELECT_FLEET,
  RUN_SINGLE_NAVIGATOR,
  WORKING_IN,
  SHARED_BUILT,
  REQUEST_LINE,
  CARGO_FAILED,
  SKIPPING_INVALID_NAVIGATORS,
  UNKNOWN_FLEET,
  UNKNOWN_APPS,
  FLEET_HINT,
  NAVIGATOR_HINT,
  SELECTION_HINT,
  PORT_HINT,
  NEXT_TIME,
  LINKED_DIST,
  ALREADY_LINKED,
} from './index'
import { SERVE_READY } from './serve'
import { DEV_READY, SHORTCUTS_HELP, SHORTCUTS_HINT } from './dev'
import { isInteractive } from '../ui/terminal'
import { stripVTControlCharacters } from 'node:util'
import type { MarinerProject } from '../../setup'

describe('CLI messages', () => {
  describe('static messages', () => {
    it('name what happens', () => {
      expect(ENLISTING_NAVIGATORS).toBe('Enlisting navigators...')
      expect(SELECT_MARINERS).toBe('Which apps?')
      expect(SELECT_FLEET).toBe('Which fleet?')
      expect(MARINER_DESCRIPTION).toContain('Mariner CLI')
      expect(NO_NAVIGATORS_FOUND).toContain('No navigators found')
      expect(EXITING).toContain('exiting')
      expect(STARTING_DEV_SERVER).toContain('dev server')
      expect(USING_ALL_IGNORING_SELECTION).toContain('all')
      expect(IGNORING_FLEET_NO_CONFIG).toContain('fleet.config.ts, .js or .json')
      expect(RUN_SINGLE_NAVIGATOR).toContain('navigator')
      expect(NO_SELECTED_NAVIGATORS).toContain('No selected')
    })
  })

  describe('build progress', () => {
    it('counts apps and threads, singular or plural', () => {
      expect(BUILDING(8, 4)).toBe('Building 8 apps on 4 threads')
      expect(BUILDING(1, 1)).toBe('Building 1 app on 1 thread')
      // Shared fleets only: no worker threads
      expect(BUILDING(3, 0)).toBe('Building 3 apps')
      expect(GENERATING(6, 4)).toBe('Generating types for 6 apps on 4 threads')
      expect(GENERATING(0, 1)).toBe('Generating types for 0 apps')
    })

    it('sums up: time and warnings, or what failed', () => {
      expect(BUILD_DONE(4800, 0)).toBe('Done in 4.8 s')
      expect(BUILD_DONE(4800, 1)).toBe('Done in 4.8 s · 1 warning')
      expect(BUILD_FAILED(1, 8, 4800, 2)).toBe('Build failed: 1 of 8 apps · 4.8 s · 2 warnings')
      // Every app built, a later step failed
      expect(BUILD_FAILED(0, 8, 950, 0)).toBe('Build failed · 950 ms')
    })

    it('names the shared packages and the import map entries', () => {
      const pkg = (name: string, line: string) => ({ name, line, version: `${line}.0.0`, apps: [] })
      expect(SHARED_BUILT_PACKAGES([pkg('vue', '3'), pkg('pinia', '4')])).toBe('_shared: vue@3 · pinia@4')
      expect(SHARED_BUILT_PACKAGES([])).toBe('_shared: none')
      expect(IMPORT_MAP_ENTRIES(9)).toBe('import map: 9 entries')
      expect(IMPORT_MAP_ENTRIES(1)).toBe('import map: 1 entry')
    })
  })

  describe('NAVIGATORS_FOUND', () => {
    it('counts the navigators, singular or plural', () => {
      expect(NAVIGATORS_FOUND([1])).toContain('1 navigator')
      expect(NAVIGATORS_FOUND([1, 2, 3])).toContain('3 navigators')
      expect(NAVIGATORS_FOUND([])).toContain('0 navigators')
    })

    it('names the fleets', () => {
      expect(NAVIGATORS_FOUND([1], ['vue', 'react'])).toContain('fleets: vue, react')
    })
  })

  describe('INVALID_NAVIGATOR_REASON', () => {
    it('names the missing navigator, the only reason an app is invalid', () => {
      expect(INVALID_NAVIGATOR_REASON).toBe('Missing navigator')
    })
  })

  describe('SKIPPING_INVALID_NAVIGATORS', () => {
    it('names the skipped apps, why, and the folder to add a navigator to', () => {
      const projects = [
        { mariner: 'app1', root: `${process.cwd()}/apps/app1` },
        { mariner: 'app2', root: `${process.cwd()}/apps/app2` },
      ] as MarinerProject[]
      const text = SKIPPING_INVALID_NAVIGATORS(projects)
      expect(text).toContain('Skipping app1, app2: Missing navigator')
      expect(text).toContain('add navigator.ts or navigator.js to apps/app1, apps/app2')
    })
  })

  describe('wrong values', () => {
    it('UNKNOWN_FLEET names the fleet, the closest one and the ones that exist', () => {
      expect(UNKNOWN_FLEET('vue', ['react', 'all'])).toBe(
        'No fleet named "vue" in fleet.config.json (fleets: react, all)',
      )
      expect(UNKNOWN_FLEET('vue', [])).toContain('(fleets: none)')
      expect(UNKNOWN_FLEET('vue', ['vuee'], ', did you mean vuee?')).toContain('fleet.config.json, did you mean vuee?')
    })

    it('UNKNOWN_APPS lists each unknown app', () => {
      expect(
        UNKNOWN_APPS([
          { name: 'ap1', didYouMean: ', did you mean app1?' },
          { name: 'x', didYouMean: '' },
        ]),
      ).toBe('No app "ap1", did you mean app1?\nNo app "x"')
    })

    it('hints name the command and the flag to pass', () => {
      expect(FLEET_HINT('build', ['a', 'b'])).toBe('Pick one with sail build --fleet <name>: a, b')
      expect(NAVIGATOR_HINT('dev', ['app1'])).toBe('Name apps with sail dev --navigator <app1,app2>: app1')
      expect(SELECTION_HINT('generate')).toContain('sail generate --all')
      expect(PORT_HINT('serve', 3001)).toBe('Pass a free port: sail serve --port 3001')
      expect(PORT_HINT('dev')).toBe('Pass a free port: sail dev --port <port>')
    })
  })

  describe('NEXT_TIME', () => {
    it('shows the command line', () => {
      expect(NEXT_TIME('sail dev -n app1')).toContain('next time: sail dev -n app1')
    })
  })

  describe('SELECTED_MODE_MESSAGE', () => {
    it('returns a message with the mode', () => {
      expect(SELECTED_MODE_MESSAGE('staging')).toContain('Selected mode: staging')
    })
  })

  describe('sail link', () => {
    const result = {
      apps: ['app1'],
      ownPins: [] as string[],
      packages: ['vue@3'],
      pinned: 2,
      changed: ['app1/navigator.js'],
    }
    it('counts the apps and packages it links, and names an app it leaves on the shared packages of its build', () => {
      expect(stripVTControlCharacters(LINKED_DIST('dist', result))).toBe(
        'Linked dist: 2 imports pinned, 1 module rewritten (1 app, 1 shared package)',
      )
      expect(stripVTControlCharacters(ALREADY_LINKED('dist', { ...result, ownPins: ['app2'] }))).toBe(
        'dist is linked: nothing to change (2 imports pinned, 1 app, 1 shared package; left on the shared packages of its build: app2)',
      )
    })
  })

  describe('WORKING_IN', () => {
    it('returns a message with the path', () => {
      expect(WORKING_IN('/my/project')).toContain('Working in: /my/project')
    })
  })

  describe('SERVE_READY', () => {
    it('in a terminal: a box with the URL and the navigators', () => {
      vi.mocked(isInteractive).mockReturnValue(true)
      const text = SERVE_READY('http://localhost:3000', ['/app1/navigator.js', '/app2/navigator.js'])
      expect(text.split('\n')[0]).toContain('Mariner Serve')
      expect(text).toContain('http://localhost:3000')
      expect(text).toContain('/app1/navigator.js')
      expect(text.split('\n').length).toBeGreaterThan(5)
    })

    it('without a terminal: plain lines', () => {
      vi.mocked(isInteractive).mockReturnValue(false)
      expect(SERVE_READY('http://localhost:3000', ['/app1/navigator.js'])).toBe(
        'Mariner Serve: http://localhost:3000\n  /app1/navigator.js',
      )
    })

    it('with --preview: where the preview pages are, last', () => {
      vi.mocked(isInteractive).mockReturnValue(false)
      expect(SERVE_READY('http://localhost:3000', ['/app1/navigator.js'], 'http://localhost:3000/_preview')).toBe(
        'Mariner Serve: http://localhost:3000\n  /app1/navigator.js\n  preview: http://localhost:3000/_preview',
      )
      vi.mocked(isInteractive).mockReturnValue(true)
      const box = SERVE_READY('http://localhost:3000', ['/app1/navigator.js'], 'http://localhost:3000/_preview')
      expect(box).toContain('Preview pages:')
      expect(box).toContain('http://localhost:3000/_preview')
    })

    it('with --render: the endpoint, and whether callers need the secret, after the overrides', () => {
      vi.mocked(isInteractive).mockReturnValue(false)
      const endpoint = 'http://localhost:3000/_mariner/render'
      expect(
        SERVE_READY('http://localhost:3000', ['/app1/navigator.js'], undefined, 'on', { endpoint, secret: true }).split(
          '\n',
        ),
      ).toEqual([
        'Mariner Serve: http://localhost:3000',
        '  /app1/navigator.js',
        expect.stringMatching(/^ {2}overrides: on/),
        `  render: POST ${endpoint} (experimental; Authorization: Bearer SAIL_RENDER_SECRET)`,
      ])
      expect(SERVE_READY('http://localhost:3000', [], undefined, undefined, { endpoint, secret: false })).toContain(
        'no secret: anyone who reaches this server can call it',
      )
      vi.mocked(isInteractive).mockReturnValue(true)
      expect(SERVE_READY('http://localhost:3000', [], undefined, undefined, { endpoint, secret: true })).toContain(
        `render: POST ${endpoint}`,
      )
    })

    it("with --proxy: the site behind it, the root that stays Mariner's, the mode, last", () => {
      vi.mocked(isInteractive).mockReturnValue(false)
      const proxy = { origin: 'http://localhost:8000', mode: 'in-order', root: '/mfe' }
      expect(SERVE_READY('http://localhost:3000', [], undefined, undefined, undefined, proxy).split('\n')).toEqual([
        'Mariner Serve: http://localhost:3000',
        "  proxy: http://localhost:8000 answers every path outside /mfe/, its pages' ssr islands rendered here (in-order; experimental)",
      ])
    })

    it('with the probes: their URLs, what warming did (the slowest worker with workers) and what it left cold', () => {
      vi.mocked(isInteractive).mockReturnValue(false)
      const probes = {
        health: 'http://localhost:3000/_mariner/health',
        ready: 'http://localhost:3000/_mariner/ready',
        warm: {
          level: 'render',
          ms: 412,
          cargo: 1,
          modules: 2,
          rendered: 1,
          failures: [{ app: 'shop', what: 'module', error: 'boom' }],
        },
      }
      const lines = (workers?: number) =>
        SERVE_READY('http://localhost:3000', [], undefined, undefined, undefined, undefined, workers, probes).split(
          '\n',
        )
      expect(lines()).toEqual([
        'Mariner Serve: http://localhost:3000',
        '  health: GET http://localhost:3000/_mariner/health (the process answers) · GET http://localhost:3000/_mariner/ready (warm, not stopping; experimental)',
        '  warm: render in 412 ms: 1 cargo module, 2 server modules, 1 app rendered once',
        "  warm: shop's module failed, left cold: boom",
      ])
      expect(lines(4)[3]).toBe(
        '  warm: render in 412 ms (the slowest worker; each warms before it listens): 1 cargo module, 2 server modules, 1 app rendered once',
      )
      const none = { ...probes, warm: { ...probes.warm, level: 'none', failures: [] } }
      expect(
        SERVE_READY('http://localhost:3000', [], undefined, undefined, undefined, undefined, undefined, none),
      ).toContain('warm: none (--warm none)')
    })
  })

  describe('DEV_READY', () => {
    const apps = [
      { name: 'app1', base: '/app1', navigator: '/app1/navigator.js', fleet: 'shared-vue' },
      { name: 'app3', base: '/app3', navigator: '/app3/navigator.js' },
    ]

    it('in a terminal: a box titled with the URL, a row per app (name, mode, navigator), then the shared packages', () => {
      vi.mocked(isInteractive).mockReturnValue(true)
      const lines = stripVTControlCharacters(DEV_READY('http://localhost:3000', apps, ['vue@3', 'react@19'])).split(
        '\n',
      )

      expect(lines[0]).toMatch(/^╭─ Mariner dev · http:\/\/localhost:3000 ─+╮$/)
      expect(lines.slice(1, -1).map((line) => line.replace(/^│\s+|\s+│$/g, ''))).toEqual([
        'app1      fleet shared-vue   /app1/navigator.js',
        'app3      isolated           /app3/navigator.js',
        '_shared   vue@3 · react@19',
      ])
      expect(lines.at(-1)).toMatch(/^╰─+╯$/)
      expect(new Set(lines.map((line) => line.length)).size).toBe(1)
    })

    it('without a terminal: plain, aligned lines', () => {
      vi.mocked(isInteractive).mockReturnValue(false)
      expect(DEV_READY('http://localhost:3000', apps, ['vue@3', 'react@19'])).toBe(
        [
          'Mariner Dev: http://localhost:3000',
          '  app1     fleet shared-vue  /app1/navigator.js',
          '  app3     isolated          /app3/navigator.js',
          '  _shared  vue@3, react@19',
        ].join('\n'),
      )
      expect(DEV_READY('http://localhost:3000', apps)).toBe(
        [
          'Mariner Dev: http://localhost:3000',
          '  app1  fleet shared-vue  /app1/navigator.js',
          '  app3  isolated          /app3/navigator.js',
        ].join('\n'),
      )
    })

    it('ends with the preview pages: their path, every app on one page (each app: /{app} after it)', () => {
      vi.mocked(isInteractive).mockReturnValue(false)
      expect(DEV_READY('http://localhost:3000', apps, [], 'http://localhost:3000/cdn/_preview')).toBe(
        [
          'Mariner Dev: http://localhost:3000',
          '  app1      fleet shared-vue  /app1/navigator.js',
          '  app3      isolated          /app3/navigator.js',
          '  _preview  /cdn/_preview',
        ].join('\n'),
      )
      vi.mocked(isInteractive).mockReturnValue(true)
      expect(
        stripVTControlCharacters(DEV_READY('http://localhost:3000', apps, [], 'http://localhost:3000/_preview')),
      ).toContain('_preview   /_preview/{app}')
      // No apps: nothing to preview
      expect(DEV_READY('http://localhost:3000', [], [], 'http://localhost:3000/_preview')).not.toContain('_preview')
    })

    it('an ssr app: an ssr column, and the render endpoint last (none without an ssr app)', () => {
      const render = 'http://localhost:3000/cdn/_mariner/render'
      const ssr = [apps[0], { ...apps[1], ssr: true as const }]
      vi.mocked(isInteractive).mockReturnValue(false)
      expect(DEV_READY('http://localhost:3000', ssr, ['vue@3'], 'http://localhost:3000/cdn/_preview', render)).toBe(
        [
          'Mariner Dev: http://localhost:3000',
          '  app1      fleet shared-vue       /app1/navigator.js',
          '  app3      isolated          ssr  /app3/navigator.js',
          '  _shared   vue@3',
          '  _preview  /cdn/_preview',
          '  _render   POST /cdn/_mariner/render',
        ].join('\n'),
      )
      expect(DEV_READY('http://localhost:3000', apps, [], undefined, render)).not.toContain('_render')

      vi.mocked(isInteractive).mockReturnValue(true)
      const lines = stripVTControlCharacters(DEV_READY('http://localhost:3000', ssr, ['vue@3'], undefined, render))
        .split('\n')
        .slice(1, -1)
        .map((line) => line.replace(/^│\s+|\s+│$/g, ''))
      expect(lines).toEqual([
        'app1      fleet shared-vue         /app1/navigator.js',
        'app3      isolated           ssr   /app3/navigator.js',
        '_shared   vue@3',
        '_render   POST /cdn/_mariner/render',
      ])
    })

    it('with --proxy: the site last, what it answers and the mode', () => {
      const proxy = { origin: 'http://localhost:8090', root: '/cdn', mode: 'any-order' }
      vi.mocked(isInteractive).mockReturnValue(false)
      expect(DEV_READY('http://localhost:3000', apps, [], undefined, undefined, proxy)).toBe(
        [
          'Mariner Dev: http://localhost:3000',
          '  app1    fleet shared-vue  /app1/navigator.js',
          '  app3    isolated          /app3/navigator.js',
          '  _proxy  http://localhost:8090 outside /cdn/ (any-order)',
        ].join('\n'),
      )
      vi.mocked(isInteractive).mockReturnValue(true)
      expect(
        stripVTControlCharacters(DEV_READY('http://localhost:3000', apps, [], undefined, undefined, proxy)),
      ).toContain('_proxy   http://localhost:8090 outside /cdn/ · any-order')
    })
  })

  describe('dev console', () => {
    it('the hint lists every key, and h for it', () => {
      expect(stripVTControlCharacters(SHORTCUTS_HINT)).toBe(
        '  o open · u urls · r restart · t types · l request log · c clear · q quit   (h shows this)',
      )
    })

    it('the help says what each key does, with the page o opens and what l does now', () => {
      const help = stripVTControlCharacters(SHORTCUTS_HELP('http://localhost:3000/', false))
      expect(help).toContain('o  open http://localhost:3000/ in the browser')
      expect(help).toContain('l  turn the request log on')
      expect(stripVTControlCharacters(SHORTCUTS_HELP('/', true))).toContain('l  turn the request log off')
      for (const key of ['u', 'r', 't', 'c', 'q']) expect(help).toMatch(new RegExp(`^  ${key}  `, 'm'))
    })

    it('a shared build names the package, its new entry points and the reload', () => {
      expect(SHARED_BUILT('react@19', ['react/jsx-dev-runtime'], 312, true)).toBe(
        'built react@19 (react/jsx-dev-runtime) in 312 ms → reloading pages',
      )
      expect(SHARED_BUILT('vue@3', [], 90, false)).toBe('built vue@3 in 90 ms')
    })

    it('a request line has the method, URL, target, status and time', () => {
      expect(
        stripVTControlCharacters(
          REQUEST_LINE({ method: 'GET', url: '/app1/navigator.js', target: '/navigator.ts', status: 200, ms: 4 }),
        ),
      ).toBe('GET /app1/navigator.js → /navigator.ts 200 4 ms')
      expect(stripVTControlCharacters(REQUEST_LINE({ method: 'GET', url: '/x', status: 404, ms: 0 }))).toBe(
        'GET /x 404 0 ms',
      )
    })

    it('a cargo failure says useCargo() returns null', () => {
      expect(CARGO_FAILED(12, 'API down')).toBe('cargo failed in 12 ms, useCargo() returns null: API down')
    })
  })
})
