import { describe, it, expect, vi } from 'vitest'
import { PassThrough } from 'node:stream'
import { bindShortcuts, type KeyInput } from './shortcuts'

/** A stand-in for stdin: a TTY whose raw mode is recorded; writing to it is typing */
const fakeStdin = (tty = true) => {
  const input = new PassThrough() as PassThrough & KeyInput
  if (tty) Object.assign(input, { isTTY: true, setRawMode: vi.fn() })
  return input
}

/** Lets the keypress decoder (readline's) handle what was typed */
const typed = () => new Promise((resolve) => setImmediate(resolve))

const setup = (input: KeyInput, interactive = true) => {
  const actions = { h: vi.fn(), r: vi.fn(), q: vi.fn() }
  const onInterrupt = vi.fn()
  const onError = vi.fn()
  const unbind = bindShortcuts(
    Object.entries(actions).map(([key, action]) => ({ key, action })),
    { input, interactive, onInterrupt, onError },
  )
  return { actions, onInterrupt, onError, unbind }
}

describe('bindShortcuts', () => {
  it('turns raw mode on and runs the action of each key typed, ignoring other keys', async () => {
    const input = fakeStdin()
    const { actions } = setup(input)

    expect(input.setRawMode).toHaveBeenCalledWith(true)
    input.write('h')
    input.write('x')
    input.write('R')
    input.write('h')
    await typed()

    expect(actions.h).toHaveBeenCalledTimes(2)
    expect(actions.r).toHaveBeenCalledTimes(1)
    expect(actions.q).not.toHaveBeenCalled()
  })

  it('takes Ctrl+C (and Ctrl+D), which raw mode sends as keys, to the exit path', async () => {
    const input = fakeStdin()
    const { actions, onInterrupt } = setup(input)

    input.write('\x03')
    await typed()
    input.write('\x04')
    await typed()

    expect(onInterrupt).toHaveBeenCalledTimes(2)
    expect(actions.q).not.toHaveBeenCalled()
  })

  it('ignores other Ctrl and Alt combinations', () => {
    const input = fakeStdin()
    const { actions } = setup(input)

    input.emit('keypress', 'h', { name: 'h', ctrl: true })
    input.emit('keypress', 'h', { name: 'h', meta: true })

    expect(actions.h).not.toHaveBeenCalled()
  })

  it('reports an action that throws or rejects, and keeps reading keys', async () => {
    const input = fakeStdin()
    const failure = new Error('restart failed')
    const onError = vi.fn()
    bindShortcuts(
      [
        { key: 'r', action: () => Promise.reject(failure) },
        {
          key: 't',
          action: () => {
            throw failure
          },
        },
      ],
      { input, interactive: true, onInterrupt: vi.fn(), onError },
    )

    input.emit('keypress', 'r', { name: 'r' })
    input.emit('keypress', 't', { name: 't' })
    await typed()

    expect(onError.mock.calls).toEqual([[failure], [failure]])
  })

  it('unbinding stops the keys and gives the terminal back (raw mode off, stdin paused), once', () => {
    const input = fakeStdin()
    const { actions, unbind } = setup(input)
    const pause = vi.spyOn(input, 'pause')

    unbind()
    unbind()
    input.emit('keypress', 'h', { name: 'h' })

    expect(input.setRawMode).toHaveBeenLastCalledWith(false)
    expect(input.setRawMode).toHaveBeenCalledTimes(2)
    expect(pause).toHaveBeenCalledTimes(1)
    expect(actions.h).not.toHaveBeenCalled()
  })

  it('never touches stdin when the terminal is not interactive (CI, a pipe): no raw mode, no reading', () => {
    const input = fakeStdin()
    const resume = vi.spyOn(input, 'resume')
    const { actions } = setup(input, false)

    input.emit('keypress', 'h', { name: 'h' })

    expect(input.setRawMode).not.toHaveBeenCalled()
    expect(resume).not.toHaveBeenCalled()
    expect(actions.h).not.toHaveBeenCalled()
  })

  it('needs a TTY that has raw mode', () => {
    const input = fakeStdin(false)
    const { actions } = setup(input, true)

    input.emit('keypress', 'h', { name: 'h' })

    expect(actions.h).not.toHaveBeenCalled()
    expect(input.listenerCount('keypress')).toBe(0)
  })
})
