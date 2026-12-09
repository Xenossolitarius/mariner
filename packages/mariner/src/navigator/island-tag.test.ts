// @vitest-environment jsdom
import { describe, it, expect, expectTypeOf } from 'vitest'
import { islandHtml } from './island-html'
import { islandAttributes, type IslandTagOptions } from './island-tag'

declare global {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- merged, as the generated types do
  interface MarinerIslands {
    'tag-typed': { currency: 'EUR' | 'USD' }
  }
}

describe('islandAttributes', () => {
  it('gives the attributes as strings, props as their JSON, and leaves out what is not given', () => {
    expect(
      islandAttributes({ name: 'cart', props: { n: 1 }, loading: 'visible', timeout: 3000, id: 'c1', fallback: 'x' }),
    ).toEqual({ id: 'c1', name: 'cart', loading: 'visible', timeout: '3000', props: '{"n":1}' })
    expect(islandAttributes({ src: '/cart/navigator.js' })).toEqual({ src: '/cart/navigator.js' })
  })
})

describe('islandHtml', () => {
  it('writes the island with its attributes and fallback escaped, as a browser reads them back', () => {
    const props = { title: `"quoted" 'single' <b>&amp;  ` }
    const html = islandHtml({ name: 'cart', props, id: 'a"b', fallback: '<loading> & "more"' })
    expect(html).toBe(
      '<mariner-island id="a&quot;b" name="cart" ' +
        'props="{&quot;title&quot;:&quot;\\&quot;quoted\\&quot; &#39;single&#39; &lt;b&gt;&amp;amp;  &quot;}">' +
        '&lt;loading&gt; &amp; &quot;more&quot;</mariner-island>',
    )
    const host = document.createElement('div')
    host.innerHTML = html
    const island = host.firstElementChild!
    expect(island.localName).toBe('mariner-island')
    expect(JSON.parse(island.getAttribute('props')!)).toEqual(props)
    expect(island.id).toBe('a"b')
    expect(island.textContent).toBe('<loading> & "more"')
  })

  it('writes an empty island without a fallback', () => {
    expect(islandHtml({ name: 'cart' })).toBe('<mariner-island name="cart"></mariner-island>')
  })

  it('types the props by the MarinerIslands map for a name it has', () => {
    expectTypeOf<IslandTagOptions<'tag-typed'>['props']>().toEqualTypeOf<{ currency: 'EUR' | 'USD' } | undefined>()
    expectTypeOf<IslandTagOptions<'not-typed'>['props']>().toEqualTypeOf<Record<string, unknown> | undefined>()
    islandHtml({ name: 'tag-typed', props: { currency: 'EUR' } })
    // @ts-expect-error -- not one of the app's currencies
    islandHtml({ name: 'tag-typed', props: { currency: 'GBP' } })
  })
})
