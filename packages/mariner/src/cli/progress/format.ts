import { unicodeOr } from '@clack/prompts'

/** A task's or a check's outcome: done, with warnings, failed */
export const SYMBOLS = {
  ok: unicodeOr('✔', '√'),
  warn: unicodeOr('▲', '!'),
  fail: unicodeOr('✖', 'x'),
}

/** A size as Vite reports one, in SI units: `512 B`, `6.54 kB`, `42.1 kB`, `512 kB`, `1.20 MB` */
export const formatBytes = (bytes: number) => {
  if (bytes < 1000) return `${bytes} B`
  const [value, unit] = bytes < 1e6 ? [bytes / 1e3, 'kB'] : [bytes / 1e6, 'MB']
  return `${value.toFixed(value < 10 ? 2 : value < 100 ? 1 : 0)} ${unit}`
}

/** A duration: `38 ms`, `1.2 s`, `2 m 05 s` */
export const formatDuration = (ms: number) => {
  if (ms < 1000) return `${Math.round(ms)} ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`
  const seconds = Math.round(ms / 1000)
  return `${Math.floor(seconds / 60)} m ${String(seconds % 60).padStart(2, '0')} s`
}

/** `1 warning`, `2 warnings` */
export const plural = (count: number, word: string, words = `${word}s`) => `${count} ${count === 1 ? word : words}`

/** A line that names the parts that have something: `4.8 s · 1 warning` */
export const joinParts = (parts: (string | false | undefined)[]) => parts.filter(Boolean).join(' · ')

/** The length of the ANSI escape sequence at `index` (`ESC [ … letter`: a color, a cursor move), else 0 */
const escapeLength = (line: string, index: number) => {
  if (line[index] !== '\x1b' || line[index + 1] !== '[') return 0
  let end = index + 2
  while (end < line.length && !/[A-Za-z]/.test(line[end])) end++
  return end + 1 - index
}

/**
 * A line cut to `width` terminal columns (ANSI colors kept, not counted), so it never wraps: a live
 * part redrawn in place must know how many lines it takes. Characters count one column each.
 */
export const fitLine = (line: string, width: number) => {
  let visible = 0
  let index = 0
  let out = ''
  let styled = false
  while (index < line.length) {
    const escape = escapeLength(line, index)
    if (escape > 0) {
      out += line.slice(index, index + escape)
      index += escape
      styled = true
      continue
    }
    const char = String.fromCodePoint(line.codePointAt(index)!)
    if (visible + 1 > width) return styled ? `${out}\x1b[0m` : out
    out += char
    visible += 1
    index += char.length
  }
  return out
}
