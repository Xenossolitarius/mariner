import { describe, it, expect, afterEach, vi } from 'vitest'
import { postOutput } from './worker-output'

const streams = [process.stdout, process.stderr]
const own = streams.map((stream) => Object.getOwnPropertyDescriptor(stream, 'write'))

afterEach(() => {
  for (const [at, stream] of streams.entries()) {
    if (own[at]) Object.defineProperty(stream, 'write', own[at])
    else Reflect.deleteProperty(stream, 'write')
  }
})

describe('postOutput', () => {
  it('posts what the worker writes to stdout and stderr, text or bytes, and answers the write', () => {
    const posted: string[] = []
    postOutput((text) => posted.push(text))
    const callback = vi.fn()
    expect(process.stdout.write('building\n', callback)).toBe(true)
    process.stderr.write(Buffer.from('größer\n'))
    process.stdout.write('last\n', 'utf8', callback)
    expect(posted).toEqual(['building\n', 'größer\n', 'last\n'])
    expect(callback).toHaveBeenCalledTimes(2)
  })
})
