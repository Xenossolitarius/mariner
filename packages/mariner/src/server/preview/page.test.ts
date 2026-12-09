import { describe, it, expect } from 'vitest'
import {
  MAX_INSTANCES,
  previewHead,
  previewIslands,
  renderIsland,
  renderPreviewPage,
  renderUnknownApps,
  templateNonce,
} from './page'

/** escapeHtml's character references back to text */
const unescape = (html: string) => html.replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)))

const configOf = (html: string) => {
  const match = /<mariner-preview-panel config="([^"]*)"><\/mariner-preview-panel>/.exec(html)
  return match ? (JSON.parse(unescape(match[1])) as unknown) : null
}

describe('renderIsland', () => {
  it('writes the tag a backend template writes, with the id and attribute the panel finds it by', () => {
    expect(renderIsland({ id: 'mariner-preview-app1-1', name: 'app1', props: {} })).toBe(
      '<mariner-island id="mariner-preview-app1-1" name="app1" data-mariner-preview="app1"><p>Loading app1…</p></mariner-island>',
    )
  })

  it('escapes props as JSON, and takes more attributes and other content (the hooks server rendering uses)', () => {
    expect(
      renderIsland(
        { id: 'i', name: 'app1', props: { title: '<b>"hi"</b>' }, attributes: { ssr: '', loading: 'visible' } },
        (island) => `<h1>${island.name} from the server</h1>`,
      ),
    ).toBe(
      '<mariner-island id="i" name="app1" data-mariner-preview="app1" props="{&#34;title&#34;:&#34;&#60;b&#62;\\&#34;hi\\&#34;&#60;/b&#62;&#34;}" ssr loading="visible"><h1>app1 from the server</h1></mariner-island>',
    )
  })
})

describe('previewHead', () => {
  it('loads importmap.js first (classic), then the panel, then the island runtime', () => {
    expect(previewHead('/live', true)).toBe(
      '\n<script src="/live/importmap.js"></script>' +
        '\n<script type="module" src="/live/_preview/@panel.js"></script>' +
        '\n<script type="module" src="/live/mariner-island.js"></script>',
    )
  })

  it('leaves importmap.js out where there is none (a linked build)', () => {
    expect(previewHead('', false)).not.toContain('importmap.js')
  })

  it("gives every script the template's CSP nonce, when it has one", () => {
    const head = previewHead('', true, 'r4nd0m')
    expect(head.match(/<script /g)).toHaveLength(3)
    expect(head.match(/ nonce="r4nd0m"/g)).toHaveLength(3)
  })
})

describe('templateNonce', () => {
  it('reads <meta property="csp-nonce" nonce> (any quotes, any order); none without it', () => {
    expect(templateNonce('<head><meta property="csp-nonce" nonce="abc"></head>')).toBe('abc')
    expect(templateNonce(`<meta nonce='xyz' property='csp-nonce' />`)).toBe('xyz')
    expect(templateNonce('<meta property=csp-nonce nonce=plain>')).toBe('plain')
    expect(templateNonce('<meta name="viewport" nonce="no"><script nonce="no"></script>')).toBeUndefined()
    expect(templateNonce(null)).toBeUndefined()
  })

  it("puts the nonce on the page's scripts", () => {
    const { html } = renderPreviewPage({
      root: '',
      apps: ['app1'],
      available: ['app1'],
      mode: 'dev',
      importMap: true,
      template: '<html><head><meta property="csp-nonce" nonce="n0nce"></head><body></body></html>',
    })
    expect(html.match(/<script [^>]*nonce="n0nce"/g)).toHaveLength(3)
  })
})

describe('renderPreviewPage', () => {
  it('without a template: the built-in page, each app an island, the panel and its settings', () => {
    const { html, placeholder } = renderPreviewPage({
      root: '',
      apps: ['app1', 'app3'],
      available: ['app1', 'app2', 'app3'],
      mode: 'dev',
      importMap: true,
    })
    expect(placeholder).toBe(true)
    expect(html).toMatch(/^<!doctype html>\n<html lang="en">\n<head>\n<script src="\/importmap.js"><\/script>/)
    expect(html).toContain('<title>app1, app3 · Mariner preview</title>')
    expect(html).toContain(
      '<main class="mariner-preview">\n' +
        '<mariner-island id="mariner-preview-app1-1" name="app1" data-mariner-preview="app1"><p>Loading app1…</p></mariner-island>\n' +
        '<mariner-island id="mariner-preview-app3-1" name="app3" data-mariner-preview="app3"><p>Loading app3…</p></mariner-island>\n' +
        '</main>',
    )
    expect(configOf(html)).toEqual({
      mode: 'dev',
      base: '/_preview',
      helmBase: '/_preview/app1,app3',
      apps: ['app1', 'app3'],
      available: ['app1', 'app2', 'app3'],
    })
    expect(html.indexOf('<mariner-preview-panel')).toBeLessThan(html.lastIndexOf('</body>'))
  })

  it('in a template: its URLs pointed at @host, the scripts before its own, the islands at the placeholder', () => {
    const template =
      '<!doctype html><html><head><link rel="stylesheet" href="site.css"><script type="module" src="/site.js"></script></head>' +
      '<body><header><img src="logo.svg"></header><!-- mariner --></body></html>'
    const { html, placeholder } = renderPreviewPage({
      root: '/live',
      apps: ['app1'],
      available: ['app1'],
      mode: 'serve',
      importMap: false,
      template,
      helmBase: '/live/_preview/@all',
    })
    expect(placeholder).toBe(true)
    expect(html).toContain(
      '<head>\n<script type="module" src="/live/_preview/@panel.js"></script>\n<script type="module" src="/live/mariner-island.js"></script>' +
        '<link rel="stylesheet" href="/live/_preview/@host/site.css"><script type="module" src="/site.js"></script></head>',
    )
    expect(html).toContain('<img src="/live/_preview/@host/logo.svg">')
    expect(html).toContain('</header>\n<mariner-island id="mariner-preview-app1-1" name="app1"')
    expect(configOf(html)).toMatchObject({ mode: 'serve', base: '/live/_preview', helmBase: '/live/_preview/@all' })
  })

  it('a template without a placeholder: the islands at the end of <body>, and placeholder false', () => {
    const { html, placeholder } = renderPreviewPage({
      root: '',
      apps: ['app1'],
      available: ['app1'],
      mode: 'dev',
      importMap: true,
      template: '<html><head></head><body><p>Site</p></body></html>',
    })
    expect(placeholder).toBe(false)
    expect(html).toMatch(
      /<p>Site<\/p>\n<mariner-island [^]*<\/mariner-island>\n\n<mariner-preview-panel [^]*<\/body><\/html>$/,
    )
  })

  it('fills each island with what content returns', () => {
    const { html } = renderPreviewPage({
      root: '',
      apps: ['app1'],
      available: ['app1'],
      mode: 'dev',
      importMap: true,
      content: () => '<p>server HTML</p>',
    })
    expect(html).toContain('data-mariner-preview="app1"><p>server HTML</p></mariner-island>')
  })
})

describe('renderUnknownApps', () => {
  it('names the unknown apps and links the ones there are', () => {
    const html = renderUnknownApps('', ['nope', '<x>'], ['app1', 'app2'])
    expect(html).toContain('<h1>No app named <code>nope</code>, <code>&#60;x&#62;</code></h1>')
    expect(html).toContain(
      'Preview <a href="/_preview/app1">app1</a>, <a href="/_preview/app2">app2</a>, or <a href="/_preview">all of them</a>.',
    )
    expect(renderUnknownApps('', ['nope'], [])).toContain('No app is running.')
  })
})

describe('previewIslands', () => {
  it('gives each app its islands, numbered from 1: one, or ?instances= (1 to 8)', () => {
    expect(previewIslands(['a', 'b'])).toEqual([
      { id: 'mariner-preview-a-1', name: 'a', props: {} },
      { id: 'mariner-preview-b-1', name: 'b', props: {} },
    ])
    expect(previewIslands(['a'], 3).map((island) => island.id)).toEqual([
      'mariner-preview-a-1',
      'mariner-preview-a-2',
      'mariner-preview-a-3',
    ])
    expect(previewIslands(['a'], 0)).toHaveLength(1)
    expect(previewIslands(['a'], Number.NaN)).toHaveLength(1)
    expect(previewIslands(['a'], 99)).toHaveLength(MAX_INSTANCES)
  })
})

describe('renderPreviewPage — server rendering', () => {
  it("takes the islands, more of <head> after the preview's scripts, and the panel's ssr settings", () => {
    const islands = [{ id: 'x-1', name: 'app1', props: {}, attributes: { ssr: '' } }]
    const { html } = renderPreviewPage({
      root: '',
      apps: ['app1'],
      available: ['app1'],
      mode: 'dev',
      importMap: true,
      islands,
      content: () => '<b>server</b>',
      head: '<link rel="stylesheet" href="/a.css">',
      ssr: { on: true, apps: ['app1'], renders: { 'x-1': { ms: 3 } } },
    })
    expect(html).toContain(
      '<mariner-island id="x-1" name="app1" data-mariner-preview="app1" ssr><b>server</b></mariner-island>',
    )
    expect(html.indexOf('<link rel="stylesheet" href="/a.css">')).toBeGreaterThan(html.indexOf('mariner-island.js'))
    expect(html).toContain('&#34;ssr&#34;:{&#34;on&#34;:true')
  })
})
