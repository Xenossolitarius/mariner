// @vitest-environment jsdom
// The page's map names the apps' tables (`window.__MARINER__.helm.routes`, from their manifests) before any app
// runs: a history's own registration (the build's `routes` default) still registers its routes, and the map's copy
// of them goes, so the app has one table, matched and live
import { beforeAll, describe, expect, it } from 'vitest'
import { forApp, inspect } from './index'
import { createHelmHistory } from './vue-router'

beforeAll(() => {
  Object.assign(globalThis, {
    __MARINER__: { helm: { routes: { vrm: { item: '/vrm/:id', home: '/vrm' }, away: { page: '/away/:n' } } } },
  })
})

describe("the map's tables and the histories", () => {
  it("a history registers the build's table though the map has it; the map's copy goes, another app's stays", () => {
    history.replaceState(null, '', '/vrm/1')
    expect(forApp('page').href('vrm:item', { id: '2' })).toBe('/vrm/2')
    expect(inspect().tables()).toEqual([
      { app: 'vrm', live: false, routes: { item: '/vrm/:id', home: '/vrm' }, fromMap: true },
      { app: 'away', live: false, routes: { page: '/away/:n' }, fromMap: true },
    ])

    const helmHistory = createHelmHistory({ app: 'vrm', base: '/vrm', routes: { item: '/:id', home: '/' } })
    expect(inspect().tables()).toEqual([
      { app: 'vrm', live: false, routes: { item: '/vrm/:id', home: '/vrm' } },
      { app: 'away', live: false, routes: { page: '/away/:n' }, fromMap: true },
    ])
    // Its routes are its own: the location is the route's, and it goes live while it listens
    expect(helmHistory.location).toBe('/1')
    const stop = helmHistory.listen(() => {})
    expect(inspect().tables()[0].live).toBe(true)
    expect(forApp('vrm').match('/vrm/3')).toEqual({ name: 'item', params: { id: '3' } })
    stop()
    expect(forApp('page').href('away:page', { n: '1' })).toBe('/away/1')
  })
})
