import { describe, it, expect } from 'vitest'
import { styleText, stripVTControlCharacters } from 'node:util'
import { fitLine, formatBytes, formatDuration, joinParts, plural } from './format'

describe('formatBytes', () => {
  it('is in SI units, as Vite reports sizes, with three significant digits', () => {
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(999)).toBe('999 B')
    expect(formatBytes(1000)).toBe('1.00 kB')
    expect(formatBytes(6540)).toBe('6.54 kB')
    expect(formatBytes(42_149)).toBe('42.1 kB')
    expect(formatBytes(512_400)).toBe('512 kB')
    expect(formatBytes(1_204_000)).toBe('1.20 MB')
  })
})

describe('formatDuration', () => {
  it('is in ms under a second, seconds with a decimal under a minute, then minutes and seconds', () => {
    expect(formatDuration(0)).toBe('0 ms')
    expect(formatDuration(38.4)).toBe('38 ms')
    expect(formatDuration(999)).toBe('999 ms')
    expect(formatDuration(1200)).toBe('1.2 s')
    expect(formatDuration(59_940)).toBe('59.9 s')
    expect(formatDuration(125_000)).toBe('2 m 05 s')
  })
})

describe('plural and joinParts', () => {
  it('count a word, and join the parts that have something', () => {
    expect(plural(1, 'warning')).toBe('1 warning')
    expect(plural(2, 'warning')).toBe('2 warnings')
    expect(plural(0, 'entry', 'entries')).toBe('0 entries')
    expect(joinParts(['Done in 1.2 s', false, undefined, '1 warning'])).toBe('Done in 1.2 s · 1 warning')
  })
})

describe('fitLine', () => {
  it('cuts a line to the width, and leaves a shorter one alone', () => {
    expect(fitLine('│  ✔ app1  6.54 kB', 8)).toBe('│  ✔ app')
    expect(fitLine('short', 80)).toBe('short')
  })

  it('keeps colors without counting them, and resets them when it cuts a styled line', () => {
    const line = `${styleText('green', '✔', { validateStream: false })} ${styleText('bold', 'tailwind-vue', { validateStream: false })}`
    const cut = fitLine(line, 6)
    expect(stripVTControlCharacters(cut)).toBe('✔ tail')
    expect(cut.endsWith('\x1b[0m')).toBe(true)
    expect(fitLine('\x1b[32mok\x1b[39m', 10)).toBe('\x1b[32mok\x1b[39m')
  })
})
