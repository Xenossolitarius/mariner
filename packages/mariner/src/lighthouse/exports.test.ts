import { describe, expect, it } from 'vitest'
import { BEACON_MEMBERS, LIGHTHOUSE_EXPORTS, LIGHTHOUSE_GLOBAL, LIGHTHOUSE_PROTOCOL } from './exports'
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
})
