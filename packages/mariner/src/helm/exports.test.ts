// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import {
  HELM_BINDINGS,
  HELM_BOUND,
  HELM_ELSEWHERE,
  HELM_EXPORTS,
  HELM_GLOBAL,
  HELM_HISTORIES,
  HELM_DATA,
  HELM_HISTORY,
  HELM_INTERNAL,
  HELM_PACKAGE,
  HELM_PROTOCOL,
  HELM_BEACON,
  HELM_SPECIFIER,
  HELM_SUBPATH,
} from './exports'
import { HISTORY } from './history'
import * as core from './index'
import { ELSEWHERE, ELSEWHERE_PATH } from './normalize'
import { createRuntime, PROTOCOL, ROUTE_BEACON, SERVER_DATA } from './runtime'

const RUNTIME = Symbol.for(HELM_GLOBAL)

afterEach(() => {
  ;(globalThis as Record<symbol, { close?(): void } | undefined>)[RUNTIME]?.close?.()
  Reflect.deleteProperty(globalThis, RUNTIME)
})

describe('what the server and the overlay know of Helm', () => {
  it("HELM_EXPORTS are the core's run-time exports, sorted", () => {
    expect([...HELM_EXPORTS]).toEqual(Object.keys(core).sort())
    expect([...HELM_EXPORTS]).toEqual([...HELM_EXPORTS].sort())
  })

  it('the per-app module binds every export to the app but forApp and registerRoutes, to methods a Helm has', () => {
    const passed = HELM_EXPORTS.filter((name) => !Object.hasOwn(HELM_BOUND, name) && !HELM_INTERNAL.includes(name))
    expect(passed).toEqual(['forApp', 'registerRoutes'])
    expect(HELM_INTERNAL).toEqual(['createRuntime'])
    expect(Object.keys(HELM_BOUND).every((name) => (HELM_EXPORTS as readonly string[]).includes(name))).toBe(true)
    // A runtime of its own: the core's (installed once per module) is the next test's
    const runtime = createRuntime()
    const helm = runtime.forApp('exports-test') as unknown as Record<string, unknown>
    for (const method of Object.values(HELM_BOUND)) expect(typeof helm[method], method).toBe('function')
    runtime.close()
  })

  it("the specifiers, the protocol, the global's key and the route's beacon are the runtime's", () => {
    expect(HELM_SPECIFIER).toBe(`${HELM_PACKAGE}/${HELM_SUBPATH}`)
    expect(HELM_SPECIFIER).toBe('mariner-fe/helm')
    expect(HELM_BINDINGS).toEqual([
      'mariner-fe/helm/vue',
      'mariner-fe/helm/react',
      'mariner-fe/helm/preact',
      'mariner-fe/helm/svelte',
      'mariner-fe/helm/solid',
      'mariner-fe/helm/lit',
    ])
    expect(HELM_HISTORIES).toEqual([
      'mariner-fe/helm/vue-router',
      'mariner-fe/helm/react-router',
      'mariner-fe/helm/tanstack-router',
    ])
    expect(Symbol.for(HELM_HISTORY)).toBe(HISTORY)
    expect(HELM_ELSEWHERE).toEqual({ name: ELSEWHERE, path: ELSEWHERE_PATH })
    expect(HELM_PROTOCOL).toBe(PROTOCOL)
    expect(HELM_BEACON).toBe(ROUTE_BEACON)
    expect(HELM_DATA).toBe(SERVER_DATA)
    core.currentRoute()
    const installed = (globalThis as Record<symbol, { protocol?: number } | undefined>)[RUNTIME]
    expect(installed?.protocol).toBe(PROTOCOL)
  })
})
