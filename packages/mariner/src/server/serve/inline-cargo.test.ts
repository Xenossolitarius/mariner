import { describe, it, expect } from 'vitest'
import { runInThisContext } from 'node:vm'
import { CARGO_INLINE_LINE } from '../../constants'
import { cargoLiteral, hasInlineCargoLine, injectInlineCargo } from './inline-cargo'

describe('cargoLiteral', () => {
  it("is the data's JSON, a valid JavaScript literal", () => {
    const data = { user: { name: 'Ada' }, list: [1, 2], none: null, quote: '"\'`${x}', html: '</script><!--' }
    const literal = cargoLiteral(data)
    expect(JSON.parse(literal)).toEqual(data)
    expect(runInThisContext(`(${literal})`)).toEqual(data)
  })

  it('escapes U+2028 and U+2029, which engines before ES2019 take for line ends in a string', () => {
    const literal = cargoLiteral({ text: 'a b c' })
    expect(literal).toBe('{"text":"a\\u2028b\\u2029c"}')
    expect(JSON.parse(literal)).toEqual({ text: 'a b c' })
  })

  it('is null for what JSON has no text for; throws what JSON.stringify throws (the caller sends null)', () => {
    expect(cargoLiteral(undefined)).toBe('null')
    expect(cargoLiteral(() => 1)).toBe('null')
    expect(() => cargoLiteral({ big: 1n })).toThrow()
    const cycle: Record<string, unknown> = {}
    cycle.self = cycle
    expect(() => cargoLiteral(cycle)).toThrow()
  })
})

describe('injectInlineCargo', () => {
  const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes)
  const rest = 'export const navigator = { cargo: __MARINER_CARGO__ }\nconst s = "/*mariner:cargo*/null"\n'
  const built = Buffer.from(`${CARGO_INLINE_LINE}${rest}`)

  it('puts the literal in place of the marker on the first line, and only there', () => {
    const served = text(injectInlineCargo(built, '{"n":1}'))
    expect(served).toBe(`const __MARINER_CARGO__={"n":1};\n${rest}`)
    // The module runs: the constant holds the data
    expect(runInThisContext(`(() => { ${served.split('\n')[0]} return __MARINER_CARGO__ })()`)).toEqual({ n: 1 })
  })

  it('keeps the line count: the sourcemap the build shifted still fits', () => {
    expect(text(injectInlineCargo(built, '{"a":"b"}')).split('\n').length).toBe(built.toString().split('\n').length)
  })

  it('leaves a module without the line (not built with inline cargo) as it is', () => {
    const other = Buffer.from(rest)
    expect(hasInlineCargoLine(other)).toBe(false)
    expect(injectInlineCargo(other, '{"n":1}')).toBe(other)
    expect(hasInlineCargoLine(built)).toBe(true)
  })

  it('takes plain bytes as a Buffer: the handler reads files as Uint8Array outside Node', () => {
    const bytes = new TextEncoder().encode(`${CARGO_INLINE_LINE}${rest}`)
    expect(hasInlineCargoLine(bytes)).toBe(true)
    expect(text(injectInlineCargo(bytes, '"é"'))).toBe(`const __MARINER_CARGO__="é";\n${rest}`)
    expect(hasInlineCargoLine(bytes.subarray(0, 5))).toBe(false)
  })
})
