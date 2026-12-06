import { describe, it, expect } from 'vitest'
import { addToFleetConfig, parseSpans } from './fleet-config'

/** fleet.config.json as the repository has it */
const PLAYGROUND = `{
  "test": {
    "apps": ["app1", "app2"],
    "mode": "isolated"
  },
  "shared-vue": {
    "apps": ["app1", "tailwind-vue", "shared"],
    "mode": "shared"
  }
}
`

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

describe('addToFleetConfig: join', () => {
  it('adds the app to a fleet, keeping the list on its line and everything else as written', () => {
    expect(addToFleetConfig(PLAYGROUND, 'new-app', { kind: 'join', name: 'shared-vue' })).toBe(
      PLAYGROUND.replace('"shared"]', '"shared", "new-app"]'),
    )
  })

  it('keeps a list with one name per line, a compact list, and an empty one in their style', () => {
    const multiline =
      '{\n    "web": {\n        "mode": "shared",\n        "apps": [\n            "a",\n            "b"\n        ]\n    }\n}\n'
    expect(addToFleetConfig(multiline, 'c', { kind: 'join', name: 'web' })).toBe(
      multiline.replace('"b"\n', '"b",\n            "c"\n'),
    )
    expect(addToFleetConfig('{"web":{"apps":["a","b"],"mode":"shared"}}', 'c', { kind: 'join', name: 'web' })).toBe(
      '{"web":{"apps":["a","b","c"],"mode":"shared"}}',
    )
    expect(addToFleetConfig('{ "web": { "apps": [], "mode": "isolated" } }', 'c', { kind: 'join', name: 'web' })).toBe(
      '{ "web": { "apps": ["c"], "mode": "isolated" } }',
    )
  })

  it('adds to a fleet written as a list of names', () => {
    expect(addToFleetConfig('{ "web": ["a"] }\n', 'b', { kind: 'join', name: 'web' })).toBe('{ "web": ["a", "b"] }\n')
  })

  it('leaves the file as it is when the fleet lists the app already', () => {
    expect(addToFleetConfig(PLAYGROUND, 'app2', { kind: 'join', name: 'test' })).toBe(PLAYGROUND)
  })

  it('keeps Windows line endings', () => {
    const crlf = PLAYGROUND.replaceAll('\n', '\r\n')
    const next = addToFleetConfig(crlf, 'c', { kind: 'new', name: 'web', mode: 'shared' })
    expect(next.replaceAll('\r\n', '')).not.toContain('\n')
    expect(next).toContain('"web": {\r\n    "apps": ["c"],\r\n')
  })
})

describe('addToFleetConfig: a new fleet', () => {
  it("adds it last, at the file's indentation", () => {
    expect(addToFleetConfig(PLAYGROUND, 'widget', { kind: 'new', name: 'widgets', mode: 'shared' })).toBe(
      PLAYGROUND.replace(
        '"mode": "shared"\n  }\n}',
        '"mode": "shared"\n  },\n  "widgets": {\n    "apps": ["widget"],\n    "mode": "shared"\n  }\n}',
      ),
    )
    const tabs = '{\n\t"a": {\n\t\t"apps": ["x"],\n\t\t"mode": "shared"\n\t}\n}\n'
    expect(addToFleetConfig(tabs, 'y', { kind: 'new', name: 'b', mode: 'isolated' })).toBe(
      '{\n\t"a": {\n\t\t"apps": ["x"],\n\t\t"mode": "shared"\n\t},\n\t"b": {\n\t\t"apps": ["y"],\n\t\t"mode": "isolated"\n\t}\n}\n',
    )
  })

  it('writes a new file, and fills an empty or one-line config', () => {
    const fresh = '{\n  "web": {\n    "apps": ["app"],\n    "mode": "isolated"\n  }\n}\n'
    expect(addToFleetConfig(null, 'app', { kind: 'new', name: 'web', mode: 'isolated' })).toBe(fresh)
    expect(addToFleetConfig('{}\n', 'app', { kind: 'new', name: 'web', mode: 'isolated' })).toBe(fresh)
    expect(addToFleetConfig('{ "a": ["x"] }\n', 'app', { kind: 'new', name: 'web', mode: 'isolated' })).toBe(
      '{\n  "a": ["x"],\n  "web": {\n    "apps": ["app"],\n    "mode": "isolated"\n  }\n}\n',
    )
  })

  it('never writes a config that is not valid, nor changes one that is not', () => {
    expect(() => addToFleetConfig('{ "a": ', 'x', { kind: 'new', name: 'b', mode: 'shared' })).toThrow(
      /^Ignoring fleet.config.json: it is not valid JSON/,
    )
    expect(() =>
      addToFleetConfig('{ "a": { "mode": "both" } }', 'x', { kind: 'new', name: 'b', mode: 'shared' }),
    ).toThrow(/^Ignoring fleet.config.json:/)
    expect(() => addToFleetConfig(PLAYGROUND, 'x', { kind: 'join', name: 'nope' })).toThrow(
      'fleet.config.json has no fleet named "nope"',
    )
    expect(() => addToFleetConfig(null, 'x', { kind: 'join', name: 'web' })).toThrow(
      'There is no fleet.config.json with a fleet named "web"',
    )
    expect(() => addToFleetConfig(PLAYGROUND, 'x', { kind: 'new', name: 'test', mode: 'shared' })).toThrow(
      'fleet.config.json already has a fleet named "test"',
    )
  })
})
