import { describe, it, expect } from 'vitest'
import { hostBase, previewBase, previewPagePath, previewRoute } from './routes'

describe('previewRoute', () => {
  it('answers every app at /_preview, with or without a slash: its Helm base the page of every app', () => {
    expect(previewRoute('/_preview', '')).toEqual({ type: 'page', apps: null, base: '/_preview/@all' })
    expect(previewRoute('/_preview/', '')).toEqual({ type: 'page', apps: null, base: '/_preview/@all' })
  })

  it('takes the apps of ?apps=, comma-separated or repeated, each once and in order; the base names them', () => {
    expect(previewRoute('/_preview?apps=app1,app3', '')).toEqual({
      type: 'page',
      apps: ['app1', 'app3'],
      base: '/_preview/app1,app3',
    })
    expect(previewRoute('/_preview/?apps=app3&apps=app1,app3', '')).toMatchObject({ apps: ['app3', 'app1'] })
    expect(previewRoute('/_preview?apps=%20app1%20,,', '')).toMatchObject({ apps: ['app1'] })
    // An empty list is every app
    expect(previewRoute('/_preview?apps=', '')).toMatchObject({ apps: null, base: '/_preview/@all' })
  })

  it('answers one app at /_preview/{app}, a trailing slash or a query too', () => {
    const app1 = { type: 'page', apps: ['app1'], base: '/_preview/app1' }
    expect(previewRoute('/_preview/app1', '')).toEqual(app1)
    expect(previewRoute('/_preview/app1/', '')).toEqual(app1)
    expect(previewRoute('/_preview/app1?x=1', '')).toEqual(app1)
    expect(previewRoute('/_preview/_admin', '')).toEqual({ type: 'page', apps: ['_admin'], base: '/_preview/_admin' })
  })

  it('a path below a page is a route of its apps: the same page, its base the first segment as the request has it', () => {
    expect(previewRoute('/_preview/app1/shop/42?tab=reviews', '')).toEqual({
      type: 'page',
      apps: ['app1'],
      base: '/_preview/app1',
    })
    expect(previewRoute('/_preview/app1,app3/cart', '')).toEqual({
      type: 'page',
      apps: ['app1', 'app3'],
      base: '/_preview/app1,app3',
    })
    // Encoded as a client may: the names decoded, the base kept as it came (location.pathname has it so)
    expect(previewRoute('/_preview/app1%2Capp3/', '')).toEqual({
      type: 'page',
      apps: ['app1', 'app3'],
      base: '/_preview/app1%2Capp3',
    })
    expect(previewRoute('/_preview/@all', '')).toEqual({ type: 'page', apps: null, base: '/_preview/@all' })
    expect(previewRoute('/_preview/@all/shop/42', '')).toEqual({ type: 'page', apps: null, base: '/_preview/@all' })
    expect(previewRoute('/_preview/app3,app1,app3', '')).toMatchObject({ apps: ['app3', 'app1'] })
  })

  it("names the preview's own files with @ segments, which no app name has", () => {
    expect(previewRoute('/_preview/@panel.js', '')).toEqual({ type: 'panel' })
    expect(previewRoute('/_preview/@events', '')).toEqual({ type: 'events' })
    expect(previewRoute('/_preview/@host/css/site.css', '')).toEqual({ type: 'host', file: 'css/site.css' })
    expect(previewRoute('/_preview/@host/a%20b.png', '')).toEqual({ type: 'host', file: 'a b.png' })
    expect(previewRoute('/_preview/@cargo/app1', '')).toEqual({ type: 'cargo', app: 'app1' })
    // Any other @ segment is nothing, a page's route too
    expect(previewRoute('/_preview/@other', '')).toBeNull()
    expect(previewRoute('/_preview/@panel.js/x', '')).toBeNull()
    expect(previewRoute('/_preview/app1,@all', '')).toBeNull()
  })

  it('is under /{rootBase}', () => {
    expect(previewRoute('/live/_preview', '/live')).toEqual({ type: 'page', apps: null, base: '/live/_preview/@all' })
    expect(previewRoute('/live/_preview/app1/x', '/live')).toEqual({
      type: 'page',
      apps: ['app1'],
      base: '/live/_preview/app1',
    })
    expect(previewRoute('/live/_preview/@panel.js', '/live')).toEqual({ type: 'panel' })
    expect(previewRoute('/_preview/app1', '/live')).toBeNull()
    expect(previewBase('/live')).toBe('/live/_preview')
    expect(hostBase('')).toBe('/_preview/@host')
  })

  it("the page's path: the apps comma-separated, or @all", () => {
    expect(previewPagePath('', ['app1', 'app3'])).toBe('/_preview/app1,app3')
    expect(previewPagePath('/live', null)).toBe('/live/_preview/@all')
  })

  it('is null for any other URL, and for paths that name no app', () => {
    expect(previewRoute('/', '')).toBeNull()
    expect(previewRoute('/app1/navigator.js', '')).toBeNull()
    // A segment that only starts like it
    expect(previewRoute('/_previews', '')).toBeNull()
    expect(previewRoute('/_preview-app/x', '')).toBeNull()
    // Bad escapes, empty names
    expect(previewRoute('/_preview/%E0%A4%A', '')).toBeNull()
    expect(previewRoute('/_preview//x', '')).toBeNull()
    expect(previewRoute('/_preview/app1,,app3', '')).toBeNull()
    expect(previewRoute('/_preview/@host/', '')).toBeNull()
    expect(previewRoute('/_preview/@cargo/a/b', '')).toBeNull()
    expect(previewRoute('/_preview/%2F', '')).toBeNull()
  })
})
