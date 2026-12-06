import { describe, it, expect } from 'vitest'
import { isCI, isInteractive } from './terminal'

const tty = { isTTY: true }
const pipe = { isTTY: false }

describe('isCI', () => {
  it('is true for any CI value but empty, 0 and false', () => {
    expect(isCI({ CI: 'true' })).toBe(true)
    expect(isCI({ CI: '1' })).toBe(true)
    expect(isCI({ CI: 'woodpecker' })).toBe(true)
    expect(isCI({ CI: 'false' })).toBe(false)
    expect(isCI({ CI: 'FALSE' })).toBe(false)
    expect(isCI({ CI: '0' })).toBe(false)
    expect(isCI({ CI: '' })).toBe(false)
    expect(isCI({})).toBe(false)
  })
})

describe('isInteractive', () => {
  it('needs a terminal on stdin and stdout', () => {
    expect(isInteractive({ stdin: tty, stdout: tty, env: {} })).toBe(true)
    expect(isInteractive({ stdin: pipe, stdout: tty, env: {} })).toBe(false)
    expect(isInteractive({ stdin: tty, stdout: pipe, env: {} })).toBe(false)
    expect(isInteractive({ stdin: {}, stdout: {}, env: {} })).toBe(false)
  })

  it('is never interactive in CI or a dumb terminal, even with a TTY', () => {
    expect(isInteractive({ stdin: tty, stdout: tty, env: { CI: 'true' } })).toBe(false)
    expect(isInteractive({ stdin: tty, stdout: tty, env: { TERM: 'dumb' } })).toBe(false)
  })
})
