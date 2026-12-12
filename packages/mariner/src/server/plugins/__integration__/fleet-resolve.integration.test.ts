import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { build, createServer, type InlineConfig } from 'vite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fleetResolve } from '../fleet-resolve'

// Two apps of a shared fleet, each with its own `@`, in one real Vite: what Vite resolves in its plugins (imports,
// globs) and with resolvers of its own (stylesheets' `@import` and `url()`, `new URL()`, dynamic imports with variables)

type Output = { output: { type: string; name?: string; code?: string; source?: unknown; fileName: string }[] }

const APPS = ['one', 'two']
let dir: string
let config: InlineConfig
const warnings: string[] = []

beforeAll(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-fleet-resolve-')))
  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
    fs.writeFileSync(path.join(dir, file), text)
  }
  for (const app of APPS) {
    write(
      `${app}/navigator.js`,
      [
        "import '@/main.css'",
        "import { label } from '@/label.js'",
        "import { kit } from '@kit'",
        "const words = import.meta.glob('@/words/*.js', { eager: true, import: 'default' })",
        'export const load = (name) => import(`@/pages/${name}.js`)',
        "export const mark = new URL('@/mark.svg', import.meta.url).href",
        'export const all = [label, kit, words]',
      ].join('\n'),
    )
    write(`${app}/src/label.js`, `export const label = 'label of ${app}'`)
    write(`${app}/src/words/hello.js`, `export default 'ahoy from ${app}'`)
    write(`${app}/src/pages/home.js`, `export default 'home of ${app}'`)
    // Over Vite's 4 KiB inline limit: a file of its own
    write(
      `${app}/src/mark.svg`,
      `<svg xmlns="http://www.w3.org/2000/svg"><!-- mark of ${app} ${'x'.repeat(8000)} --></svg>`,
    )
    write(`${app}/src/main.css`, `@import '@/base.css';\n.${app} { background: url('@/mark.svg') }`)
    write(`${app}/src/base.css`, `.base-of-${app} { color: red }`)
  }
  write('kit/index.js', "export const kit = 'the kit'")

  const { resolve, plugins } = fleetResolve(
    APPS.map((app) => ({
      root: path.join(dir, app),
      resolve: { alias: { '@': path.join(dir, app, 'src'), '@kit': path.join(dir, 'kit/index.js') } },
    })),
  )
  const warn = (message: string) => void warnings.push(message)
  config = {
    root: dir,
    configFile: false,
    publicDir: false,
    resolve,
    plugins,
    customLogger: {
      info: () => {},
      warn,
      warnOnce: warn,
      error: warn,
      clearScreen: () => {},
      hasErrorLogged: () => false,
      hasWarned: false,
    },
  }
})

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

describe('fleetResolve in Vite', () => {
  it("builds each app with its own files, and the fleet's alias for both", async () => {
    const { output } = (await build({
      ...config,
      build: {
        write: false,
        minify: false,
        rolldownOptions: {
          input: Object.fromEntries(APPS.map((app) => [app, path.join(dir, app, 'navigator.js')])),
          preserveEntrySignatures: 'exports-only',
          output: { entryFileNames: '[name].js', assetFileNames: '[name]-[hash][extname]' },
        },
      },
    })) as Output

    const svgs = output.filter((item) => item.fileName.endsWith('.svg'))
    for (const [index, app] of APPS.entries()) {
      const other = APPS[1 - index]
      const { code } = output.find((item) => item.fileName === `${app}.js`)!
      for (const text of [`label of ${app}`, `ahoy from ${app}`]) expect(code).toContain(text)
      expect(code).not.toContain(`of ${other}`)
      expect(code).not.toContain(`from ${other}`)

      const svg = svgs.find((item) => String(item.source).includes(`mark of ${app}`))!.fileName
      expect(code).toContain(svg)
      const css = output.find((item) => item.fileName.endsWith('.css') && String(item.source).includes(`.${app} `))!
      expect(String(css.source)).toContain(`.base-of-${app}`)
      expect(String(css.source)).toContain(svg)
    }
    const pages = output.filter((item) => item.code?.includes('home of'))
    expect(pages).toHaveLength(2)
    expect(output.some((item) => item.code?.includes('the kit'))).toBe(true)
    expect(warnings).toEqual([])
  })

  it('serves each app its own files in dev, in both environments', async () => {
    const server = await createServer({
      ...config,
      server: { middlewareMode: true, ws: false, watch: null },
      optimizeDeps: { noDiscovery: true },
      appType: 'custom',
    })
    try {
      for (const app of APPS) {
        const { code } = (await server.transformRequest(`/${app}/navigator.js`))!
        for (const file of ['main.css', 'label.js', 'words/hello.js', 'pages/home.js', 'mark.svg']) {
          expect(code).toContain(`/${app}/src/${file}`)
        }
        expect(code).toContain('/kit/index.js')
        expect(code).not.toContain(`/${APPS.find((other) => other !== app)}/src/`)

        const css = (await server.transformRequest(`/${app}/src/main.css?direct`))!.code
        expect(css).toContain(`.base-of-${app}`)
        expect(css).toContain(`/${app}/src/mark.svg`)

        const loaded = await server.ssrLoadModule(`/${app}/navigator.js`)
        expect(loaded.all).toEqual([
          `label of ${app}`,
          'the kit',
          { [`/${app}/src/words/hello.js`]: `ahoy from ${app}` },
        ])
        expect((await loaded.load('home')).default).toBe(`home of ${app}`)
      }
      expect(warnings).toEqual([])
    } finally {
      await server.close()
    }
  })

  it('names the import as written when no file is there', async () => {
    fs.writeFileSync(path.join(dir, 'one/broken.js'), "import '@/nowhere.js'")
    const server = await createServer({
      ...config,
      server: { middlewareMode: true, ws: false, watch: null },
      optimizeDeps: { noDiscovery: true },
      appType: 'custom',
    })
    try {
      await expect(server.transformRequest('/one/broken.js')).rejects.toThrow(
        /^Failed to resolve import "@\/nowhere\.js" from ".*one\/broken\.js"/,
      )
    } finally {
      await server.close()
    }
  })
})
