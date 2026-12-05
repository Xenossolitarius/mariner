import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { build } from 'vite'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { buildAssetUrls } from '../build-asset-urls'
import { buildConfig, getAssets, getChunk, type BuildResult } from './helpers'

let tmpDir: string

// Over Vite's 4 KiB inline limit, so they are emitted as files (different bytes: equal files are merged)
const large = (fill: number) => Buffer.alloc(8000, fill)

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mariner-asset-urls-'))
  await fs.mkdir(path.join(tmpDir, 'src'), { recursive: true })
  await fs.mkdir(path.join(tmpDir, 'public'), { recursive: true })
  await fs.writeFile(path.join(tmpDir, 'src', 'logo.png'), large(1))
  await fs.writeFile(path.join(tmpDir, 'src', 'bg.png'), large(2))
  await fs.writeFile(path.join(tmpDir, 'src', 'dot.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
  await fs.writeFile(path.join(tmpDir, 'public', 'vite.svg'), '<svg/>')
  await fs.writeFile(path.join(tmpDir, 'src', 'style.css'), '.bg { background: url(./bg.png) }')
  await fs.writeFile(
    path.join(tmpDir, 'entry.js'),
    [
      `import './src/style.css'`,
      `import logo from './src/logo.png'`,
      `import dot from './src/dot.svg'`,
      `import vite from '/vite.svg'`,
      // An app build drops the entry's exports: log, so the URLs stay in the code
      `console.log({ logo, dot, vite })`,
    ].join('\n'),
  )
})

afterEach(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true })
})

const run = async (base: string) => {
  const config = buildConfig(tmpDir, [buildAssetUrls({ base })])
  // Entry and assets at the top of the output directory, as in a Mariner build
  config.build!.rolldownOptions!.output = { entryFileNames: '[name].js', assetFileNames: '[name]-[hash][extname]' }
  const result = (await build(config)) as BuildResult
  const css = getAssets(result).find((asset) => asset.fileName?.endsWith('.css'))
  return { result, code: getChunk(result).code, css: String(css?.source ?? '') }
}

describe('buildAssetUrls integration', () => {
  it('emits imported assets with a content hash, and JavaScript finds them relative to itself', async () => {
    const { result, code } = await run('/app1/')

    const logo = getAssets(result).find((asset) => asset.fileName?.startsWith('logo-'))
    expect(logo?.fileName).toMatch(/^logo-[\w-]{8}\.png$/)
    // Relative to the module, so it works on a page of any origin and under any --rootBase
    expect(code).toContain(`new URL("${logo!.fileName}", import.meta.url)`)
    expect(code).not.toContain(`"/app1/${logo!.fileName}"`)
  })

  it('inlines small assets, as Vite does', async () => {
    const { result, code } = await run('/app1/')

    expect(code).toContain('data:image/svg+xml')
    expect(getAssets(result).some((asset) => asset.fileName?.startsWith('dot'))).toBe(false)
  })

  it("points public files at the copy in the app's output directory", async () => {
    const { code } = await run('/app1/')

    expect(code).toContain('new URL("vite.svg", import.meta.url)')
  })

  it("makes CSS url()s absolute under the app's base: injected CSS resolves against the page", async () => {
    const { css } = await run('/cdn/app1/')

    expect(css).toMatch(/url\(\/cdn\/app1\/bg-[\w-]{8}\.png\)/)
  })

  it('puts the --public-url origin in front of CSS url()s', async () => {
    const { css, code } = await run('https://cdn.example.com/app1/')

    expect(css).toMatch(/url\(https:\/\/cdn\.example\.com\/app1\/bg-[\w-]{8}\.png\)/)
    expect(code).not.toContain('https://cdn.example.com')
  })
})
