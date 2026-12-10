import { describe, expect, it } from 'vitest'
import { attributeOf, htmlTokens, scriptText } from './html'
import { applyEdits, createPageReader, type Edit, islandInput, removeSsr, replaceContent, setAttributes } from './page'

const read = (html: string | Uint8Array) => {
  const page = createPageReader()
  for (const token of htmlTokens(html)) page.read(token)
  return page
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()
/** The edits applied to a page given as text, read back as text */
const edited = (html: string, edits: Edit[]) => decoder.decode(applyEdits(encoder.encode(html), edits))

const PAGE = `<html><head><title>t</title>
<script type="application/json" data-mariner="cargo" data-app="shop">{"n":1}</script>
<script type="application/json" data-mariner="cargo" data-app="shop">{"n":2}</script>
</head><body class="b">
<mariner-island ssr name=" shop " id="a">
  <div><script type="application/json">{"nested":true}</script></div>
  <script type="application/json" data-mariner="cargo" data-app="inner">{}</script>
  <script type="APPLICATION/JSON" data-mariner="props">{"name":"child"}</script>
  <mariner-island name="inner"><p>inner fallback</p></mariner-island>
  <p>fallback</p>
</mariner-island>
<template><mariner-island ssr name="templated"></mariner-island><p id="hidden"></p></template>
<mariner-island ssr name="cart" props-from="cart-props"></mariner-island>
<mariner-island ssr name="broken" props="[1]"></mariner-island>
<mariner-island ssr></mariner-island>
<script type="application/json" id="cart-props">{"items":[1]}</script>
</body></html>`

describe('createPageReader', () => {
  const page = read(PAGE)

  it("finds the islands (not inside a template, an island's own islands its content), their props script, the ids", () => {
    expect(page.islands.map((island) => attributeOf(island.tag, 'name'))).toEqual([
      ' shop ',
      'cart',
      'broken',
      undefined,
    ])
    const [shop] = page.islands
    expect(scriptText(shop!.script!)).toBe('{"name":"child"}')
    expect(PAGE.slice(shop!.contentEnd, shop!.end)).toBe('</mariner-island>')
    expect(PAGE.slice(shop!.tag.end, shop!.contentEnd)).toContain('<p>fallback</p>')
    expect([...page.ids.keys()]).toEqual(['a', 'cart-props'])
    expect(PAGE.slice(page.headEnd!, page.headEnd! + 7)).toBe('</head>')
    expect(PAGE.slice(page.bodyStart! - 16, page.bodyStart!)).toBe('<body class="b">')
    // The first cargo script of each app outside the islands, as written
    expect([...page.cargo]).toEqual([['shop', '{"n":1}']])
  })

  it("gives each island's input: its name trimmed, its props, its id; why one cannot be sent", () => {
    const [shop, cart, broken, nameless] = page.islands
    expect(islandInput(shop!)).toEqual({ app: 'shop', props: { name: 'child' }, id: 'a' })
    expect(islandInput(cart!, page.ids)).toEqual({ app: 'cart', props: { items: [1] } })
    expect(() => islandInput(cart!)).toThrow('props-from is read in buffered mode only')
    expect(() => islandInput(broken!)).toThrow('the props attribute is not a JSON object')
    expect(() => islandInput(nameless!)).toThrow('it has no name')
    const missing = read('<mariner-island name="x" props-from="nope"></mariner-island>')
    expect(() => islandInput(missing.islands[0]!, missing.ids)).toThrow(
      'props-from: no <script type="application/json"> with id "nope"',
    )
    const bad = read('<mariner-island name="x"><script type="application/json">{nope</script></mariner-island>')
    expect(() => islandInput(bad.islands[0]!)).toThrow(/its JSON script is not JSON/)
    expect(islandInput(read('<mariner-island name="x"></mariner-island>').islands[0]!)).toEqual({ app: 'x' })
  })

  it('reads islands as their tokens come', () => {
    const reader = createPageReader()
    const events = htmlTokens('<p><mariner-island ssr name="a"><b></b></mariner-island></p>').map((token) =>
      reader.read(token),
    )
    expect(events.filter(Boolean).map((event) => (event!.opened ? 'opened' : 'closed'))).toEqual(['opened', 'closed'])
  })

  it('says where each </body> starts, not one inside an island or a template', () => {
    const reader = createPageReader()
    const page =
      '<body><mariner-island name="a"></body></mariner-island><template></body></template><p></p></body></body>'
    const ends = htmlTokens(page)
      .map((token) => reader.read(token)?.bodyEnd)
      .filter((at) => at !== undefined)
    expect(ends).toEqual([page.indexOf('<p></p>') + 7, page.lastIndexOf('</body>')])
  })
})

describe('edits', () => {
  const html = '<mariner-island ssr name="a" src="old.js"><script type="application/json">{}</script>x</mariner-island>'
  const bytes = encoder.encode(html)
  const [island] = read(html).islands

  it("sets the answer's attributes (in place, else before >) and drops ssr unless it is given", () => {
    const edits: Edit[] = []
    setAttributes(edits, island!.tag, { src: '/m/a/navigator-1.js?x=1&y="2"', 'data-new': '' }, bytes)
    expect(edited(html, edits)).toBe(
      '<mariner-island name="a" src="/m/a/navigator-1.js?x=1&#38;y=&#34;2&#34;" data-new><script type="application/json">{}</script>x</mariner-island>',
    )
    const kept: Edit[] = []
    setAttributes(kept, island!.tag, { ssr: '', 'bad name': 'x', 'a"b': 'y' }, bytes)
    expect(edited(html, kept)).toBe(html)
  })

  it('replaces the content keeping the props script; applies a range of the page from an offset', () => {
    const edits: Edit[] = []
    replaceContent(edits, island!, '<p>server</p>')
    removeSsr(edits, island!.tag, bytes)
    const out = edited(html, edits)
    expect(out).toBe(
      '<mariner-island name="a" src="old.js"><script type="application/json">{}</script><p>server</p></mariner-island>',
    )
    // Without a props script, all of the content
    const bare = '<mariner-island ssr name="b"> <p>fallback</p> </mariner-island>'
    const plain: Edit[] = []
    replaceContent(plain, read(bare).islands[0]!, '<p>server</p>')
    expect(edited(bare, plain)).toBe('<mariner-island ssr name="b"><p>server</p></mariner-island>')
    // The same from bytes that start at offset 10 of a longer page
    const page = encoder.encode('0123456789' + html + 'tail')
    const shifted = edits.map((edit) => ({ ...edit, start: edit.start + 10, end: edit.end + 10 }))
    expect(decoder.decode(applyEdits(page.subarray(10), shifted, 10, 10 + bytes.length, 10))).toBe(out)
  })

  it('edits bytes that are no UTF-8 as they came, and writes its text as UTF-8', () => {
    // windows-1252: é is 0xE9 in the fallback, and in a value
    const page = Uint8Array.from([
      ...encoder.encode('<mariner-island ssr name="a" title="caf'),
      0xe9,
      ...encoder.encode('"><p>'),
      0xe9,
      ...encoder.encode('</p></mariner-island><p>'),
      0xe9,
      ...encoder.encode('</p>'),
    ])
    const [only] = read(page).islands
    const edits: Edit[] = []
    setAttributes(edits, only!.tag, { src: '/a/navigator.js' }, page)
    const out = applyEdits(page, edits)
    // Every byte of the page as it was: the attribute written in is UTF-8, ssr gone
    const expected = Uint8Array.from([
      ...encoder.encode('<mariner-island name="a" title="caf'),
      0xe9,
      ...encoder.encode('" src="/a/navigator.js"><p>'),
      0xe9,
      ...encoder.encode('</p></mariner-island><p>'),
      0xe9,
      ...encoder.encode('</p>'),
    ])
    expect([...out]).toEqual([...expected])
    const written: Edit[] = [{ start: only!.tag.end, end: only!.contentEnd, text: '<p>é ☕</p>' }]
    const utf8 = encoder.encode('<p>é ☕</p>')
    expect([...applyEdits(page, written).subarray(only!.tag.end, only!.tag.end + utf8.length + 1)]).toEqual([
      ...utf8,
      0x3c,
    ])
  })
})
