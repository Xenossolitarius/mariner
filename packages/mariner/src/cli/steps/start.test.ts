import { describe, it, expect, vi } from 'vitest'
import { stripVTControlCharacters } from 'node:util'

vi.mock('../ui/terminal', () => ({ isInteractive: vi.fn(() => true) }))

import { start, startMessage } from './start'
import { isInteractive } from '../ui/terminal'

describe('start', () => {
  it('startMessage is the logo and the tagline in a box, when the terminal is wide enough', () => {
    const wide = stripVTControlCharacters(startMessage(200))
    expect(wide).toContain('Safe voyage')
    expect(wide).toContain('@@@@@')
    expect(wide.split('\n')[0]).toMatch(/^[┌╭+T]/)

    const narrow = stripVTControlCharacters(startMessage(60))
    expect(narrow).toContain('Safe voyage')
    expect(narrow).not.toContain('@@@@@')
  })

  it('start() prints the banner once, and only in an interactive terminal', () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {})

    vi.mocked(isInteractive).mockReturnValue(false)
    start()
    expect(spy).not.toHaveBeenCalled()

    vi.mocked(isInteractive).mockReturnValue(true)
    start()
    start()
    expect(spy).toHaveBeenCalledOnce()
    expect(spy.mock.calls[0][0]).toContain('Safe voyage')

    spy.mockRestore()
  })
})
