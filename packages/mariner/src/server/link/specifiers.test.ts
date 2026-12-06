import { describe, it, expect, beforeAll } from 'vitest'
import { hasDefaultExport, importSpecifiers, loadParser, stringLiterals, type Parser } from './specifiers'

let parser: Parser
beforeAll(async () => {
  parser = await loadParser()
})

const values = (code: string) => importSpecifiers(parser, 'x.js', code).map((ref) => ref.value)

describe('importSpecifiers', () => {
  it('finds static imports, re-exports and import() of a string or a plain template literal', () => {
    const code = [
      'import a from "./a.js"',
      "import '/side-effect.js'",
      'import * as ns from "/ns.js"',
      'export * from "./b.js"',
      "export { x, y as z } from '../c.js'",
      'export * as all from "/all.js"',
      'const lazy = () => import("/d.js")',
      'const tpl = () => import(`/e.js`)',
      'export const navigator = { a, ns, lazy, tpl }',
    ].join('\n')
    expect(values(code)).toEqual([
      './a.js',
      '/side-effect.js',
      '/ns.js',
      './b.js',
      '../c.js',
      '/all.js',
      '/d.js',
      '/e.js',
    ])
  })

  it('leaves out what names no module the code can be checked for', () => {
    const code = [
      'const name = "/x.js"',
      'import(name)',
      'import(`/apps/${name}.js`)',
      'import("/a" + ".js")',
      'const notAnImport = "/_shared/vue@3/index.js"',
      'new URL("./logo.svg", import.meta.url)',
    ].join('\n')
    expect(values(code)).toEqual([])
  })

  it('gives the offsets of the text between the quotes, in UTF-16 code units', () => {
    const code = 'const s = "😀 ünï"\nimport { a } from "/a.js"\nexport const b = () => import(\'/b.js\')\n'
    const refs = importSpecifiers(parser, 'x.js', code)
    expect(refs.map((ref) => code.slice(ref.start, ref.end))).toEqual(['/a.js', '/b.js'])
    expect(refs.map((ref) => ref.value)).toEqual(['/a.js', '/b.js'])
  })

  it('lists each specifier once, in the order of the code', () => {
    const code = 'export { a } from "/a.js"\nexport { b } from "/a.js"\nimport "/c.js"\n'
    const refs = importSpecifiers(parser, 'x.js', code)
    expect(refs.map((ref) => ref.start)).toEqual([...refs.map((ref) => ref.start)].sort((a, b) => a - b))
    expect(refs).toHaveLength(3)
  })

  it('fails on code it cannot parse, naming the file', () => {
    expect(() => importSpecifiers(parser, 'app1/navigator.js', 'import {')).toThrow(/^Cannot parse app1\/navigator\.js/)
  })
})

describe('stringLiterals', () => {
  it("finds every plain string, as Vite's preload helper lists the chunks a dynamic import loads", () => {
    const code = [
      'const __vite__mapDeps = (i, m = __vite__mapDeps, d = (m.f || (m.f = ["./lazy-Ab12Cd34.js", "./lazy.css"]))) => i.map((i) => d[i])',
      'const a = `./plain.js`',
      'const b = `./${a}.js`',
      'import("./lazy-Ab12Cd34.js")',
    ].join('\n')
    const literals = stringLiterals(parser, 'x.js', code)
    expect(literals.map((ref) => ref.value)).toEqual([
      './lazy-Ab12Cd34.js',
      './lazy.css',
      './plain.js',
      './lazy-Ab12Cd34.js',
    ])
    for (const ref of literals) expect(code.slice(ref.start, ref.end)).toBe(ref.value)
  })
})

describe('hasDefaultExport', () => {
  it('finds a default export, however it is written', () => {
    expect(hasDefaultExport(parser, 'x.js', 'export default 1')).toBe(true)
    expect(hasDefaultExport(parser, 'x.js', 'const x = 1\nexport { x as default }')).toBe(true)
    expect(hasDefaultExport(parser, 'x.js', 'export { default } from "./a.js"')).toBe(true)
    expect(hasDefaultExport(parser, 'x.js', 'export const a = 1\nexport * from "./a.js"')).toBe(false)
  })
})
