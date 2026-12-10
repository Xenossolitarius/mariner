import { describe, expect, it } from 'vitest'
import { ByteWriter, createPageBytes, joinedBytes, utf8Text } from './bytes'

const encoder = new TextEncoder()

describe('ByteWriter', () => {
  it('writes bytes and text one after another, growing past what it was given (text that is no ASCII too)', () => {
    const writer = new ByteWriter(4)
    writer.bytes(Uint8Array.from([0xe9, 0x3c]))
    writer.text('abc')
    writer.text('é ☕ 😀 ' + 'x'.repeat(100))
    writer.bytes(encoder.encode('!'))
    const out = writer.done()
    expect([...out.subarray(0, 2)]).toEqual([0xe9, 0x3c])
    expect(utf8Text(out.subarray(2))).toBe('abcé ☕ 😀 ' + 'x'.repeat(100) + '!')
  })

  it('gives the buffer itself when it is full, else a view of what was written', () => {
    const exact = new ByteWriter(3)
    exact.text('abc')
    expect(exact.done().buffer.byteLength).toBe(3)
    const roomy = new ByteWriter(10)
    roomy.text('ab')
    expect(roomy.done().length).toBe(2)
  })
})

describe('joinedBytes', () => {
  it('gives a part alone as it is, else the parts as one buffer', () => {
    const one = encoder.encode('one')
    expect(joinedBytes([one])).toBe(one)
    expect(utf8Text(joinedBytes([one, ' + ', encoder.encode('two')]))).toBe('one + two')
    expect(joinedBytes([]).length).toBe(0)
  })
})

describe('createPageBytes', () => {
  it('gives a stretch of the page as views of its chunks, one buffer when asked, and forgets what is done', () => {
    const page = createPageBytes()
    for (const chunk of ['<p>ab', 'cd</p>', '', '<b>x</b>']) page.push(encoder.encode(chunk))
    expect(page.received).toBe(19)
    expect(page.range(3, 7).map((part) => utf8Text(part))).toEqual(['ab', 'cd'])
    expect(page.range(0, 5)).toHaveLength(1)
    // A stretch inside one chunk is a view of it; across chunks a copy
    expect(utf8Text(page.slice(1, 4))).toBe('p>a')
    expect(utf8Text(page.slice(4, 14))).toBe('bcd</p><b>')
    expect(page.range(5, 5)).toEqual([])
    page.drop(11)
    expect(page.range(11, 19).map((part) => utf8Text(part))).toEqual(['<b>x</b>'])
    expect(utf8Text(page.slice(14, 19))).toBe('x</b>')
  })
})
