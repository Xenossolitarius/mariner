// @vitest-environment jsdom
import vm from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CSP_NONCE_META, CSS_INJECTION, injectCssCode, NONCE_EXPRESSION } from './csp'

afterEach(() => {
  document.head.replaceChildren()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

/** Runs code as the page would: its `document` and `console` are jsdom's */
const run = (code: string): unknown => vm.runInNewContext(code, { document, console })

/** Runs the injection code as a chunk would */
const inject = (css: string, attributes?: Record<string, string | (() => string)>) =>
  run(injectCssCode(JSON.stringify(css), { attributes }))

const metaNonce = (nonce: string) => {
  const meta = document.createElement('meta')
  meta.setAttribute('property', 'csp-nonce')
  meta.setAttribute('nonce', nonce)
  document.head.append(meta)
}

describe('the page nonce', () => {
  it('comes from <meta property="csp-nonce" nonce>, else the running script, else the first script with one', () => {
    const read = () => run(NONCE_EXPRESSION)
    expect(read()).toBe('')

    const script = document.createElement('script')
    script.setAttribute('nonce', 'from-script')
    document.body.append(script)
    expect(read()).toBe('from-script')

    metaNonce('from-meta')
    expect(document.querySelector(CSP_NONCE_META)).not.toBeNull()
    expect(read()).toBe('from-meta')
  })
})

describe('injectCssCode', () => {
  it("adds the CSS in a <style> with the page's nonce", () => {
    metaNonce('abc123')
    inject('.app { color: red }')

    const style = document.head.querySelector('style')!
    expect(style.textContent).toBe('.app { color: red }')
    expect(style.getAttribute('nonce')).toBe('abc123')
  })

  it('without a nonce, a <style> without one; the attributes the plugin is given', () => {
    inject('p{}', { 'data-app': 'app1', id: () => 'styles' })

    const style = document.head.querySelector('style')!
    expect(style.hasAttribute('nonce')).toBe(false)
    expect(style.getAttribute('data-app')).toBe('app1')
    expect(style.id).toBe('styles')
  })

  it('never throws: an error is logged', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(document.head, 'appendChild').mockImplementation(() => {
      throw new Error('no head')
    })
    expect(() => inject('p{}')).not.toThrow()
    expect(errors).toHaveBeenCalledWith('[mariner] the CSS was not added', expect.any(Error))
  })

  it('is what the builds give vite-plugin-css-injected-by-js', () => {
    expect(CSS_INJECTION).toEqual({ injectCode: injectCssCode })
  })
})
