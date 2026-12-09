import { beforeAll, describe, expect, it } from 'vitest'
import { loadParser, type Parser } from '../link/specifiers'
import { topLevelCargoCalls } from './top-level'

let parser: Parser
beforeAll(async () => {
  parser = await loadParser()
})

describe('topLevelCargoCalls', () => {
  it('counts the useCargo() calls outside every function: those run when the module is evaluated', () => {
    const code = [
      'const a = useCargo<{ x: number }>()',
      'export const b = { c: useCargo() }',
      'export function setup() { return useCargo() }',
      'const arrow = () => useCargo()',
      'const f = function () { return useCargo() }',
      'class A { m() { return useCargo() } }',
      'other.useCargo()',
    ].join('\n')
    expect(topLevelCargoCalls(parser, '/app/src/a.ts', code)).toBe(2)
  })

  it("parses a framework's compiled file as TypeScript, then TSX, and gives 0 for code that does not parse", () => {
    expect(topLevelCargoCalls(parser, '/app/App.vue?vue&type=script', 'const x = useCargo() as T')).toBe(1)
    expect(topLevelCargoCalls(parser, '/app/App.vue', 'const el = <div>{useCargo()}</div>')).toBe(1)
    expect(topLevelCargoCalls(parser, '/app/a.js', 'const x = (')).toBe(0)
  })
})
