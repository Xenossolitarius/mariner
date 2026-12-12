import { createElement, Fragment } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { cssLink, embeddedCargo, embeddedState } from '../server/render/page'
import { islandElements, runtimeElement, STYLE_PRECEDENCE } from './elements'
import { headTags } from './head'
import { clientView } from './views'

const markup = (elements: ReturnType<typeof islandElements>) =>
  renderToStaticMarkup(createElement(Fragment, null, ...elements))

describe('headTags', () => {
  it('reads a head part back into its elements: attributes decoded, a script’s JSON as written', () => {
    const head = [
      cssLink('shop', 'https://cdn.test/mfe/shop/style-a.css?v=1&x=2', 'n0nce'),
      embeddedCargo('shop', { text: '</script> & "quotes"', line: '\u2028' }, 'n0nce'),
      embeddedState('shop', { cart: [1] }, [['user']]),
    ].join('\n')
    const tags = headTags(head)
    expect(tags.map((tag) => tag.tag)).toEqual(['link', 'script', 'script'])
    expect(tags[0]).toEqual({
      tag: 'link',
      attributes: {
        rel: 'stylesheet',
        href: 'https://cdn.test/mfe/shop/style-a.css?v=1&x=2',
        'data-mariner-css': 'shop',
        nonce: 'n0nce',
      },
    })
    expect(tags[1]!.attributes).toEqual({
      type: 'application/json',
      'data-mariner': 'cargo',
      'data-app': 'shop',
      nonce: 'n0nce',
    })
    // The JSON as the service wrote it: its `<` and line separators escaped, so it is the same text again
    expect(JSON.parse(tags[1]!.text!)).toEqual({ text: '</script> & "quotes"', line: '\u2028' })
    expect(tags[1]!.text).not.toContain('</script>')
    expect(JSON.parse(tags[2]!.text!)).toEqual({ state: { cart: [1] }, seen: [['user']] })
  })

  it('keeps what an element holds as its text, a title’s and a style’s too, and nothing for an empty part', () => {
    expect(headTags('')).toEqual([])
    expect(
      headTags('<title>Tides &amp; more</title><style>a>b{color:red}</style><div class="x"><div><b>a</b></div></div>'),
    ).toEqual([
      { tag: 'title', attributes: {}, text: 'Tides & more' },
      { tag: 'style', attributes: {}, text: 'a>b{color:red}' },
      { tag: 'div', attributes: { class: 'x' }, text: '<div><b>a</b></div>' },
    ])
    expect(headTags('<meta name="x" content="y"><link rel="preload" href="/a" as="font" crossorigin>')).toEqual([
      { tag: 'meta', attributes: { name: 'x', content: 'y' } },
      { tag: 'link', attributes: { rel: 'preload', href: '/a', as: 'font', crossorigin: '' } },
    ])
  })
})

describe('islandElements', () => {
  it('writes the island with its server HTML React never hydrates, its head before it', () => {
    const view = {
      ...clientView({ name: 'shop', id: 'one', props: { name: 'Ada <A>' }, loading: 'visible', className: 'wide' }),
      attributes: { loading: 'visible', class: 'wide', src: 'https://cdn.test/shop/navigator-a.js', ssr: '' },
      html: '<p class="shop">Ada</p>',
      head: headTags(
        cssLink('shop', 'https://cdn.test/shop/style-a.css', 'n0nce') + embeddedCargo('shop', { a: 1 }, 'n0nce'),
      ),
    }
    const elements = islandElements(view)
    expect(elements).toHaveLength(3)
    // React keeps the precedence (it hoists the link into <head> in a document), the JSON script loses its nonce
    expect(elements[0]!.props).toMatchObject({ rel: 'stylesheet', precedence: STYLE_PRECEDENCE, nonce: 'n0nce' })
    expect(elements[1]!.props).not.toHaveProperty('nonce')
    expect(elements[2]!.props).toMatchObject({ suppressHydrationWarning: true, className: 'wide' })
    const html = markup(elements)
    expect(html).toContain('<script type="application/json" data-mariner="cargo" data-app="shop">{"a":1}</script>')
    expect(html).toContain(
      '<mariner-island id="one" name="shop" props="{&quot;name&quot;:&quot;Ada &lt;A&gt;&quot;}" loading="visible" class="wide" src="https://cdn.test/shop/navigator-a.js" ssr=""><p class="shop">Ada</p></mariner-island>',
    )
    // Another render of it is another element: React never writes new HTML into a running app
    const again = islandElements({ ...view, html: '<p class="shop">Bea</p>' })
    expect(again[2]!.key).not.toBe(elements[2]!.key)
    expect(islandElements(view)[2]!.key).toBe(elements[2]!.key)
  })

  it('writes a client-only island with its fallback as text, and the runtime’s script', () => {
    expect(markup(islandElements(clientView({ name: 'shop', fallback: '<loading>', timeout: 500 })))).toBe(
      '<mariner-island name="shop" timeout="500">&lt;loading&gt;</mariner-island>',
    )
    expect(renderToStaticMarkup(runtimeElement('https://cdn.test/mfe/mariner-island.js', 'n0nce'))).toBe(
      '<script type="module" async="" src="https://cdn.test/mfe/mariner-island.js" nonce="n0nce"></script>',
    )
  })
})
