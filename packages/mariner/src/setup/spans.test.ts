import { describe, it, expect } from 'vitest'
import { appsNode, memberOf, namesIn, parseSpans, scriptSpans } from './spans'

describe('parseSpans', () => {
  it("records where each value starts and ends, and each key's offset", () => {
    const text = '{ "a": [1, "x"], "b": { "c": true } }'
    const root = parseSpans(text)
    expect(root.type).toBe('object')
    if (root.type !== 'object') return
    expect(root.members.map(({ key }) => key)).toEqual(['a', 'b'])
    const [a, b] = root.members
    expect(text.slice(a.value.start, a.value.end)).toBe('[1, "x"]')
    expect(text.slice(b.value.start, b.value.end)).toBe('{ "c": true }')
    expect(text.slice(a.keyStart, a.keyStart + 3)).toBe('"a"')
  })

  it('reads escapes, numbers and literals, and throws on invalid JSON', () => {
    expect(parseSpans('["a\\"b", -1.5e3, null, false]').type).toBe('array')
    expect(() => parseSpans('{ "a": }')).toThrow(SyntaxError)
    expect(() => parseSpans('{ "a": 1 } x')).toThrow(SyntaxError)
    expect(() => parseSpans('["a"')).toThrow(SyntaxError)
  })
})

describe('scriptSpans', () => {
  const read = (code: string) => scriptSpans(code, 'fleet.config.ts')

  it('finds the exported object: in defineFleetConfig, alone, typed, or behind a constant', async () => {
    for (const code of [
      "export default defineFleetConfig({ rootBase: 'mfe' })",
      "export default { rootBase: 'mfe' }",
      "export default { rootBase: 'mfe' } satisfies FleetUserConfig",
      "const config: FleetUserConfig = { rootBase: 'mfe' }\nexport default defineFleetConfig(config)",
    ]) {
      expect(memberOf(await read(code), 'rootBase')).toMatchObject({ type: 'value', value: 'mfe' })
    }
  })

  it('records the offsets and the names, and says where the code adds what it does not show', async () => {
    const code = "export default { fleets: { web: { apps: ['a', ...more, 'b'] }, ...others, [name]: ['c'] } }"
    const fleets = memberOf(await read(code), 'fleets')!
    expect(code.slice(fleets.start, fleets.end)).toMatch(/^\{ web: .*\['c'\] \}$/)
    expect(fleets).toMatchObject({ open: true, members: [{ key: 'web' }] })
    const apps = appsNode(memberOf(fleets, 'web'))
    expect(apps).toMatchObject({ open: true })
    expect(namesIn(apps)).toEqual(['a', 'b'])
  })

  it('has nothing for code that makes the config another way, or does not parse', async () => {
    expect(await read('export default make()')).toBeUndefined()
    expect(await read('export const config = {}')).toBeUndefined()
    expect(await read('export default {')).toBeUndefined()
  })
})
