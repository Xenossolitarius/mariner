import { describe, it, expect, afterEach, vi } from 'vitest'
import { consoleThroughStreams } from './console-streams'

/** A `console.log` that writes past `process.stdout`, as Bun's and Deno's does */
const native = vi.fn()
const log = console.log

/** What `process.stdout` is given while `run` runs */
const written = (run: () => void) => {
  let text = ''
  const write = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    text += String(chunk)
    return true
  })
  run()
  write.mockRestore()
  return text
}

afterEach(() => {
  console.log = log
  native.mockClear()
  vi.unstubAllGlobals()
})

describe('consoleThroughStreams', () => {
  it.each(['Bun', 'Deno'])('on %s: console writes through process.stdout until the last use is undone', (name) => {
    vi.stubGlobal(name, {})
    console.log = native
    const undo = consoleThroughStreams()
    const undoOther = consoleThroughStreams()
    expect(written(() => console.log('one %s', 'line'))).toBe('one line\n')
    undo()
    undo()
    expect(written(() => console.log('two'))).toBe('two\n')
    expect(native).not.toHaveBeenCalled()
    undoOther()
    expect(console.log).toBe(native)
    expect(written(() => console.log('three'))).toBe('')
    expect(native).toHaveBeenCalledExactlyOnceWith('three')
  })

  it("leaves Node's console, which writes through them already", () => {
    console.log = native
    consoleThroughStreams()()
    expect(console.log).toBe(native)
  })
})
