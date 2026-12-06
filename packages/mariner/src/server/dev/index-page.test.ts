import { describe, it, expect } from 'vitest'
import { renderDevIndex } from './index-page'

const apps = [
  { name: 'app1', base: '/app1', navigator: '/app1/navigator.js', fleet: 'shared-vue' },
  { name: 'app3', base: '/app3', navigator: '/app3/navigator.js' },
]

describe('renderDevIndex', () => {
  it('lists each app with its mode and navigator URL, and the shared packages', () => {
    const html = renderDevIndex({ url: 'http://localhost:3000', apps, shared: ['vue@3', 'react@19'] })

    expect(html).toMatch(/^<!doctype html>/)
    expect(html).toContain('<title>Mariner dev</title>')
    expect(html).toContain(
      '<tr data-app="app1"><td>app1</td><td>fleet shared-vue</td><td><a href="/app1/navigator.js">http://localhost:3000/app1/navigator.js</a></td></tr>',
    )
    expect(html).toContain('<td>app3</td><td>isolated</td>')
    expect(html).toContain('Shared: <code>vue@3 · react@19</code>')
    expect(html).toContain('2 apps')
    expect(html).toContain('import { navigator } from &#39;http://localhost:3000/app1/navigator.js&#39;')
  })

  it('leaves the shared line out without shared packages, and escapes names', () => {
    const html = renderDevIndex({
      url: 'http://localhost:3000',
      apps: [{ name: '<b>', base: '/x', navigator: '/x/navigator.js?a=1&b=2' }],
      shared: [],
    })

    expect(html).not.toContain('Shared:')
    expect(html).not.toContain('<b>')
    expect(html).toContain('&#60;b&#62;')
    expect(html).toContain('href="/x/navigator.js?a=1&#38;b=2"')
    expect(html).toContain('1 app')
  })
})
