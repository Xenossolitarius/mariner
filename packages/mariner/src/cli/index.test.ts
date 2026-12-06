import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('./ui', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./ui')>()),
  ui: { intro: vi.fn(), outro: vi.fn(), info: vi.fn(), warn: vi.fn() },
}))
vi.mock('./steps/start', () => ({ start: vi.fn() }))

import { program } from 'commander'
import { beforeCommand } from './index'
import { handOff, resetHandOff } from './flow/handoff'
import { start } from './steps/start'
import { ui } from './ui'

/** A registered command with these arguments typed (commander's option parsing, without running it) */
const parsed = (name: string, argv: string[] = []) => {
  const command = program.commands.find((candidate) => candidate.name() === name)!
  for (const option of command.options) command.setOptionValueWithSource(option.attributeName(), undefined, 'default')
  command.parseOptions(argv)
  return command
}

beforeEach(() => {
  vi.clearAllMocks()
  resetHandOff()
})

describe('beforeCommand', () => {
  it('opens the frame for a command run as typed', () => {
    beforeCommand(parsed('link'))
    expect(start).toHaveBeenCalled()
    expect(ui.intro).toHaveBeenCalledWith('sail link', expect.stringContaining(process.cwd()))
  })

  it('names a subcommand with the command above it: sail releases sign', () => {
    const sign = program.commands.find((candidate) => candidate.name() === 'releases')!.commands[0]
    beforeCommand(sign)
    expect(ui.intro).toHaveBeenCalledWith('sail releases sign', expect.stringContaining(process.cwd()))
  })

  it('leaves shell completion alone: a shell reads its output', () => {
    beforeCommand(parsed('complete'))
    expect(ui.intro).not.toHaveBeenCalled()
    expect(start).not.toHaveBeenCalled()
  })

  it('from the guided flow: no second frame; a command without questions of its own prints its command line', () => {
    handOff()
    beforeCommand(parsed('link', ['--dist', 'merged']))
    expect(ui.intro).not.toHaveBeenCalled()
    expect(start).not.toHaveBeenCalled()
    expect(ui.info).toHaveBeenCalledWith(expect.stringContaining('next time: '))
    expect(vi.mocked(ui.info).mock.calls[0][0]).toContain('sail link --dist merged')
  })

  it('from the guided flow, a command that can ask prints its command line itself, where its questions end', () => {
    handOff()
    beforeCommand(parsed('create'))
    beforeCommand(parsed('dev', ['--all']))
    expect(ui.intro).not.toHaveBeenCalled()
    expect(ui.info).not.toHaveBeenCalled()
  })
})
