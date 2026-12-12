import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { routesBlock } from './combine'
import { installedTool } from './emitter'

const here = path.dirname(fileURLToPath(import.meta.url))
const packageDir = path.resolve(here, '../../..')

/** A consumer of another app's routes: what type-checks, and what must not (`@ts-expect-error`) */
const consumer = `import { helm, href, navigate } from 'mariner-fe/helm'

export const product: string = href('shop-app:product', { id: '42' })
export const page: string = href('shop-app:page', { id: '42', page: '2' })
export const home: string = href('shop-app:home')
export const docs: string = href('docs-app:doc', { path: 'guide/intro' })
export const any: string = href('other-app:route', { anything: 'x' })
void navigate('shop-app:product', { params: { id: '42' }, replace: true })
void navigate('shop-app:home')
void navigate('/elsewhere')
export const item: string = href('typed-app:item', { id: 42, view: 'grid' })
export const id: number | undefined = helm('typed-app:item').get()?.params.id
export const view: 'list' | 'grid' | undefined = helm('typed-app:item').get()?.params.view

// @ts-expect-error a number, not its text
href('typed-app:item', { id: '42' })
// @ts-expect-error a value the list does not have
href('typed-app:item', { id: 42, view: 'map' })
// @ts-expect-error a required param left out
href('shop-app:product', {})
// @ts-expect-error no params at all
href('shop-app:product')
// @ts-expect-error a param the pattern does not have
href('shop-app:product', { id: '42', other: 'x' })
// @ts-expect-error a + param is required
href('docs-app:doc')
// @ts-expect-error navigate checks them too
void navigate('shop-app:product', { params: {} })
// @ts-expect-error and wants them for a route that requires some
void navigate('shop-app:product')
`

describe('MarinerRoutes: href and navigate check the generated params (the TypeScript of the workspace)', () => {
  const tool = installedTool('typescript', path.resolve(packageDir, '../..'), 'tsc')!
  let dir: string

  beforeAll(() => {
    // Under the package: its tsconfig's paths resolve mariner-fe/helm to the source
    dir = fs.mkdtempSync(path.join(packageDir, '.mariner-test-routes-'))
    const block = routesBlock({
      'shop-app': { product: '/shop/:id', page: '/shop/:id/reviews/:page?', home: '/shop' },
      'docs-app': { doc: '/docs/:path+' },
      'typed-app': { item: { path: '/i/:id/:view?', params: { id: 'number', view: ['list', 'grid'] } } },
    })
    fs.writeFileSync(path.join(dir, 'mariner.d.ts'), `${block}\n`)
    fs.writeFileSync(path.join(dir, 'use.ts'), consumer)
    fs.writeFileSync(
      path.join(dir, 'tsconfig.json'),
      JSON.stringify({ extends: '../tsconfig.json', include: ['mariner.d.ts', 'use.ts'] }),
    )
  })

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  const check = () => {
    const result = spawnSync(process.execPath, [tool.bin!, '-p', dir, '--pretty', 'false'], { encoding: 'utf8' })
    return { status: result.status, output: `${result.stdout}${result.stderr}` }
  }

  it('the right params pass, a missing or unknown one fails', () => {
    expect(check()).toEqual({ status: 0, output: '' })
  })

  it('without the routes block, a missing param is no error (the expect-errors are unused)', () => {
    fs.writeFileSync(path.join(dir, 'mariner.d.ts'), 'export {}\n')
    const { status, output } = check()
    expect(status).not.toBe(0)
    expect(output).toContain("Unused '@ts-expect-error' directive")
  })
})
