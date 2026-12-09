import { describe, expect, it } from 'vitest'
import { attributeOf, createHtmlScanner, decodeAttribute, type HtmlToken, htmlTokens } from './html'

/** A page with every construct the scanner skips or reads */
const PAGE = `<!DOCTYPE html>
<html lang="en"><head>
<meta charset="utf-8"><title>a <b>title</b> &amp; </title>
<!-- a comment with <mariner-island ssr name="no"> in it -->
<!--><!---><?php echo 1 ?><!bogus comment>
<style>p > a { color: red } </style >
<script>if (a < b && c > d) document.write('</div><mariner-island ssr>')</script>
<script type="application/json" data-mariner="cargo" data-app="shop">{"a":"\\u003c/script>"}</script>
</head>
<BODY class=page data-x='1'>
<p>1 < 2 and < 3 </> text</p>
<textarea><mariner-island ssr name="in-textarea"></textarea>
<mariner-island ssr name="shop" props="{&quot;name&quot;:&quot;Bob &amp; Al&quot;,&#34;n&#34;:1,&#x27;q&#x27;:2}" id=one>
  <script type="application/json">{"name":"child"}</script>
  <div><span>fallback</span><br/><img src=a.png alt=''></div>
</mariner-island>
<template><mariner-island ssr name="templated"></mariner-island></template>
<mariner-island ssr name='cart' props-from=cart-props></mariner-island >
<script type="application/json" id="cart-props">{"items":[1,2]}</script>
<input disabled value=&quot;x&quot; data-legacy="a&ampb &amp c &amp=d &hellip; &nbsp;e">
</body></html>
`

const describeTokens = (tokens: HtmlToken[]) =>
  tokens.map((token) =>
    token.type === 'end'
      ? `</${token.name}>@${token.start}-${token.end}`
      : `<${token.name}${[...token.attributes].map(([name, a]) => ` ${name}=${JSON.stringify(a.value)}@${a.start}-${a.end}`).join('')}${token.selfClosing ? '/' : ''}>@${token.start}-${token.end}:${token.close}${token.elementEnd === undefined ? '' : `[${token.contentEnd}-${token.elementEnd}${token.text === undefined ? '' : ` ${JSON.stringify(token.text)}`}]`}`,
  )

describe('createHtmlScanner', () => {
  const whole = htmlTokens(PAGE)

  it('reads tags as a browser does: comments, doctypes and raw text skipped, attributes decoded', () => {
    const names = whole.map((token) => (token.type === 'end' ? `/${token.name}` : token.name))
    expect(names).toEqual([
      'html',
      'head',
      'meta',
      'title',
      'style',
      'script',
      'script',
      '/head',
      'body',
      'p',
      '/p',
      'textarea',
      'mariner-island',
      'script',
      'div',
      'span',
      '/span',
      'br',
      'img',
      '/div',
      '/mariner-island',
      'template',
      'mariner-island',
      '/mariner-island',
      '/template',
      'mariner-island',
      '/mariner-island',
      'script',
      'input',
      '/body',
      '/html',
    ])
    const island = whole.find((token) => token.type === 'start' && attributeOf(token, 'name') === 'shop')!
    expect(island.type).toBe('start')
    if (island.type !== 'start') return
    expect(attributeOf(island, 'props')).toBe('{"name":"Bob & Al","n":1,\'q\':2}')
    expect(attributeOf(island, 'id')).toBe('one')
    expect(attributeOf(island, 'ssr')).toBe('')
    expect(island.attributes.get('ssr')?.value).toBeNull()
    // Offsets are the page's: the tag's text, an attribute's text
    expect(PAGE.slice(island.start, island.end)).toMatch(/^<mariner-island ssr name="shop".*id=one>$/)
    const id = island.attributes.get('id')!
    expect(PAGE.slice(id.start, id.end)).toBe('id=one')
    expect(PAGE[island.close]).toBe('>')

    const body = whole.find((token) => token.type === 'start' && token.name === 'body')
    expect(body?.type === 'start' && attributeOf(body, 'class')).toBe('page')
    const cargo = whole.find((token) => token.type === 'start' && attributeOf(token, 'data-app') === 'shop')
    expect(cargo?.type === 'start' && cargo.text).toBe('{"a":"\\u003c/script>"}')
    const script = whole.find(
      (token) => token.type === 'start' && token.name === 'script' && token.text?.includes('write'),
    )
    expect(script?.type === 'start' && script.text).toBe(
      "if (a < b && c > d) document.write('</div><mariner-island ssr>')",
    )
    const input = whole.find((token) => token.type === 'start' && token.name === 'input')
    expect(input?.type === 'start' && attributeOf(input, 'value')).toBe('"x"')
    // Legacy names decode without `;` (not before `=`), unknown names stay as written
    expect(input?.type === 'start' && attributeOf(input, 'data-legacy')).toBe('a&ampb & c &amp=d &hellip; \u00a0e')
    const br = whole.find((token) => token.type === 'start' && token.name === 'br')
    expect(br?.type === 'start' && br.selfClosing).toBe(true)
  })

  it('gives the same tokens however the page is cut: at every offset, and one character at a time', () => {
    const expected = describeTokens(whole)
    for (let cut = 0; cut <= PAGE.length; cut++) {
      const scanner = createHtmlScanner()
      const first = scanner.write(PAGE.slice(0, cut))
      // Nothing before `safe` is cut: every token starting before it ends before it
      const safe = scanner.safe
      expect(safe, `cut ${cut}`).toBeLessThanOrEqual(cut)
      for (const token of whole) {
        if (token.start < safe) {
          const end = token.type === 'start' ? (token.elementEnd ?? token.end) : token.end
          expect(end, `cut ${cut}: ${token.name}@${token.start}`).toBeLessThanOrEqual(safe)
        }
      }
      const tokens = [...first, ...scanner.write(PAGE.slice(cut)), ...scanner.end()]
      expect(describeTokens(tokens), `cut at ${cut}`).toEqual(expected)
    }
    const scanner = createHtmlScanner()
    const tokens: HtmlToken[] = []
    for (const char of PAGE) tokens.push(...scanner.write(char))
    tokens.push(...scanner.end())
    expect(describeTokens(tokens)).toEqual(expected)
  })

  it('reads a page that ends early as a browser does', () => {
    // A comment, a raw text element, a bogus comment: to the end
    expect(htmlTokens('<p><!-- open <div>')).toHaveLength(1)
    const [script] = htmlTokens('<script>a < b </scr')
    expect(script?.type === 'start' && [script.contentEnd, script.elementEnd, script.text]).toEqual([
      19,
      19,
      'a < b </scr',
    ])
    // `</script` at the very end: the text ends there
    const [cut] = htmlTokens('<script>x</script')
    expect(cut?.type === 'start' && [cut.contentEnd, cut.elementEnd]).toEqual([9, 17])
    // A tag the page ends in is no tag (nor anything after it)
    expect(htmlTokens('<p>a<div class="x').map((token) => token.name)).toEqual(['p'])
    expect(htmlTokens('<p>a</div').map((token) => token.name)).toEqual(['p'])
    expect(htmlTokens('a <')).toEqual([])
  })

  it('stops at plaintext: the rest is text', () => {
    expect(htmlTokens('<plaintext><p>no</p>').map((token) => token.name)).toEqual(['plaintext'])
    const scanner = createHtmlScanner()
    expect(scanner.write('<plaintext><p').map((token) => token.name)).toEqual(['plaintext'])
    expect(scanner.write('>x</p>')).toEqual([])
    expect(scanner.safe).toBe(19)
  })

  it('finds raw text end tags in any case, with attributes or a slash, across chunks', () => {
    const page = '<SCRIPT>let s = "</scriptx>"</ScRiPt data-x="a>b"><p>'
    const expected = describeTokens(htmlTokens(page))
    expect(expected).toHaveLength(2)
    for (let cut = 0; cut <= page.length; cut++) {
      const scanner = createHtmlScanner()
      expect(
        describeTokens([...scanner.write(page.slice(0, cut)), ...scanner.write(page.slice(cut)), ...scanner.end()]),
      ).toEqual(expected)
    }
  })

  it('throws when written after the end', () => {
    const scanner = createHtmlScanner()
    scanner.end()
    expect(() => scanner.write('<p>')).toThrow('the page has ended')
  })
})

describe('decodeAttribute', () => {
  it('decodes numeric references (C1 as windows-1252, invalid ones as U+FFFD) and the named ones templates write', () => {
    expect(decodeAttribute('&#60;&#x3C;&#X3c&#128;&#0;&#xD800;&#1114112;')).toBe('<<<€\ufffd\ufffd\ufffd')
    expect(decodeAttribute('&lt;&gt;&quot;&apos;&amp;&AMP;&nbsp;')).toBe('<>"\'&&\u00a0')
    expect(decodeAttribute('&copy; &unknown; plain')).toBe('&copy; &unknown; plain')
    expect(decodeAttribute('no references')).toBe('no references')
  })
})
