import { describe, it, expect, afterEach, vi } from 'vitest'
import { onBun, onDeno, onNode, runtimeName } from './runtime'

afterEach(() => vi.unstubAllGlobals())

describe('the runtime', () => {
  it('is Node here', () => {
    vi.stubGlobal('navigator', { userAgent: 'Node.js/26' })
    expect([onNode(), onBun(), onDeno()]).toEqual([true, false, false])
  })

  it('is told apart by its own global and its user agent: Bun and Deno say a Node version too', () => {
    vi.stubGlobal('navigator', { userAgent: 'Bun/1.4.5' })
    vi.stubGlobal('Bun', {})
    expect([onNode(), onBun(), onDeno()]).toEqual([false, true, false])
    vi.unstubAllGlobals()
    vi.stubGlobal('navigator', { userAgent: 'Deno/2.9.9' })
    vi.stubGlobal('Deno', {})
    expect([onNode(), onBun(), onDeno()]).toEqual([false, false, true])
    vi.unstubAllGlobals()
    vi.stubGlobal('navigator', undefined)
    expect(onNode()).toBe(false)
  })

  it('has a name and a version for a message', () => {
    expect(runtimeName({ node: '24.11.0' })).toBe('Node 24.11.0')
    expect(runtimeName({ node: '26.0.0', bun: '1.4.5' })).toBe('Bun 1.4.5')
    expect(runtimeName({ node: '26.0.0', deno: '2.9.9' })).toBe('Deno 2.9.9')
  })
})
