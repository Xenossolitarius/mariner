// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { escapeHtml } from './escape'
import * as entry from './index'

describe('escapeHtml', () => {
  it('escapes the five characters HTML gives a meaning to, in content and quoted attributes', () => {
    expect(escapeHtml(`<a href="x" title='y'>Tom & Jerry</a>`)).toBe(
      '&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;Tom &amp; Jerry&lt;/a&gt;',
    )
  })

  it('leaves other text as it is, references already escaped escaped again', () => {
    expect(escapeHtml('Ahoy, ⚓ — 42')).toBe('Ahoy, ⚓ — 42')
    expect(escapeHtml('&amp;')).toBe('&amp;amp;')
    expect(escapeHtml('')).toBe('')
  })

  it('takes any value: null and undefined are empty, the rest String()', () => {
    expect(escapeHtml(null)).toBe('')
    expect(escapeHtml(undefined)).toBe('')
    expect(escapeHtml(0)).toBe('0')
    expect(escapeHtml(false)).toBe('false')
    expect(escapeHtml(12n)).toBe('12')
    expect(escapeHtml({ toString: () => '<b>' })).toBe('&lt;b&gt;')
  })

  it('parses back to the text it was given', () => {
    const text = `<script>alert("x" & 'y')</script>`
    const element = document.createElement('p')
    element.innerHTML = escapeHtml(text)
    expect(element.textContent).toBe(text)
    expect(element.children).toHaveLength(0)
    const holder = document.createElement('div')
    holder.innerHTML = `<p title="${escapeHtml(text)}"></p>`
    expect(holder.firstElementChild?.getAttribute('title')).toBe(text)
  })

  it('is exported by mariner-fe/navigator', () => {
    expect(entry.escapeHtml).toBe(escapeHtml)
  })
})
