import { describe, expect, it } from 'vitest'
import { litReloads } from './lit-reloads'

const transform = (code: string) => {
  const hook = litReloads().transform as { handler: (code: string) => { code: string; map: null } | null }
  return hook.handler(code)
}
const applies = (consumer: 'client' | 'server') =>
  (litReloads().applyToEnvironment as (environment: { config: { consumer: string } }) => boolean)({
    config: { consumer },
  })

describe('litReloads (sail dev: a Lit app loads the page again on an edit)', () => {
  it("names import.meta.hot in a module importing Lit's adapter, so Vite loads its client there; accepts nothing", () => {
    const navigator = [
      "import { createLitNavigator } from 'mariner-fe/navigator/lit'",
      "import { App } from './src/App'",
      'export const navigator = createLitNavigator(App)',
      '',
    ].join('\n')
    const result = transform(navigator)!
    // Appended: the module's code as it was, then the reference (no code moves: its map stands)
    expect(result.code.startsWith(navigator)).toBe(true)
    expect(result.code.slice(navigator.length)).toMatch(/^\n\/\/ [^\n]*\nimport\.meta\.hot\n$/)
    expect(result.code).not.toContain('accept')
    expect(result.map).toBeNull()
    expect(transform('import "mariner-fe/navigator/lit"\n')!.code).toContain('import.meta.hot')
  })

  it('leaves every other module alone: another adapter, a mention in a string, the server entry', () => {
    expect(transform("import { createVueNavigator } from 'mariner-fe/navigator/vue'\n")).toBeNull()
    expect(transform("const docs = 'see mariner-fe/navigator/lit'\n")).toBeNull()
    expect(transform("import { createLitNavigator } from 'mariner-fe/navigator/lit/server'\n")).toBeNull()
  })

  it("only in sail dev's browser modules (never a build, never the server rendering's environment)", () => {
    expect(litReloads().apply).toBe('serve')
    expect(applies('client')).toBe(true)
    expect(applies('server')).toBe(false)
  })
})
