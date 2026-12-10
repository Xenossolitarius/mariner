import { describe, expect, it } from 'vitest'
import {
  attributeOf,
  createHtmlScanner,
  decodeAttribute,
  type HtmlStartTag,
  type HtmlToken,
  htmlTokens,
  mentionsTag,
  scriptText,
  tagAttribute,
} from './html'

const encoder = new TextEncoder()
const bytesOf = (text: string) => encoder.encode(text)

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
      : `<${token.name}${token.attributes.map((a) => ` ${a.name}=${JSON.stringify(a.value)}@${a.start}-${a.end}`).join('')}${token.selfClosing ? '/' : ''}>@${token.start}-${token.end}:${token.close}${token.elementEnd === undefined ? '' : `[${token.contentEnd}-${token.elementEnd}${token.content === undefined ? '' : ` ${JSON.stringify(scriptText(token))}`}]`}`,
  )

/** The tokens of a page written in chunks cut at these byte offsets */
const tokensCut = (page: Uint8Array, cuts: number[]) => {
  const scanner = createHtmlScanner()
  const tokens: HtmlToken[] = []
  let at = 0
  for (const cut of [...cuts, page.length]) {
    tokens.push(...scanner.write(page.subarray(at, cut)))
    at = cut
  }
  return [...tokens, ...scanner.end()]
}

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
    expect(tagAttribute(island, 'ssr')?.value).toBeNull()
    // Offsets are the page's (its bytes: an ASCII page's characters): the tag's text, an attribute's text
    expect(PAGE.slice(island.start, island.end)).toMatch(/^<mariner-island ssr name="shop".*id=one>$/)
    const id = tagAttribute(island, 'id')!
    expect(PAGE.slice(id.start, id.end)).toBe('id=one')
    expect(PAGE[island.close]).toBe('>')

    const body = whole.find((token) => token.type === 'start' && token.name === 'body')
    expect(body?.type === 'start' && attributeOf(body, 'class')).toBe('page')
    const cargo = whole.find((token) => token.type === 'start' && attributeOf(token, 'data-app') === 'shop')
    expect(cargo?.type === 'start' && scriptText(cargo)).toBe('{"a":"\\u003c/script>"}')
    const script = whole.find(
      (token) => token.type === 'start' && token.name === 'script' && scriptText(token).includes('write'),
    )
    expect(script?.type === 'start' && scriptText(script)).toBe(
      "if (a < b && c > d) document.write('</div><mariner-island ssr>')",
    )
    const input = whole.find((token) => token.type === 'start' && token.name === 'input')
    expect(input?.type === 'start' && attributeOf(input, 'value')).toBe('"x"')
    // Legacy names decode without `;` (not before `=`), unknown names stay as written
    expect(input?.type === 'start' && attributeOf(input, 'data-legacy')).toBe('a&ampb & c &amp=d &hellip; \u00a0e')
    const br = whole.find((token) => token.type === 'start' && token.name === 'br')
    expect(br?.type === 'start' && br.selfClosing).toBe(true)
  })

  it('gives the same tokens however the page is cut: at every offset, and one byte at a time', () => {
    const expected = describeTokens(whole)
    const page = bytesOf(PAGE)
    for (let cut = 0; cut <= page.length; cut++) {
      const scanner = createHtmlScanner()
      const first = scanner.write(page.subarray(0, cut))
      // Nothing before `safe` is cut: every token starting before it ends before it
      const safe = scanner.safe
      expect(safe, `cut ${cut}`).toBeLessThanOrEqual(cut)
      for (const token of whole) {
        if (token.start < safe) {
          const end = token.type === 'start' ? (token.elementEnd ?? token.end) : token.end
          expect(end, `cut ${cut}: ${token.name}@${token.start}`).toBeLessThanOrEqual(safe)
        }
      }
      const tokens = [...first, ...scanner.write(page.subarray(cut)), ...scanner.end()]
      expect(describeTokens(tokens), `cut at ${cut}`).toEqual(expected)
    }
    const everyByte = Array.from({ length: page.length - 1 }, (_, i) => i + 1)
    expect(describeTokens(tokensCut(page, everyByte))).toEqual(expected)
  })

  it('reads a page that ends early as a browser does', () => {
    // A comment, a raw text element, a bogus comment: to the end
    expect(htmlTokens('<p><!-- open <div>')).toHaveLength(1)
    const [script] = htmlTokens('<script>a < b </scr')
    expect(script?.type === 'start' && [script.contentEnd, script.elementEnd, scriptText(script)]).toEqual([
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
    expect(scanner.write(bytesOf('<plaintext><p')).map((token) => token.name)).toEqual(['plaintext'])
    expect(scanner.write(bytesOf('>x</p>'))).toEqual([])
    expect(scanner.safe).toBe(19)
  })

  it('finds raw text end tags in any case, with attributes or a slash, across chunks', () => {
    const page = bytesOf('<SCRIPT>let s = "</scriptx>"</ScRiPt data-x="a>b"><p>')
    const expected = describeTokens(htmlTokens(page))
    expect(expected).toHaveLength(2)
    for (let cut = 0; cut <= page.length; cut++) expect(describeTokens(tokensCut(page, [cut]))).toEqual(expected)
  })

  it("counts bytes, as PHP's strpos does: offsets past UTF-8 text, values decoded, a sequence cut anywhere", () => {
    const text =
      '<p title="Zoë">日本 😀</p><mariner-island ssr name="ü-app" props=\'{"n":"ñ €"}\' id=ÿ>é</mariner-island><ImgÄ>'
    const page = bytesOf(text)
    const tokens = htmlTokens(page)
    const island = tokens.find((token) => token.name === 'mariner-island' && token.type === 'start')!
    expect(island.type).toBe('start')
    if (island.type !== 'start') return
    // The `<` of the island is after 31 bytes (24 UTF-16 code units)
    expect(island.start).toBe(Buffer.byteLength(text.slice(0, text.indexOf('<mariner-island'))))
    expect([island.start, text.indexOf('<mariner-island')]).toEqual([31, 24])
    expect(new TextDecoder().decode(page.subarray(island.start, island.end))).toBe(
      '<mariner-island ssr name="ü-app" props=\'{"n":"ñ €"}\' id=ÿ>',
    )
    expect([attributeOf(island, 'name'), attributeOf(island, 'props'), attributeOf(island, 'id')]).toEqual([
      'ü-app',
      '{"n":"ñ €"}',
      'ÿ',
    ])
    const p = tokens[0]!
    expect(p.type === 'start' && attributeOf(p, 'title')).toBe('Zoë')
    // Names are lower case as ASCII only: Ä stays as it is
    expect(tokens.at(-1)?.name).toBe('imgÄ')
    const expected = describeTokens(tokens)
    for (let cut = 0; cut <= page.length; cut++) expect(describeTokens(tokensCut(page, [cut]))).toEqual(expected)
  })

  it('reads bytes that are no UTF-8 as they are: a value with one has U+FFFD in its place', () => {
    // windows-1252: é is 0xE9
    const page = Uint8Array.from([...bytesOf('<p title="caf'), 0xe9, ...bytesOf('"><b>'), 0xe9, ...bytesOf('</b>')])
    const tokens = htmlTokens(page)
    expect(tokens.map((token) => `${token.type}:${token.name}@${token.start}-${token.end}`)).toEqual([
      'start:p@0-16',
      'start:b@16-19',
      'end:b@20-24',
    ])
    expect(tokens[0]?.type === 'start' && attributeOf(tokens[0], 'title')).toBe('caf\ufffd')
  })

  it("reads a script's text across many chunks, and keeps what it gave as it was", () => {
    const json = JSON.stringify({ list: Array.from({ length: 5000 }, (_, i) => `item ${i} </scrip`) })
    const page = bytesOf(`<p a=1><script type="application/json">${json}</script><p b=2>`)
    // 1000-byte chunks: the script goes on through about 90 of them
    const cuts = Array.from({ length: Math.floor(page.length / 1000) }, (_, i) => (i + 1) * 1000)
    const tokens = tokensCut(page, cuts)
    expect(tokens.map((token) => token.name)).toEqual(['p', 'script', 'p'])
    const script = tokens[1]!
    expect(script.type === 'start' && scriptText(script)).toBe(json)
    expect(tokens[2]?.type === 'start' && attributeOf(tokens[2], 'b')).toBe('2')
    expect(tokens[0]?.type === 'start' && attributeOf(tokens[0], 'a')).toBe('1')
  })

  it('finds what it looks for past long stretches, at every alignment of the bytes and of what it finds', () => {
    // Text, a quoted value, a comment and a script's text long enough to be searched four bytes at a time
    for (let offset = 0; offset < 4; offset++) {
      for (let pad = 0; pad < 40; pad++) {
        const text = 'x'.repeat(pad)
        const long = 'y'.repeat(17 + pad)
        const page =
          `${long}<p title="${long}">${text}<!--${long}- -->${long}<script>${long}</x>${text}</script>` +
          `${long}<!${long}>${long}<b>`
        const holder = new Uint8Array(page.length + offset)
        holder.set(bytesOf(page), offset)
        // A view that ends where its buffer does, at any offset in it
        const tokens = htmlTokens(holder.subarray(offset))
        const p = page.indexOf('<p')
        const script = page.indexOf('<script>')
        expect(tokens.map((token) => `${token.type}:${token.name}@${token.start}`)).toEqual([
          `start:p@${p}`,
          `start:script@${script}`,
          `start:b@${page.indexOf('<b>')}`,
        ])
        const [first, second] = tokens as [HtmlStartTag, HtmlStartTag]
        expect(first.end).toBe(page.indexOf('>', p) + 1)
        expect(attributeOf(first, 'title')).toBe(long)
        expect(scriptText(second)).toBe(`${long}</x>${text}`)
        expect(second.elementEnd).toBe(page.indexOf('</script>') + '</script>'.length)
        expect(mentionsTag(holder.subarray(offset), 'b')).toBe(true)
        expect(mentionsTag(holder.subarray(offset, offset + page.length - 3), 'b')).toBe(false)
      }
    }
  })

  it('throws when written after the end', () => {
    const scanner = createHtmlScanner()
    scanner.end()
    expect(() => scanner.write(bytesOf('<p>'))).toThrow('the page has ended')
  })
})

describe('mentionsTag', () => {
  it('finds `<` and the name in any case', () => {
    expect(mentionsTag(bytesOf('<p>x</p><MARINER-Island ssr>'), 'mariner-island')).toBe(true)
    expect(mentionsTag(bytesOf('<mariner-island'), 'mariner-island')).toBe(true)
    expect(mentionsTag(bytesOf('<mariner-islan'), 'mariner-island')).toBe(false)
    expect(mentionsTag(bytesOf('mariner-island <p>'), 'mariner-island')).toBe(false)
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
