import { describe, it, expect } from 'vitest'
import { program } from 'commander'
import '../cli/commands'
import type { FleetBuildSettings, FleetDevSettings, FleetServeSettings, FleetUserConfig } from '../config/fleet'
import schema from './fleet.schema.json'
import { type Schema, schemaProblems } from './schema'

const problems = (value: unknown, given: Schema) =>
  schemaProblems(value, given, (keys, known) => `"${keys.join('.')}" unknown (${known.join(', ')})`)

describe('schemaProblems', () => {
  it('checks the kind, the range and the values', () => {
    expect(problems('x', { type: 'string' })).toEqual([])
    expect(problems(1, { type: 'string' })).toEqual(['it must be text'])
    expect(problems({ a: 0 }, { type: 'object', properties: { a: { type: 'integer', minimum: 1 } } })).toEqual([
      '"a" must be a whole number from 1',
    ])
    expect(problems({ a: 1.5 }, { type: 'object', properties: { a: { type: 'integer' } } })).toEqual([
      '"a" must be a whole number',
    ])
    expect(
      problems({ a: ['b', 1] }, { type: 'object', properties: { a: { type: 'array', items: { type: 'string' } } } }),
    ).toEqual(['"a" must be a list of names'])
  })

  it('checks an object by the kind its value is of, not by every kind', () => {
    const either: Schema = {
      type: 'object',
      additionalProperties: {
        anyOf: [
          { type: 'array', items: { type: 'string' } },
          { type: 'object', properties: { apps: { type: 'array' } }, required: ['apps'], additionalProperties: false },
        ],
      },
    }
    expect(problems({ web: { aps: [] } }, either)).toEqual([
      '"web.apps" is missing: a list of names',
      '"web.aps" unknown (apps)',
    ])
    expect(problems({ web: 1 }, either)).toEqual(['"web" must be a list of names, or an object'])
  })

  it("takes an undefined value as a key left out, and no object's own methods as keys", () => {
    const closed: Schema = { type: 'object', properties: { a: { type: 'string' } }, additionalProperties: false }
    expect(problems({ a: undefined, b: undefined }, closed)).toEqual([])
    expect(problems({ toString: 'x' }, closed)).toEqual(['"toString" unknown (a)'])
  })
})

/** A type's keys, each once: the compiler asks for all of them, and no other */
type Keys<T> = Record<keyof Required<T>, true>

describe('fleet.schema.json', () => {
  const keysOf = (given: object) => Object.keys(given).sort()
  const properties = schema.properties

  it('has the keys the types have', () => {
    const top: Keys<FleetUserConfig> = {
      $schema: true,
      fleets: true,
      defaults: true,
      rootBase: true,
      dist: true,
      publicUrl: true,
      prerenderBase: true,
      threads: true,
      dev: true,
      build: true,
      serve: true,
    }
    const proxy = { proxy: true, proxyMode: true, proxyBase: true, islandRedirects: true, islandActions: true } as const
    const socket = { socket: true, socketMode: true, socketBuffer: true } as const
    const dev: Keys<FleetDevSettings> = {
      ...proxy,
      ...socket,
      fleet: true,
      all: true,
      mode: true,
      rootBase: true,
      port: true,
      hostname: true,
      origin: true,
      https: true,
      open: true,
      types: true,
      ssr: true,
      debug: true,
    }
    const build: Keys<FleetBuildSettings> = {
      fleet: true,
      all: true,
      mode: true,
      cargo: true,
      importMap: true,
      overrides: true,
      overlay: true,
      types: true,
      prerender: true,
      release: true,
      promote: true,
    }
    const serve: Keys<FleetServeSettings> = {
      ...proxy,
      ...socket,
      port: true,
      hostname: true,
      preview: true,
      overrides: true,
      releaseIndex: true,
      render: true,
      renderOrigin: true,
      renderTimeout: true,
      renderCache: true,
      renderThreads: true,
      cacheStore: true,
      proxyCache: true,
      workers: true,
      warm: true,
    }
    expect(keysOf(properties)).toEqual(keysOf(top))
    expect(keysOf(properties.dev.properties)).toEqual(keysOf(dev))
    expect(keysOf(properties.build.properties)).toEqual(keysOf(build))
    expect(keysOf(properties.serve.properties)).toEqual(keysOf(serve))
  })

  it("sets every option of sail dev, build and serve, but a run's own", () => {
    // The apps of one run, and how it talks
    const ofARun = ['navigator', 'json', 'yes']
    // The 2.x name of `--cargo runtime`, which fails
    const removed = { dev: [] as string[], build: ['ssr'], serve: [] as string[] }
    const top = ['rootBase', 'dist', 'publicUrl', 'prerenderBase', 'threads']
    for (const name of ['dev', 'build', 'serve'] as const) {
      const command = program.commands.find((candidate) => candidate.name() === name)!
      const options = new Set(command.options.map((option) => option.attributeName()))
      const keys = Object.keys(properties[name].properties)
      expect(keys.filter((key) => !options.has(key))).toEqual([])
      const known = [...ofARun, ...top, ...removed[name], ...keys]
      expect([...options].filter((key) => !known.includes(key))).toEqual([])
    }
  })

  it('describes every key, for the editor', () => {
    const undescribed = (given: Record<string, Schema & { description?: string }>, at = ''): string[] =>
      Object.entries(given).flatMap(([key, value]) => [
        ...(value.description || value.$ref ? [] : [`${at}${key}`]),
        ...(value.properties && at === '' ? undescribed(value.properties, `${key}.`) : []),
      ])
    expect(undescribed(properties as Record<string, Schema>)).toEqual([])
  })
})
