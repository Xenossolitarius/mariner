import { describe, it, expect, vi } from 'vitest'
import { exit, onExit } from './exit'

describe('exit', () => {
  it('logs exiting message and calls process.exit', () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never)

    exit()

    expect(logSpy).toHaveBeenCalled()
    expect(logSpy.mock.calls[0][0]).toContain('exiting')
    expect(exitSpy).toHaveBeenCalled()

    logSpy.mockRestore()
    exitSpy.mockRestore()
  })

  it('runs the registered cleanups first (a failing one does not stop the exit), once', () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never)
    const order: string[] = []
    onExit(() => {
      throw new Error('broken')
    })
    onExit(() => order.push('restore terminal'))
    const removed = vi.fn()
    onExit(removed)()
    logSpy.mockImplementation(() => order.push('exiting'))

    exit()
    exit()

    expect(order).toEqual(['restore terminal', 'exiting', 'exiting'])
    expect(removed).not.toHaveBeenCalled()
    expect(exitSpy).toHaveBeenCalledTimes(2)
    logSpy.mockRestore()
    exitSpy.mockRestore()
  })
})
