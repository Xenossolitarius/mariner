import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MarinerProject } from '../../setup/setup'
import { writeLinkTypes } from './link-types'
import type { ScanApp } from './plugin'
import type { HelmLinkTarget, HelmUsage } from './types'

// What the params of a linked route held when the link was built, written into the linking app's manifest

let dist: string
beforeEach(() => {
  dist = fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-link-types-'))
})
afterEach(() => fs.rmSync(dist, { recursive: true, force: true }))

const manifestFile = (app: string) => path.join(dist, app, 'mariner-manifest.json')
const built = (app: string, helm?: HelmUsage) => {
  fs.mkdirSync(path.join(dist, app), { recursive: true })
  fs.writeFileSync(manifestFile(app), JSON.stringify({ name: app, entry: 'navigator.js', ...(helm && { helm }) }))
}
const targetsOf = (app: string) =>
  (JSON.parse(fs.readFileSync(manifestFile(app), 'utf8')) as { helm?: HelmUsage }).helm?.links?.targets

const product = (id?: 'number'): HelmUsage => ({
  tables: [
    {
      kind: 'defineRoutes',
      file: 'navigator.ts',
      routes: { home: '/shop', product: '/shop/:id/:tab?' },
      ...(id && { params: { product: { id } } }),
    },
  ],
})
const linking = (...targets: HelmLinkTarget[]): HelmUsage => ({ tables: [], links: { targets, dynamic: 1 } })
const project = (app: string) => ({ mariner: app, root: `/apps/${app}`, navigator: 'navigator.ts' }) as MarinerProject

describe('writeLinkTypes', () => {
  it("the target's routes as built now: each param's type, any text too; a route without params has none", async () => {
    built('shop', product('number'))
    built(
      'orders',
      linking(
        { to: 'shop:home', params: [] },
        { to: 'shop:product', params: ['id'], reads: true },
        { to: 'shop:gone', params: null },
      ),
    )
    const scan = vi.fn<ScanApp>()
    await writeLinkTypes({ distRoot: dist, built: ['orders', 'shop'], projects: [project('shop')], scan })
    expect(targetsOf('orders')).toEqual([
      { to: 'shop:home', params: [] },
      { to: 'shop:product', params: ['id'], reads: true, types: { id: 'number', tab: 'string' } },
      { to: 'shop:gone', params: null },
    ])
    expect(JSON.parse(fs.readFileSync(manifestFile('orders'), 'utf8'))).toMatchObject({ entry: 'navigator.js' })
    expect(scan).not.toHaveBeenCalled()
  })

  it("an app not built now: its source's routes, read once; one of no workspace: its manifest's in the dir", async () => {
    built('shop', product())
    built('remote', product('number'))
    built('orders', linking({ to: 'shop:product', params: ['id'] }, { to: 'remote:product', params: ['id'] }))
    built('promo', linking({ to: 'shop:product', params: null }, { to: 'nowhere:product', params: null }))
    const scan = vi.fn<ScanApp>(async () => ({ helm: product('number'), defaults: {}, files: [] }))
    await writeLinkTypes({ distRoot: dist, built: ['orders', 'promo'], projects: [project('shop')], scan })
    const types = { id: 'number', tab: 'string' }
    expect(targetsOf('orders')).toEqual([
      { to: 'shop:product', params: ['id'], types },
      { to: 'remote:product', params: ['id'], types },
    ])
    expect(targetsOf('promo')).toEqual([
      { to: 'shop:product', params: null, types },
      { to: 'nowhere:product', params: null },
    ])
    expect(scan).toHaveBeenCalledTimes(1)
  })

  it('leaves a manifest without links as it is, reads no source for one, and says nothing of a missing dir', async () => {
    built('shop', product())
    const before = fs.readFileSync(manifestFile('shop'), 'utf8')
    const scan = vi.fn<ScanApp>()
    await writeLinkTypes({ distRoot: dist, built: ['shop', 'failed'], projects: [project('orders')], scan })
    expect(fs.readFileSync(manifestFile('shop'), 'utf8')).toBe(before)
    expect(scan).not.toHaveBeenCalled()
  })
})
