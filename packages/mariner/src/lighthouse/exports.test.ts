import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import {
  BEACON_MEMBERS,
  LIGHTHOUSE_EXPORTS,
  LIGHTHOUSE_GLOBAL,
  LIGHTHOUSE_INTERNAL,
  LIGHTHOUSE_PASSED,
  LIGHTHOUSE_PROTOCOL,
  LIGHTHOUSE_STATE_SCRIPT,
} from './exports'
import * as core from './index'
import { MEMBERS, PROTOCOL } from './runtime'

describe('what the server and the overlay know of the core', () => {
  it("LIGHTHOUSE_EXPORTS are the core's run-time exports, sorted (an app's facade re-exports each)", () => {
    expect([...LIGHTHOUSE_EXPORTS]).toEqual(Object.keys(core).sort())
    expect([...LIGHTHOUSE_EXPORTS]).toEqual([...LIGHTHOUSE_EXPORTS].sort())
  })

  it("the protocol and the global's key are the runtime's", () => {
    expect(LIGHTHOUSE_PROTOCOL).toBe(PROTOCOL)
    core.lighthouse('exports:probe')
    const installed = (globalThis as Record<symbol, { protocol?: number } | undefined>)[Symbol.for(LIGHTHOUSE_GLOBAL)]
    expect(installed?.protocol).toBe(PROTOCOL)
  })

  it("BEACON_MEMBERS are the runtime's beacon members (the names no action takes, no call of which is an action)", () => {
    expect([...BEACON_MEMBERS]).toEqual(MEMBERS)
  })

  it('the passed and internal exports are exports; every other one, which a facade binds, is a method of a Lighthouse', () => {
    for (const name of [...LIGHTHOUSE_PASSED, ...LIGHTHOUSE_INTERNAL]) expect(LIGHTHOUSE_EXPORTS).toContain(name)
    const bound = LIGHTHOUSE_EXPORTS.filter(
      (name) => !LIGHTHOUSE_PASSED.includes(name) && !LIGHTHOUSE_INTERNAL.includes(name),
    )
    const api = core.forApp('exports:app') as unknown as Record<string, unknown>
    for (const name of bound) expect(typeof api[name], name).toBe('function')
  })

  it("the state script's selector is the one the core reads (written out there: the core imports nothing)", () => {
    const source = fs.readFileSync(new URL('./index.ts', import.meta.url), 'utf8')
    expect(source).toContain(`'${LIGHTHOUSE_STATE_SCRIPT}'`)
  })
})
