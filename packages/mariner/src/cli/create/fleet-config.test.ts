import { describe, it, expect } from 'vitest'
import { addToFleetConfig, addToFleetScript, UneditableFleetConfig } from './fleet-config'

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

  it('fills an empty or one-line config', () => {
    const fresh = '{\n  "web": {\n    "apps": ["app"],\n    "mode": "isolated"\n  }\n}\n'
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

describe("addToFleetConfig: the workspace's config", () => {
  const FILE = `{
  "rootBase": "mfe",
  "fleets": {
    "web": { "apps": ["a"], "mode": "shared", "defaults": { "shared": ["vue"] } }
  },
  "dev": { "port": 3100 }
}
`

  it('is what a new file holds, with the schema for the editor when there is one', () => {
    const fleet = { kind: 'new', name: 'web', mode: 'isolated' } as const
    expect(addToFleetConfig(null, 'app', fleet)).toBe(
      '{\n  "fleets": {\n    "web": {\n      "apps": ["app"],\n      "mode": "isolated"\n    }\n  }\n}\n',
    )
    const schema = './node_modules/mariner-fe/dist/fleet.schema.json'
    expect(JSON.parse(addToFleetConfig(null, 'app', fleet, schema))).toEqual({
      $schema: schema,
      fleets: { web: { apps: ['app'], mode: 'isolated' } },
    })
  })

  it('takes the app in its fleets, the rest as written', () => {
    expect(addToFleetConfig(FILE, 'b', { kind: 'join', name: 'web' })).toBe(FILE.replace('["a"]', '["a", "b"]'))
    expect(addToFleetConfig(FILE, 'b', { kind: 'new', name: 'docs', mode: 'isolated' })).toBe(
      FILE.replace(
        '["vue"] } }\n',
        '["vue"] } },\n    "docs": {\n      "apps": ["b"],\n      "mode": "isolated"\n    }\n',
      ),
    )
  })

  it('gets its fleets when it has none yet', () => {
    expect(
      addToFleetConfig('{\n  "dev": { "port": 3100 }\n}\n', 'a', { kind: 'new', name: 'web', mode: 'shared' }),
    ).toBe(
      '{\n  "dev": { "port": 3100 },\n  "fleets": {\n    "web": {\n      "apps": ["a"],\n      "mode": "shared"\n    }\n  }\n}\n',
    )
  })
})

describe('addToFleetScript', () => {
  const FILE = `import { defineFleetConfig } from 'mariner-fe'

// The shop's apps
export default defineFleetConfig({
  rootBase: 'mfe',
  fleets: {
    web: {
      apps: ['a', 'b'],
      mode: 'shared',
    },
    docs: ['help'],
  },
})
`
  const add = (text: string, app: string, choice: Parameters<typeof addToFleetScript>[3]) =>
    addToFleetScript(text, 'fleet.config.ts', app, choice)

  it("adds the app to a fleet, in the code's own quotes", async () => {
    expect(await add(FILE, 'c', { kind: 'join', name: 'web' })).toBe(FILE.replace("'b']", "'b', 'c']"))
    expect(await add(FILE, 'c', { kind: 'join', name: 'docs' })).toBe(FILE.replace("['help']", "['help', 'c']"))
    const double = FILE.replaceAll("'", '"')
    expect(await add(double, 'c', { kind: 'join', name: 'web' })).toBe(double.replace('"b"]', '"b", "c"]'))
  })

  it('adds a new fleet last, at its indentation', async () => {
    expect(await add(FILE, 'x', { kind: 'new', name: 'my-fleet', mode: 'isolated' })).toBe(
      FILE.replace(
        "docs: ['help'],\n",
        "docs: ['help'],\n    'my-fleet': {\n      apps: ['x'],\n      mode: 'isolated',\n    },\n",
      ),
    )
  })

  it('finds a config behind a constant, and leaves one it cannot read to the person', async () => {
    const constant = "const config = { fleets: { web: ['a'] } } satisfies object\nexport default config\n"
    expect(await add(constant, 'b', { kind: 'join', name: 'web' })).toBe(constant.replace("['a']", "['a', 'b']"))

    const computed = 'export default { fleets: { web: readdirSync("apps") } }\n'
    await expect(add(computed, 'b', { kind: 'join', name: 'web' })).rejects.toThrow(UneditableFleetConfig)
    await expect(add('export default make()\n', 'b', { kind: 'join', name: 'web' })).rejects.toThrow(
      UneditableFleetConfig,
    )
  })
})
