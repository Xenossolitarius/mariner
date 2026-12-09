import { describe, expect, it } from 'vitest'
import type { RenderedApp } from './call'
import { embeddedCargo, embeddedState, inOrderMarkup, lighthouseParts, modulePreload, streamedMarkup } from './page'

describe("a page view's Lighthouse in the page (server rendering, experimental)", () => {
  it("embeds an app's state as JSON that never ends the script: its writes, what it saw, the nonce", () => {
    expect(embeddedState('shop', { cart: ['</script>'] }, [['theme'], ['other', 1]], 'n"1')).toBe(
      '<script type="application/json" data-mariner="lighthouse" data-app="shop" nonce="n&#34;1">{"state":{"cart":["\\u003c/script>"]},"seen":[["theme"],["other",1]]}</script>',
    )
    expect(embeddedState('a"b', {}, [['x']])).toBe(
      '<script type="application/json" data-mariner="lighthouse" data-app="a&#34;b">{"seen":[["x"]]}</script>',
    )
    expect(embeddedState('shop', {}, [])).toBe('')
  })

  it("gives each app's script in the call's order, then the others, and the state each app carries", () => {
    const parts = lighthouseParts(
      {
        help: { state: { topic: 'returns' }, changed: {}, seen: [] },
        badge: { state: {}, changed: {}, seen: [['cart', []]] },
        shop: { state: { cart: ['a'] }, changed: { cart: ['a'] }, seen: [] },
      },
      ['shop', 'badge'],
    )
    expect(parts.head).toEqual([
      '<script type="application/json" data-mariner="lighthouse" data-app="shop">{"state":{"cart":["a"]}}</script>',
      '<script type="application/json" data-mariner="lighthouse" data-app="badge">{"seen":[["cart",[]]]}</script>',
    ])
    expect(parts.state).toEqual({ shop: { cart: ['a'] }, help: { topic: 'returns' } })
  })
})

describe("a microfrontend's result on a streamed page (server rendering, experimental)", () => {
  it('holds its head part and a template per island (attributes, HTML), then the marker; no id, no template', () => {
    const head = '<link rel="stylesheet" href="/shop/style-1.css" data-mariner-css="shop" nonce="n">'
    expect(
      streamedMarkup({
        app: 'shop',
        head,
        islands: [
          {
            app: 'shop',
            id: 'shop-1',
            html: '<p>1 & 2</p>',
            attributes: { src: '/shop/navigator-1.js?a="b"', ssr: '' },
            ms: 3,
          },
          { app: 'shop', id: 'shop-"2"', attributes: { src: '/shop/navigator-1.js' }, ms: 1, error: 'it threw' },
          { app: 'shop', attributes: {}, ms: 0 },
        ],
      }),
    ).toBe(
      `<template data-mariner-result="shop">${head}` +
        '<template data-mariner-island="shop-1" src="/shop/navigator-1.js?a=&#34;b&#34;" ssr><p>1 & 2</p></template>' +
        '<template data-mariner-island="shop-&#34;2&#34;" src="/shop/navigator-1.js"></template>' +
        '</template><mariner-swap hidden></mariner-swap>',
    )
    expect(streamedMarkup({ app: 'a<b', head: '', islands: [] })).toBe(
      '<template data-mariner-result="a&#60;b"></template><mariner-swap hidden></mariner-swap>',
    )
  })
})

describe('an island of a page streamed in order (server rendering, experimental)', () => {
  const head = '<script type="application/json" data-mariner="cargo" data-app="shop">{"n":1}</script>'
  const part: RenderedApp = {
    app: 'shop',
    head,
    islands: [
      { app: 'shop', id: 'one', html: '<p>one</p>', attributes: { src: '/shop/navigator-1.js', ssr: '' }, ms: 2 },
      { app: 'shop', id: 'two', attributes: { src: '/shop/navigator-1.js' }, ms: 1, error: 'it threw' },
    ],
  }

  it("writes the app's head part before its first island, the island in place with its result, a bare marker after", () => {
    expect(inOrderMarkup(part, { id: 'one', props: { title: 'it\'s "1"' }, fallback: '<p>loading</p>' })).toBe(
      `<template data-mariner-result="shop">${head}</template><mariner-swap hidden></mariner-swap>` +
        '<mariner-island id="one" name="shop" props="{&#34;title&#34;:&#34;it&#39;s \\&#34;1\\&#34;&#34;}" src="/shop/navigator-1.js" ssr><p>one</p></mariner-island>' +
        '<mariner-swap hidden></mariner-swap>',
    )
  })

  it('a failed island: its fallback, no ssr (it mounts); the head left out when asked; other attributes kept', () => {
    expect(
      inOrderMarkup(part, {
        id: 'two',
        fallback: '<p>loading</p>',
        head: false,
        attributes: { class: 'x', src: 'no' },
      }),
    ).toBe(
      '<mariner-island id="two" name="shop" class="x" src="/shop/navigator-1.js"><p>loading</p></mariner-island><mariner-swap hidden></mariner-swap>',
    )
  })

  it('an island the part does not have, or a part with no head: the plain island and the marker', () => {
    expect(inOrderMarkup({ app: 'cart', head: '', islands: [] }, { id: 'c', props: {} })).toBe(
      '<mariner-island id="c" name="cart" props="{}"></mariner-island><mariner-swap hidden></mariner-swap>',
    )
  })
})

describe('embeddedCargo (server rendering, experimental)', () => {
  it("writes an app's cargo as JSON that never ends the script, the name and the nonce escaped", () => {
    expect(embeddedCargo('shop', { note: '</script>\u2028\u2029' }, 'n"1')).toBe(
      '<script type="application/json" data-mariner="cargo" data-app="shop" nonce="n&#34;1">{"note":"\\u003c/script>\\u2028\\u2029"}</script>',
    )
    expect(embeddedCargo('a"b', null)).toBe(
      '<script type="application/json" data-mariner="cargo" data-app="a&#34;b">null</script>',
    )
    expect(embeddedCargo('shop', undefined)).toContain('>null</script>')
    expect(embeddedCargo('shop', 1n)).toContain('>null</script>')
  })
})

describe('modulePreload', () => {
  it('preloads exactly the URL, with the nonce', () => {
    expect(modulePreload('https://cdn.test/shop/navigator-1.js?mariner_cargo=page&a=1', 'n"1')).toBe(
      '<link rel="modulepreload" href="https://cdn.test/shop/navigator-1.js?mariner_cargo=page&#38;a=1" nonce="n&#34;1">',
    )
    expect(modulePreload('/a.js')).toBe('<link rel="modulepreload" href="/a.js">')
  })
})
