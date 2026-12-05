import { describe, it, expect } from 'vitest'
import { normalizeRootBase } from './options'

describe('normalizeRootBase', () => {
  it('drops the slashes around the base path, which URLs and dist paths add themselves', () => {
    expect(normalizeRootBase('cdn')).toBe('cdn')
    expect(normalizeRootBase('/cdn')).toBe('cdn')
    expect(normalizeRootBase('/cdn/')).toBe('cdn')
    expect(normalizeRootBase('//static/mfe//')).toBe('static/mfe')
    expect(normalizeRootBase(' /cdn ')).toBe('cdn')
    expect(normalizeRootBase('/')).toBe('')
  })
})
