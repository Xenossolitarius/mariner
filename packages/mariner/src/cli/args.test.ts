import { describe, it, expect } from 'vitest'
import { opensGuidedFlow, unknownCommand } from './args'

describe('opensGuidedFlow', () => {
  it('opens for plain sail in an interactive terminal only', () => {
    expect(opensGuidedFlow([], true)).toBe(true)
    // Without a terminal (or in CI) plain sail runs dev, as before
    expect(opensGuidedFlow([], false)).toBe(false)
    // Any argument runs as typed: a command, or dev's options (dev is the default command)
    expect(opensGuidedFlow(['dev'], true)).toBe(false)
    expect(opensGuidedFlow(['--all'], true)).toBe(false)
    expect(opensGuidedFlow(['-y'], true)).toBe(false)
  })
})

describe('unknownCommand', () => {
  const commands = ['dev', 'build', 'serve', 'map', 'generate', 'help']

  it('names the command a typo probably meant', () => {
    expect(unknownCommand(['biuld'], commands)).toBe("error: unknown command 'biuld'\n(Did you mean build?)")
    expect(unknownCommand(['generat', '--all'], commands)).toContain('(Did you mean generate?)')
    expect(unknownCommand(['xyz'], commands)).toBe("error: unknown command 'xyz'")
  })

  it('leaves commands, options and no arguments alone', () => {
    expect(unknownCommand([], commands)).toBeUndefined()
    expect(unknownCommand(['build', '--all'], commands)).toBeUndefined()
    expect(unknownCommand(['--all'], commands)).toBeUndefined()
    expect(unknownCommand(['-n', 'app1'], commands)).toBeUndefined()
  })
})
