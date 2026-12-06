import { describe, it, expect } from 'vitest'
import { hostBase, previewBase, previewRoute } from './routes'

describe('previewRoute', () => {
  it('answers every app at /_preview, with or without a slash', () => {
    expect(previewRoute('/_preview', '')).toEqual({ type: 'page', apps: null })
    expect(previewRoute('/_preview/', '')).toEqual({ type: 'page', apps: null })
  })

  it('takes the apps of ?apps=, comma-separated or repeated, each once and in order', () => {
    expect(previewRoute('/_preview?apps=app1,app3', '')).toEqual({ type: 'page', apps: ['app1', 'app3'] })
    expect(previewRoute('/_preview/?apps=app3&apps=app1,app3', '')).toEqual({ type: 'page', apps: ['app3', 'app1'] })
    expect(previewRoute('/_preview?apps=%20app1%20,,', '')).toEqual({ type: 'page', apps: ['app1'] })
    // An empty list is every app
    expect(previewRoute('/_preview?apps=', '')).toEqual({ type: 'page', apps: null })
  })

  it('answers one app at /_preview/{app}, a trailing slash or a query too', () => {
    expect(previewRoute('/_preview/app1', '')).toEqual({ type: 'page', apps: ['app1'] })
    expect(previewRoute('/_preview/app1/', '')).toEqual({ type: 'page', apps: ['app1'] })
    expect(previewRoute('/_preview/app1?x=1', '')).toEqual({ type: 'page', apps: ['app1'] })
    expect(previewRoute('/_preview/_admin', '')).toEqual({ type: 'page', apps: ['_admin'] })
  })

  it("names the preview's own files with @ segments, which no app name has", () => {
    expect(previewRoute('/_preview/@panel.js', '')).toEqual({ type: 'panel' })
    expect(previewRoute('/_preview/@events', '')).toEqual({ type: 'events' })
    expect(previewRoute('/_preview/@host/css/site.css', '')).toEqual({ type: 'host', file: 'css/site.css' })
    expect(previewRoute('/_preview/@host/a%20b.png', '')).toEqual({ type: 'host', file: 'a b.png' })
    expect(previewRoute('/_preview/@cargo/app1', '')).toEqual({ type: 'cargo', app: 'app1' })
    // Any other @ segment is nothing
    expect(previewRoute('/_preview/@other', '')).toBeNull()
  })

  it('is under /{rootBase}', () => {
    expect(previewRoute('/live/_preview', '/live')).toEqual({ type: 'page', apps: null })
    expect(previewRoute('/live/_preview/app1', '/live')).toEqual({ type: 'page', apps: ['app1'] })
    expect(previewRoute('/live/_preview/@panel.js', '/live')).toEqual({ type: 'panel' })
    expect(previewRoute('/_preview/app1', '/live')).toBeNull()
    expect(previewBase('/live')).toBe('/live/_preview')
    expect(hostBase('')).toBe('/_preview/@host')
  })

  it('is null for any other URL, and for paths that name no app', () => {
    expect(previewRoute('/', '')).toBeNull()
    expect(previewRoute('/app1/navigator.js', '')).toBeNull()
    // A segment that only starts like it
    expect(previewRoute('/_previews', '')).toBeNull()
    expect(previewRoute('/_preview-app/x', '')).toBeNull()
    // Deeper paths, bad escapes, empty names
    expect(previewRoute('/_preview/app1/more', '')).toBeNull()
    expect(previewRoute('/_preview/%E0%A4%A', '')).toBeNull()
    expect(previewRoute('/_preview/@host/', '')).toBeNull()
    expect(previewRoute('/_preview/@cargo/a/b', '')).toBeNull()
    expect(previewRoute('/_preview/%2F', '')).toBeNull()
  })
})
