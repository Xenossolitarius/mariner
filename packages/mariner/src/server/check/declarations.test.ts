import { describe, expect, it } from 'vitest'
import { loadParser } from '../link/specifiers'
import { appsNamed, readDeclarations, rewriteDeclarations } from './declarations'

const parser = await loadParser()
const named = (text: string) => appsNamed(readDeclarations(parser, text))
const rewritten = (text: string, modules: Record<string, string> = {}) =>
  rewriteDeclarations(text, readDeclarations(parser, text), (app) => modules[app] ?? null)

describe('the apps declarations name', () => {
  it('in an import, a re-export, import(…) and typeof import(…), a module or a declare module block', () => {
    const text = [
      "import { Theme } from 'navigator:one';",
      "import 'navigator:two';",
      'export * from "navigator:three";',
      "export type { Z } from 'navigator:four';",
      "export declare const a: import('navigator:five').Theme;",
      "export declare const b: typeof import('navigator:one');",
      "import type { Ref } from 'vue';",
    ].join('\n')
    expect(named(text)).toEqual(['five', 'four', 'one', 'three', 'two'])
    const block = text.replaceAll('declare ', '')
    expect(named(`declare module 'navigator:lib' {\n${block}\n}`)).toEqual(['five', 'four', 'one', 'three', 'two'])
  })

  it('not in a comment, a string type or the name of the block itself; nothing for a text that does not parse', () => {
    const text = [
      "/** import { x } from 'navigator:comment' */",
      'export declare const a: "from \'navigator:text\'";',
      "export declare const b: 'navigator:text';",
    ].join('\n')
    expect(named(text)).toEqual([])
    expect(named(`declare module 'navigator:lib' {\n  export const x: 1;\n}`)).toEqual([])
    expect(named("import { a from 'navigator:broken'")).toEqual([])
  })
})

describe('declarations as the check compares them', () => {
  it('each app named is the module it is given, one without a module stays as it is', () => {
    expect(
      rewritten('import { A } from \'navigator:a\';\nexport declare const b: import("navigator:b").B;', { a: 'm:a-0' }),
    ).toBe('import { A } from \'m:a-0\';\nexport declare const b: import("navigator:b").B;')
  })

  it("a class by its shape: private members gone, protected ones public, a constructor's accessibility kept", () => {
    const text = [
      'export declare abstract class Store {',
      '    private constructor();',
      '    #private;',
      '    private items;',
      '    private static make();',
      '    protected readonly kept: string;',
      '    protected abstract each(): void;',
      '    add(item: string): void;',
      '}',
    ].join('\n')
    expect(
      rewritten(text)
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean),
    ).toEqual([
      'export declare abstract class Store {',
      'private constructor();',
      'readonly kept: string;',
      'abstract each(): void;',
      'add(item: string): void;',
      '}',
    ])
  })

  it('a unique symbol is a symbol; an app named in a private member goes with it', () => {
    expect(rewritten('export declare const key: unique symbol;')).toBe('export declare const key: symbol;')
    const text = "export declare class A { private b: import('navigator:b').B; c: import('navigator:b').C }"
    expect(rewritten(text, { b: 'm:b-0' })).toBe("export declare class A {  c: import('m:b-0').C }")
  })
})
