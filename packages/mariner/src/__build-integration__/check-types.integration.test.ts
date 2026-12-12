import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import type { BuildReport } from '../server/build/events'
import type { AppManifest } from '../server/build/manifest'
import type { CheckReport } from '../server/check/compare'
import type { MarinerHandler, MarinerHandlerOptions } from '../server/serve/handler'

// sail build --types and sail check --types through the built CLI (`pnpm build` first), in a workspace of its
// own in a temp dir (the repo's TypeScript linked in): lib-app exports greet and config, use-app (TypeScript)
// and js-app (JavaScript) import them. Builds of lib-app with a compatible change, a breaking one and a fix,
// each a release; the checks against the dir, with --all-releases, and --against a server with and without
// its release index. Removed after, with every server

const pkgDir = path.resolve(__dirname, '../..')
const repoRoot = path.resolve(pkgDir, '../..')
const cli = path.join(pkgDir, 'bin/index.mjs')
const ROOT_BASE = 'cdn'

let workspace: string
let distRoot: string
const servers: http.Server[] = []

const ENV = { ...process.env, NO_COLOR: '1', FORCE_COLOR: undefined, CI: '1' }
const write = (file: string, content: string) => {
  fs.mkdirSync(path.dirname(path.join(workspace, file)), { recursive: true })
  fs.writeFileSync(path.join(workspace, file), content)
}
const sail = (args: string[], rootBase = ROOT_BASE) =>
  spawnSync(process.execPath, [cli, ...args, '--rootBase', rootBase], {
    cwd: workspace,
    encoding: 'utf-8',
    timeout: 180_000,
    env: ENV,
  })
/** The same, while this process answers HTTP (--against a server of the test) */
const sailAsync = async (args: string[], rootBase = ROOT_BASE) => {
  try {
    const { stdout, stderr } = await promisify(execFile)(process.execPath, [cli, ...args, '--rootBase', rootBase], {
      cwd: workspace,
      encoding: 'utf-8',
      env: ENV,
    })
    return { status: 0, stdout, stderr }
  } catch (error) {
    const failed = error as { code: number; stdout: string; stderr: string }
    return { status: failed.code, stdout: failed.stdout, stderr: failed.stderr }
  }
}
const build = (args: string[], rootBase = ROOT_BASE) => {
  const result = sail(['build', ...args, '--types', '--json'], rootBase)
  expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
  return JSON.parse(result.stdout) as BuildReport
}
const checkJson = (args: string[] = [], rootBase = ROOT_BASE) => {
  const result = sail(['check', '--types', '--json', ...args], rootBase)
  return { status: result.status, report: JSON.parse(result.stdout) as CheckReport, stderr: result.stderr }
}
const manifestOf = (app: string) =>
  JSON.parse(fs.readFileSync(path.join(distRoot, app, 'mariner-manifest.json'), 'utf-8')) as AppManifest

const TSCONFIG = JSON.stringify({
  compilerOptions: {
    target: 'ES2022',
    module: 'ESNext',
    moduleResolution: 'Bundler',
    strict: true,
    skipLibCheck: true,
    lib: ['ES2022', 'DOM'],
  },
  include: ['navigator.ts', '../.mariner/mariner.d.ts'],
})

/** lib-app's navigator: `greet` and `config` as each step changes them */
const libApp = (greet: string, config: string) =>
  write(
    'lib-app/navigator.ts',
    `export const greet = ${greet}
export const config: ${config} = { size: 3 } as never
export const navigator = {
  mount(target: Element) {
    target.textContent = greet('lib')
    return { update() {}, unmount() {} }
  },
}
`,
  )

beforeAll(() => {
  workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-it-check-types-')))
  distRoot = path.join(workspace, 'dist', ROOT_BASE)
  write('package.json', '{ "name": "it-check-types", "private": true, "type": "module" }\n')
  // The repo's TypeScript (7): type generation and sail check --types use the workspace's
  fs.mkdirSync(path.join(workspace, 'node_modules'))
  fs.symlinkSync(
    path.join(repoRoot, 'node_modules/typescript'),
    path.join(workspace, 'node_modules/typescript'),
    'junction',
  )
  for (const app of ['lib-app', 'use-app', 'js-app']) {
    write(`${app}/mariner.config.js`, `export default { mariner: '${app}' }\n`)
  }
  write('lib-app/tsconfig.json', TSCONFIG)
  write('use-app/tsconfig.json', TSCONFIG)
  libApp('(name: string): string => `hi ${name}`', '{ size: number }')
  write(
    'use-app/navigator.ts',
    `import { config, greet } from 'navigator:lib-app'

export const navigator = {
  mount(target: Element) {
    target.textContent = greet('use') + config.size
    return { update() {}, unmount() {} }
  },
}
`,
  )
  write(
    'js-app/navigator.js',
    `import { greet } from 'navigator:lib-app'
export const navigator = { mount(target) { target.textContent = greet('js'); return { update() {}, unmount() {} } } }
`,
  )
  // What use-app is type-checked against in the workspace (and its declarations import)
  const generated = sail(['generate', '--all'])
  expect(generated.status, generated.stderr).toBe(0)
}, 120_000)

afterAll(async () => {
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))))
  if (workspace) fs.rmSync(workspace, { recursive: true, force: true })
})

describe('sail build --types', () => {
  let report: BuildReport

  beforeAll(() => {
    report = build(['--all', '--release', 'v1'])
  }, 180_000)

  it("writes each TypeScript app's declarations, and what it was built against, into its dir and manifest", () => {
    expect(report.types).toMatchObject({ status: 'written', providers: [] })
    expect(report.types!.apps.map((app) => [app.name, app.against])).toEqual([
      ['lib-app', []],
      ['use-app', ['lib-app']],
    ])
    const use = manifestOf('use-app')
    expect(use.types).toEqual({
      file: expect.stringMatching(/^navigator-[\w-]{8}\.d\.ts$/),
      against: { file: expect.stringMatching(/^imports-[\w-]{8}\.d\.ts$/), apps: ['lib-app'] },
    })
    expect(use.files).toEqual(expect.arrayContaining([use.types!.file, use.types!.against!.file]))
    const against = fs.readFileSync(path.join(distRoot, 'use-app', use.types!.against!.file), 'utf-8')
    expect(against).toContain("declare module 'navigator:lib-app' {")
    expect(against).toContain('export const greet: (name: string) => string;')
    expect(fs.readFileSync(path.join(distRoot, 'lib-app', manifestOf('lib-app').types!.file), 'utf-8')).toContain(
      'export declare const config: {\n  size: number;\n};',
    )
    // A JavaScript app gets none; the report's sizes leave them out
    expect(manifestOf('js-app').types).toBeUndefined()
    expect(report.apps.find((app) => app.name === 'use-app')!.files).toBe(1)
    // The release keeps them
    const record = JSON.parse(fs.readFileSync(path.join(distRoot, '_releases/use-app/v1/release.json'), 'utf-8'))
    expect(record.manifest.types).toEqual(use.types)
  })

  it('sail check --types passes, and says what it could not compare (a JavaScript app)', () => {
    const { status, report: checked, stderr } = checkJson()
    expect(status).toBe(0)
    expect(checked.types).toMatchObject({
      typescript: expect.stringMatching(/^7\./),
      checked: 1,
      names: 2,
      problems: [],
    })
    expect(checked.types!.skipped).toEqual([
      { app: 'js-app', version: 'live', origin: 'dist', reason: 'no-declarations' },
    ])
    expect(stderr).toContain('js-app: no declarations in its manifest')
  })
})

describe('a provider changes its types', () => {
  it('a compatible change (a parameter more, optional; a name more) passes', () => {
    libApp('(name: string, times = 1): string => `hi ${name}`.repeat(times)', '{ size: number; unit?: string }')
    const report = build(['-n', 'lib-app', '--release', 'v2'])
    expect(report.apps[0].warnings).toEqual([])
    expect(checkJson().status).toBe(0)
  })

  it('a breaking change: the build warns breaking-type, sail check --types exits 1 naming the app and the name', () => {
    libApp('(name: string, times = 1): string => `hi ${name}`.repeat(times)', '{ size: string }')
    const report = build(['-n', 'lib-app', '--release', 'v3'])
    expect(report.apps[0].warnings).toEqual([
      {
        code: 'breaking-type',
        message: expect.stringMatching(
          /^changed the type of config, which use-app imports \(sail check --types\): Type /,
        ),
      },
    ])

    const { status, report: checked } = checkJson()
    expect(status).toBe(1)
    expect(checked.ok).toBe(false)
    expect(checked.problems).toEqual([])
    expect(checked.types!.problems).toEqual([
      expect.objectContaining({
        consumer: 'use-app',
        provider: 'lib-app',
        providerVersion: 'live',
        name: 'config',
        message: expect.stringContaining("Type 'string' is not assignable to type 'number'."),
      }),
    ])
    const plain = sail(['check', '--types'])
    expect(plain.status).toBe(1)
    expect(plain.stdout + plain.stderr).toContain(
      'use-app imports config from navigator:lib-app, whose type in lib-app is not the one it was built against',
    )
  })

  it('--all-releases: once fixed, the broken release only an override runs is still found', () => {
    libApp('(name: string): string => `hi ${name}`', '{ size: number }')
    build(['-n', 'lib-app', '--release', 'v4'])
    expect(checkJson().status).toBe(0)

    const { status, report } = checkJson(['--all-releases'])
    expect(status).toBe(1)
    expect(
      report.types!.problems.map(
        (problem) => `${problem.consumer} → ${problem.provider} (${problem.providerVersion}): ${problem.name}`,
      ),
    ).toEqual(['use-app → lib-app (release v3): config'])
    // The release v1 is compatible, v2 too
    expect(report.apps.filter((app) => app.app === 'lib-app').map((app) => app.version)).toEqual([
      'live',
      'release v1',
      'release v2',
      'release v3',
    ])
  })
})

describe('--against a server', () => {
  const serve = async (releaseIndex: boolean) => {
    const { createMarinerHandler, toNodeListener } = (await import(
      pathToFileURL(path.join(pkgDir, 'dist/server/index.mjs')).href
    )) as {
      createMarinerHandler: (options: MarinerHandlerOptions) => MarinerHandler
      toNodeListener: (handler: MarinerHandler) => http.RequestListener
    }
    const handler = createMarinerHandler({ dist: path.join(workspace, 'dist'), rootBase: ROOT_BASE, releaseIndex })
    const server = http.createServer(toNodeListener(handler))
    servers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/${ROOT_BASE}`
  }

  beforeAll(() => {
    // use-app alone, in a dir of its own: what would be deployed over the served lib-app
    build(['-n', 'use-app'], 'next')
  }, 180_000)

  it('with its release index (sail serve --release-index): every release it keeps, with its declarations', async () => {
    const url = await serve(true)
    const index = (await (await fetch(`${url}/_mariner/releases`)).json()) as { apps: Record<string, { live: string }> }
    expect(index.apps['lib-app'].live).toBe('v4')

    const live = await sailAsync(['check', '--types', '--against', url], 'next')
    expect(live.status, live.stdout + live.stderr).toBe(0)
    const all = await sailAsync(['check', '--types', '--all-releases', '--against', url, '--json'], 'next')
    expect(all.status).toBe(1)
    const report = JSON.parse(all.stdout) as CheckReport
    expect(report.types!.problems).toEqual([
      expect.objectContaining({
        consumer: 'use-app',
        provider: 'lib-app',
        providerVersion: 'release v3',
        providerOrigin: 'deployed',
      }),
    ])
  })

  it('without it (a static host): the live versions only, the releases out of sight', async () => {
    const url = await serve(false)
    expect((await fetch(`${url}/_mariner/releases`)).status).toBe(404)
    const all = await sailAsync(['check', '--types', '--all-releases', '--against', url, '--json'], 'next')
    expect(all.status, all.stderr).toBe(0)
    const report = JSON.parse(all.stdout) as CheckReport
    expect(report.apps.filter((app) => app.origin === 'deployed').map((app) => `${app.app} ${app.version}`)).toEqual([
      'js-app live',
      'lib-app live',
    ])
  })
})

describe("a type from a third app: page-app imports shell-app's getTheme, whose Theme is theme-app's", () => {
  const BASE = 'third'
  const dir = (app: string) => path.join(workspace, 'dist', BASE, app)
  const typesOf = (app: string) =>
    (JSON.parse(fs.readFileSync(path.join(dir(app), 'mariner-manifest.json'), 'utf-8')) as AppManifest).types!
  const themeApp = (color: string) =>
    write(
      'theme-app/navigator.ts',
      `export type Theme = { color: ${color} }
export const navigator = { mount() { return { update() {}, unmount() {} } } }
`,
    )

  beforeAll(() => {
    for (const app of ['theme-app', 'shell-app', 'page-app']) {
      write(`${app}/mariner.config.js`, `export default { mariner: '${app}' }\n`)
      write(`${app}/tsconfig.json`, TSCONFIG)
    }
    themeApp('string')
    // A type alone: nothing of theme-app is in shell-app's code, or in its manifest's imports
    write(
      'shell-app/navigator.ts',
      `import type { Theme } from 'navigator:theme-app'

export const getTheme = (): Theme => ({ color: 'red' }) as never
export const navigator = { mount() { return { update() {}, unmount() {} } } }
`,
    )
    write(
      'page-app/navigator.ts',
      `import { getTheme } from 'navigator:shell-app'

export const navigator = {
  mount(target: Element) {
    target.textContent = getTheme().color
    return { update() {}, unmount() {} }
  },
}
`,
    )
    expect(sail(['generate', '--all'], BASE).status).toBe(0)
  }, 120_000)

  it("the build keeps theme-app's declarations with page-app's, though no app built imports it", () => {
    const report = build(['-n', 'page-app'], BASE)
    expect(report.types).toMatchObject({ status: 'written', providers: ['shell-app', 'theme-app'] })
    expect(typesOf('page-app').against!.apps).toEqual(['shell-app', 'theme-app'])
    const kept = fs.readFileSync(path.join(dir('page-app'), typesOf('page-app').against!.file), 'utf-8')
    expect(kept).toMatch(/getTheme: \(\) => (?:import\("navigator:theme-app"\)\.)?Theme/)
    expect(kept).toContain("declare module 'navigator:theme-app' {")

    expect(build(['-n', 'shell-app,theme-app'], BASE).apps.flatMap((app) => app.warnings)).toEqual([])
    expect(typesOf('shell-app').against!.apps).toEqual(['theme-app'])
    const { status, report: checked } = checkJson([], BASE)
    expect(status, JSON.stringify(checked.types)).toBe(0)
    expect(checked.types).toMatchObject({ checked: 1, names: 1, problems: [], skipped: [] })
  })

  it('theme-app alone changed and built: shell-app still gives what it was built with', () => {
    themeApp('number')
    build(['-n', 'theme-app'], BASE)
    expect(checkJson([], BASE).status).toBe(0)
  })

  it('shell-app built with the changed type: the build warns, sail check --types names page-app and getTheme', () => {
    expect(sail(['generate', '--all'], BASE).status).toBe(0)
    const report = build(['-n', 'shell-app'], BASE)
    expect(report.apps[0].warnings).toEqual([
      {
        code: 'breaking-type',
        message: expect.stringMatching(/^changed the type of getTheme, which page-app imports/),
      },
    ])
    const { status, report: checked } = checkJson([], BASE)
    expect(status).toBe(1)
    expect(checked.types!.problems).toEqual([
      expect.objectContaining({
        consumer: 'page-app',
        provider: 'shell-app',
        name: 'getTheme',
        message: expect.stringContaining("Type 'number' is not assignable to type 'string'"),
      }),
    ])
  })

  it('a build made before Mariner kept them: the type is not compared, and the check says so', () => {
    const file = path.join(dir('page-app'), typesOf('page-app').against!.file)
    const text = fs.readFileSync(file, 'utf-8')
    fs.writeFileSync(file, text.slice(0, text.indexOf("declare module 'navigator:theme-app'")))
    const result = sail(['check', '--types'], BASE)
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(result.stdout + result.stderr).toContain(
      'page-app was built without the declarations of navigator:theme-app, which its types name',
    )
    fs.writeFileSync(file, text)
  })
})
