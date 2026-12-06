import { describe, it, expect, vi, beforeEach } from 'vitest'
import { stripVTControlCharacters } from 'node:util'

vi.mock('./terminal', () => ({ isInteractive: vi.fn(() => false) }))

vi.mock('@clack/prompts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@clack/prompts')>()),
  intro: vi.fn(),
  outro: vi.fn(),
  log: { info: vi.fn(), step: vi.fn(), success: vi.fn(), warn: vi.fn(), error: vi.fn() },
  spinner: vi.fn(() => ({ start: vi.fn(), stop: vi.fn(), error: vi.fn(), clear: vi.fn() })),
}))

import * as clack from '@clack/prompts'
import { createSpinner, renderBox, terminalColumns, ui } from './output'
import { isInteractive } from './terminal'

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(isInteractive).mockReturnValue(false)
})

describe('renderBox', () => {
  it('draws the content and title in a box, as a string', () => {
    const text = stripVTControlCharacters(renderBox('http://localhost:3000\n/app1', ' Mariner Dev '))
    const lines = text.split('\n')
    expect(lines[0]).toContain('Mariner Dev')
    expect(text).toContain('http://localhost:3000')
    expect(text).toContain('/app1')
    // Every line is as wide as the frame
    expect(new Set(lines.map((line) => line.length)).size).toBe(1)
  })
})

describe('terminalColumns', () => {
  it("is the terminal's width, or 80 without one or when it reports none (a pty without a size)", () => {
    expect(terminalColumns({ columns: 120 })).toBe(120)
    expect(terminalColumns({})).toBe(80)
    expect(terminalColumns({ columns: 0 })).toBe(80)
  })
})

describe('ui, without a terminal', () => {
  it('prints plain lines: messages on stdout, warnings and errors (with the hint) on stderr', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})

    ui.intro('sail dev', 'Working in: /repo')
    ui.info('Found 2 navigators')
    ui.warn('Skipping broken')
    ui.error('No app "ap1"', 'Pass --navigator')
    ui.outro('Starting dev server...')

    expect(log.mock.calls.map(([line]) => line)).toEqual([
      'sail dev · Working in: /repo',
      'Found 2 navigators',
      'Starting dev server...',
    ])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Warning: Skipping broken'))
    expect(error.mock.calls.map(([line]) => line)).toEqual([
      expect.stringContaining('Error: No app "ap1"'),
      'Pass --navigator',
    ])
    expect(clack.intro).not.toHaveBeenCalled()
    expect(clack.log.info).not.toHaveBeenCalled()
    log.mockRestore()
    warn.mockRestore()
    error.mockRestore()
  })

  it('spinner prints only the outcome', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const spinner = createSpinner()
    spinner.start('Enlisting navigators...')
    spinner.stop('Found 2 navigators')
    expect(log.mock.calls).toEqual([['Found 2 navigators']])
    expect(clack.spinner).not.toHaveBeenCalled()
    log.mockRestore()
  })
})

describe('ui, in a terminal', () => {
  beforeEach(() => vi.mocked(isInteractive).mockReturnValue(true))

  it("uses clack's frame and log symbols", () => {
    ui.intro('sail dev', 'Working in: /repo')
    ui.info('Found 2 navigators')
    ui.warn('Skipping broken')
    ui.error('No app "ap1"', 'Pass --navigator')
    ui.outro('Starting dev server...')

    expect(clack.intro).toHaveBeenCalledWith(expect.stringContaining('sail dev'))
    expect(clack.log.info).toHaveBeenCalledWith('Found 2 navigators')
    expect(clack.log.warn).toHaveBeenCalledWith('Skipping broken')
    expect(clack.log.error).toHaveBeenCalledWith(expect.stringMatching(/No app "ap1"\n.*Pass --navigator/))
    expect(clack.outro).toHaveBeenCalledWith('Starting dev server...')
  })

  it('outro without an open frame is a step, not a second └', () => {
    ui.outro('Built')
    expect(clack.outro).not.toHaveBeenCalled()
    expect(clack.log.step).toHaveBeenCalledWith('Built')
  })

  it("spinner is clack's", () => {
    const spinner = createSpinner()
    spinner.start('Enlisting navigators...')
    spinner.stop('Found 2 navigators')
    const instance = vi.mocked(clack.spinner).mock.results[0].value as { start: unknown; stop: unknown }
    expect(instance.start).toHaveBeenCalledWith('Enlisting navigators...')
    expect(instance.stop).toHaveBeenCalledWith('Found 2 navigators')
  })
})
