// @vitest-environment jsdom
import vm from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CSP_NONCE_META,
  CSS_INJECTION,
  injectCssCode,
  NONCE_EXPRESSION,
  trustedScriptLines,
  TRUSTED_TYPES_POLICY,
} from './csp'

afterEach(() => {
  document.head.replaceChildren()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

/** Runs code as the page would: its `document` and `console` are jsdom's (and `window`, when given) */
const run = (code: string, window?: object): unknown =>
  vm.runInNewContext(code, { document, console, ...(window && { window }) })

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
  it('comes from <meta property="csp-nonce" nonce>, else window.__MARINER__.nonce, else the running script, else the first script with one', () => {
    const page = { __MARINER__: { nonce: '' } }
    const read = () => run(NONCE_EXPRESSION, page)
    expect(read()).toBe('')

    const script = document.createElement('script')
    script.setAttribute('nonce', 'from-script')
    document.body.append(script)
    expect(read()).toBe('from-script')

    // The running classic script (document.currentScript)
    const current = document.createElement('script')
    current.nonce = 'from-current'
    vi.spyOn(document, 'currentScript', 'get').mockReturnValue(current)
    expect(read()).toBe('from-current')

    // What the page set: no meta tag, and its scripts' nonces hidden (a module loaded the code)
    page.__MARINER__.nonce = 'from-page'
    expect(read()).toBe('from-page')
    // Outside a window (a worker, a test) it is not read
    expect(run(NONCE_EXPRESSION)).toBe('from-current')

    metaNonce('from-meta')
    expect(document.querySelector(CSP_NONCE_META)).not.toBeNull()
    expect(read()).toBe('from-meta')
  })
})

describe('trustedScript', () => {
  const trusted = (window: object) =>
    run(
      `(function () {\n${trustedScriptLines().join('\n')}\n  return [trustedScript('a'), trustedScript('b')]\n})()`,
      window,
    )

  it('creates the "mariner" policy once, and passes the text through it', () => {
    const createPolicy = vi.fn((_name: string, rules: { createScript: (text: string) => string }) => ({
      createScript: (text: string) => ({ trusted: rules.createScript(text) }),
    }))
    expect(trusted({ trustedTypes: { createPolicy } })).toEqual([{ trusted: 'a' }, { trusted: 'b' }])
    expect(createPolicy).toHaveBeenCalledOnce()
    expect(createPolicy.mock.calls[0][0]).toBe(TRUSTED_TYPES_POLICY)
  })

  it('without Trusted Types, the text; a policy the page does not allow is said once, and the text goes', () => {
    expect(trusted({})).toEqual(['a', 'b'])
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const createPolicy = vi.fn(() => {
      throw new TypeError('disallowed')
    })
    expect(trusted({ trustedTypes: { createPolicy } })).toEqual(['a', 'b'])
    expect(createPolicy).toHaveBeenCalledOnce()
    expect(warn).toHaveBeenCalledOnce()
    expect(warn.mock.calls[0][0]).toBe(
      'Mariner: no Trusted Types policy "mariner" (allow it with trusted-types mariner):',
    )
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

  it("adds nothing on a page that links an ssr app's CSS file (data-mariner-css), any of the apps given", () => {
    const linked = (apps: string[]) => run(injectCssCode(JSON.stringify('p{}'), {}, apps))
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    link.setAttribute('data-mariner-css', 'app3')
    document.head.append(link)
    linked(['app1'])
    expect(document.head.querySelectorAll('style')).toHaveLength(1)
    linked(['app1', 'app3'])
    expect(document.head.querySelectorAll('style')).toHaveLength(1)
    // Without the apps, the code is as every other app's
    expect(injectCssCode('"p{}"', {}, [])).toBe(injectCssCode('"p{}"', {}))
    expect(injectCssCode('"p{}"', {})).not.toContain('data-mariner-css')
  })

  it('is what the builds give vite-plugin-css-injected-by-js', () => {
    expect(CSS_INJECTION).toEqual({ injectCode: injectCssCode })
  })
})
