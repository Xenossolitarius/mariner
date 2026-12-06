import { describe, it, expect } from 'vitest'
import path from 'node:path'
import {
  hasPlaceholder,
  hostAssetFile,
  hostTemplateFile,
  injectIntoTemplate,
  rewriteTemplateUrls,
  templateFiles,
} from './template'

const parts = { head: '<script src="/importmap.js"></script>', islands: '<mariner-island name="a">', body: '<panel>' }

describe('injectIntoTemplate', () => {
  it('puts the scripts first in <head>, the islands at the placeholder and the panel before </body>', () => {
    const template =
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><script type="module" src="/site.js"></script></head>' +
      '<body><header>Site</header><main><!-- mariner --></main><footer>©</footer></body></html>'
    expect(injectIntoTemplate(template, parts)).toEqual({
      html:
        '<!doctype html><html lang="en"><head><script src="/importmap.js"></script><meta charset="utf-8"><script type="module" src="/site.js"></script></head>' +
        '<body><header>Site</header><main><mariner-island name="a"></main><footer>©</footer><panel></body></html>',
      placeholder: true,
    })
  })

  it('takes the placeholder with any spacing or case, the first one only', () => {
    const { html } = injectIntoTemplate('<body><!--MARINER--><!-- mariner --></body>', parts)
    expect(html).toContain('<mariner-island name="a"><!-- mariner --><panel></body>')
  })

  it('without a placeholder, puts the islands at the end of <body> and says so', () => {
    expect(injectIntoTemplate('<html><head></head><body><p>x</p></body></html>', parts)).toEqual({
      html: '<html><head><script src="/importmap.js"></script></head><body><p>x</p><mariner-island name="a"><panel></body></html>',
      placeholder: false,
    })
  })

  it('uses the last </body> (one in a script string comes before it)', () => {
    const { html } = injectIntoTemplate('<body><script>"</body>"</script></body>', parts)
    expect(html.endsWith('<mariner-island name="a"><panel></body>')).toBe(true)
    expect(html).toContain('<script>"</body>"</script>')
  })

  it('without <head>, after <html>, else after the doctype, else first; without </body>, at the end', () => {
    expect(injectIntoTemplate('<html><body><!-- mariner --></body></html>', parts).html).toBe(
      '<html><script src="/importmap.js"></script><body><mariner-island name="a"><panel></body></html>',
    )
    expect(injectIntoTemplate('<!DOCTYPE html><p><!-- mariner -->', parts).html).toBe(
      '<!DOCTYPE html><script src="/importmap.js"></script><p><mariner-island name="a"><panel>',
    )
    expect(injectIntoTemplate('<p>bare</p>', parts).html).toBe(
      '<script src="/importmap.js"></script><p>bare</p><mariner-island name="a"><panel>',
    )
  })

  it('does not take <header> for <head>', () => {
    const { html } = injectIntoTemplate('<html><header>Site</header><!-- mariner --></html>', parts)
    expect(html.startsWith('<html><script src="/importmap.js"></script><header>')).toBe(true)
  })

  it('hasPlaceholder', () => {
    expect(hasPlaceholder('<main><!--   Mariner   --></main>')).toBe(true)
    expect(hasPlaceholder('<main><!-- mariner-island --></main>')).toBe(false)
  })
})

describe('rewriteTemplateUrls', () => {
  const base = '/_preview/@host'

  it("points relative src, href and poster at the template's folder", () => {
    expect(
      rewriteTemplateUrls(
        '<link rel="stylesheet" href="site.css"><img src=\'./img/logo.png\' alt=x><video poster=poster.jpg></video>' +
          '<script type="module" src="js/site.js"></script>',
        base,
      ),
    ).toBe(
      '<link rel="stylesheet" href="/_preview/@host/site.css"><img src=\'/_preview/@host/img/logo.png\' alt=x><video poster="/_preview/@host/poster.jpg"></video>' +
        '<script type="module" src="/_preview/@host/js/site.js"></script>',
    )
  })

  it('leaves absolute, root-relative, protocol, fragment and query URLs as they are', () => {
    const html =
      '<link href="/site.css"><link href="https://cdn.example/x.css"><img src="data:image/png;base64,AA">' +
      '<link href="//cdn.example/y.css"><svg><use href="#icon"></use></svg><img src="?v=1">'
    expect(rewriteTemplateUrls(html, base)).toBe(html)
  })

  it('leaves links, comments, and the code of scripts and styles as they are', () => {
    const html =
      '<a href="about.html">About</a><area href="map.html"><!-- <img src="old.png"> -->' +
      '<script>const s = \'<img src="x.png">\'</script><style>.a { background: url(bg.png) } /* <img src="y.png"> */</style>'
    expect(rewriteTemplateUrls(html, base)).toBe(html)
  })

  it("rewrites a script's own src, not what it holds", () => {
    expect(rewriteTemplateUrls('<script src="a.js">var src="b.js"</script>', base)).toBe(
      '<script src="/_preview/@host/a.js">var src="b.js"</script>',
    )
  })

  it('is not fooled by attributes that only end like one', () => {
    const html = '<img data-src="lazy.png"><div data-href="x"></div>'
    expect(rewriteTemplateUrls(html, base)).toBe(html)
  })
})

describe('templateFiles', () => {
  it('lists the files the template loads by relative URL, decoded, without query or fragment', () => {
    expect([
      ...templateFiles(
        '<link href="./site.css?v=2"><script src="js/site.js"></script><img src="a%20b.png#x">' +
          '<script src="/root.js"></script><a href="page.html">x</a><!-- <script src="old.js"></script> -->',
      ),
    ]).toEqual(['site.css', 'js/site.js', 'a b.png'])
  })
})

describe('hostAssetFile', () => {
  const dir = path.resolve('/work/space')

  it("resolves a file of the template's folder", () => {
    expect(hostAssetFile(dir, 'site.css')).toBe(path.join(dir, 'site.css'))
    expect(hostAssetFile(dir, 'assets/img/logo.SVG')).toBe(path.join(dir, 'assets', 'img', 'logo.SVG'))
  })

  it('serves scripts, JSON and HTML only when the template names them (never a config or a cargo file)', () => {
    expect(hostAssetFile(dir, 'site.js')).toBeNull()
    expect(hostAssetFile(dir, 'package.json')).toBeNull()
    expect(hostAssetFile(dir, 'playground/app1/cargo.js')).toBeNull()
    expect(hostAssetFile(dir, 'about.html')).toBeNull()
    const referenced = new Set(['site.js', 'data/menu.json'])
    expect(hostAssetFile(dir, 'site.js', referenced)).toBe(path.join(dir, 'site.js'))
    expect(hostAssetFile(dir, 'data/menu.json', referenced)).toBe(path.join(dir, 'data', 'menu.json'))
    expect(hostAssetFile(dir, 'package.json', referenced)).toBeNull()
  })

  it('refuses paths out of the folder, dot files, node_modules and types the servers do not send', () => {
    expect(hostAssetFile(dir, '../secret.css')).toBeNull()
    expect(hostAssetFile(dir, 'a/../../b.css')).toBeNull()
    expect(hostAssetFile(dir, '.env')).toBeNull()
    expect(hostAssetFile(dir, '.git/config.json')).toBeNull()
    expect(hostAssetFile(dir, 'node_modules/pkg/index.js')).toBeNull()
    expect(hostAssetFile(dir, 'a//b.css')).toBeNull()
    expect(hostAssetFile(dir, 'server.ts')).toBeNull()
    expect(hostAssetFile(dir, 'key.pem')).toBeNull()
    expect(hostAssetFile(dir, 'Makefile')).toBeNull()
  })

  it('hostTemplateFile is mariner.host.html in the working directory', () => {
    expect(hostTemplateFile(dir)).toBe(path.join(dir, 'mariner.host.html'))
  })
})
