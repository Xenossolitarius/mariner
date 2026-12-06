import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Command } from 'commander'

vi.mock('@clack/prompts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@clack/prompts')>()),
  select: vi.fn(),
  multiselect: vi.fn(),
  autocompleteMultiselect: vi.fn(),
  confirm: vi.fn(),
  text: vi.fn(),
  cancel: vi.fn(),
}))

vi.mock('./choices', () => ({ readChoices: vi.fn(() => ({ commands: {} })), saveChoices: vi.fn() }))

vi.mock('../ui', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ui')>()),
  ui: { info: vi.fn(), outro: vi.fn() },
}))

import * as clack from '@clack/prompts'
import { readChoices, saveChoices } from './choices'
import { createSession, handOver, Session, wrapUp } from './session'
import { portOption, selectionOptions } from '../commands/options'
import { ui } from '../ui'
import { handOff, resetHandOff } from '../flow/handoff'

beforeEach(() => {
  vi.clearAllMocks()
  resetHandOff()
})

const devCommand = async (argv: string[] = []) => {
  const command = new Command('dev').action(() => {})
  selectionOptions(command)
  portOption(command, 3000)
  command.option('-y, --yes')
  await command.parseAsync(argv, { from: 'user' })
  return command
}

describe('Session', () => {
  it('prompts only in an interactive terminal without --yes', () => {
    expect(new Session('dev', { interactive: true }).canPrompt).toBe(true)
    expect(new Session('dev', { interactive: true, yes: true }).canPrompt).toBe(false)
    expect(new Session('dev', { interactive: false }).canPrompt).toBe(false)
  })

  it("returns clack's answer and notes that it asked", async () => {
    const session = new Session('dev', { interactive: true })
    vi.mocked(clack.select).mockResolvedValue('build')
    vi.mocked(clack.confirm).mockResolvedValue(true)
    vi.mocked(clack.text).mockResolvedValue('3001')
    vi.mocked(clack.autocompleteMultiselect).mockResolvedValue(['app1'])
    vi.mocked(clack.multiselect).mockResolvedValue(['vue'])

    expect(await session.select({ message: 'What?', options: [{ value: 'build' }] })).toBe('build')
    expect(await session.confirm({ message: 'HTTPS?' })).toBe(true)
    expect(await session.text({ message: 'Port?' })).toBe('3001')
    expect(await session.autocompleteMultiselect({ message: 'Apps?', options: [{ value: 'app1' }] })).toEqual(['app1'])
    expect(await session.multiselect({ message: 'Share?', options: [{ value: 'vue' }] })).toEqual(['vue'])
    expect(session.asked).toBe(true)
  })

  it('a canceled prompt (Ctrl+C, Esc) ends the run with exit code 130', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('exit')
    })
    vi.mocked(clack.select).mockResolvedValue(clack.CANCEL_SYMBOL)

    await expect(
      new Session('dev', { interactive: true }).select({ message: 'What?', options: [{ value: 'x' }] }),
    ).rejects.toThrow('exit')
    expect(clack.cancel).toHaveBeenCalledWith('Canceled')
    expect(exit).toHaveBeenCalledWith(130)
    exit.mockRestore()
  })

  it('never prompts where it may not (a bug, not a hang)', async () => {
    await expect(new Session('dev', { interactive: false }).confirm({ message: '?' })).rejects.toThrow(
      'a prompt without an interactive terminal',
    )
    expect(clack.confirm).not.toHaveBeenCalled()
  })

  it('records answers and what --yes assumed', () => {
    const session = new Session('dev', { interactive: false, yes: true })
    session.answer({ fleet: 'vue' })
    session.assume({ port: 3001 })
    expect(session.answers).toEqual({ fleet: 'vue', port: 3001 })
    expect(session.assumed).toBe(true)
  })
})

describe('createSession', () => {
  it("takes --yes from the options and the command's remembered choices", () => {
    vi.mocked(readChoices).mockReturnValue({ commands: { dev: { fleet: 'vue' } } })
    const session = createSession(new Command('dev'), { yes: true })
    expect(session.command).toBe('dev')
    expect(session.yes).toBe(true)
    expect(session.remembered).toEqual({ fleet: 'vue' })
  })
})

describe('wrapUp', () => {
  it('after prompts: prints the command line for next time, with the typed flags, and remembers the answers', async () => {
    const command = await devCommand(['-p', '3001'])
    const session = new Session('dev', { interactive: true })
    session.asked = true
    session.answer({ fleet: 'shared-vue', navigator: ['lazy'] })

    expect(wrapUp(session, command)).toBe('sail dev -f shared-vue -n lazy -p 3001')
    expect(ui.info).toHaveBeenCalledWith(expect.stringContaining('next time: '))
    expect(ui.info).toHaveBeenCalledWith(expect.stringContaining('sail dev -f shared-vue -n lazy -p 3001'))
    expect(saveChoices).toHaveBeenCalledWith('dev', { fleet: 'shared-vue', navigator: ['lazy'] })
  })

  it('after --yes took remembered choices: prints what ran (without -y), remembers nothing new', async () => {
    const command = await devCommand(['-y'])
    const session = new Session('dev', { interactive: false, yes: true })
    session.assume({ all: true })

    expect(wrapUp(session, command)).toBe('sail dev -a')
    expect(ui.info).toHaveBeenCalledWith(expect.stringContaining('--yes ran: '))
    expect(saveChoices).not.toHaveBeenCalled()
  })

  it('prints nothing when nothing was asked or assumed', async () => {
    expect(wrapUp(new Session('dev', { interactive: true }), await devCommand(['--all']))).toBeUndefined()
    expect(ui.info).not.toHaveBeenCalled()
  })

  it("from the guided flow: one command line with the flow's answers (typed) and the command's own", async () => {
    handOff()
    // What the guided flow passed, parsed as typed arguments; nothing asked here
    expect(wrapUp(new Session('dev', { interactive: true }), await devCommand(['-f', 'shared-vue', '-a']))).toBe(
      'sail dev -f shared-vue -a',
    )
    expect(ui.info).toHaveBeenCalledWith(expect.stringContaining('next time: '))
    expect(saveChoices).not.toHaveBeenCalled()

    // A question of the command's own (a port taken meanwhile) joins the line
    vi.mocked(ui.info).mockClear()
    const session = new Session('dev', { interactive: true })
    session.asked = true
    session.answer({ port: 3001 })
    expect(wrapUp(session, await devCommand(['-a']))).toBe('sail dev -a -p 3001')
    expect(ui.info).toHaveBeenCalledTimes(1)
    expect(saveChoices).toHaveBeenCalledWith('dev', { port: 3001 })
  })

  it('handOver closes the frame with what starts', async () => {
    handOver(new Session('dev', { interactive: true }), await devCommand(['--all']), 'Starting dev server...')
    expect(ui.outro).toHaveBeenCalledWith('Starting dev server...')
  })
})
