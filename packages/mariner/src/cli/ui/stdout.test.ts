import { describe, it, expect, afterEach } from 'vitest'
import { PassThrough } from 'node:stream'
import { releaseStdout, reserveStdout, stdoutReserved, writeStdout } from './stdout'

const stream = () => {
  let text = ''
  const output = new PassThrough() as unknown as NodeJS.WriteStream
  output.write = ((chunk: string) => {
    text += chunk
    return true
  }) as typeof output.write
  return { output, text: () => text }
}

afterEach(() => releaseStdout())

describe('reserveStdout', () => {
  it('sends everything written to stdout to stderr, except what writeStdout writes (--json)', () => {
    const stdout = stream()
    const stderr = stream()
    reserveStdout(stdout.output, stderr.output)

    expect(stdoutReserved()).toBe(true)
    stdout.output.write('◇  Building 8 apps on 4 threads\n')
    writeStdout('{"ok":true}\n')

    expect(stdout.text()).toBe('{"ok":true}\n')
    expect(stderr.text()).toBe('◇  Building 8 apps on 4 threads\n')
  })

  it('keeps the first reservation, and gives stdout back once released', () => {
    const stdout = stream()
    const write = stdout.output.write
    reserveStdout(stdout.output, stream().output)
    reserveStdout(stdout.output, stream().output)

    releaseStdout()

    expect(stdoutReserved()).toBe(false)
    expect(stdout.output.write).toBe(write)
    stdout.output.write('back\n')
    expect(stdout.text()).toBe('back\n')
  })
})
