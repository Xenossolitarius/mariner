import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { readSvelteComponent, type SvelteCompiler, svelteSidecar } from './svelte-props'

// The real compiler (svelte is a devDependency): what an app's svelte/compiler gives
const compiler = createRequire(import.meta.url)('svelte/compiler') as SvelteCompiler
const read = (source: string) => readSvelteComponent(compiler, source, '/app/src/Comp.svelte')

describe('readSvelteComponent', () => {
  it('$props() with a type: the type as written, its interface and imports kept for the sidecar', () => {
    const component = read(`<script lang="ts">
  import type { Theme } from './theme'
  import Child from './Child.svelte'
  interface Props { title: string; theme?: Theme }
  let { title, theme = 'light', ...rest }: Props = $props()
  const id = $props.id()
</script>
<p>{title}</p>`)
    expect(component.props).toEqual({ kind: 'type', text: 'Props' })
    expect(component.imports).toEqual(["import type { Theme } from './theme'", "import Child from './Child.svelte'"])
    expect(component.declarations).toEqual(['interface Props { title: string; theme?: Theme }'])
  })

  it('an inline type, and the module script’s exported types', () => {
    const component = read(`<script module lang="ts">
  export type Tone = 'calm' | 'rough'
</script>
<script lang="ts">
  let props: { tone: Tone; count?: number } = $props()
</script>`)
    expect(component.props).toEqual({ kind: 'type', text: '{ tone: Tone; count?: number }' })
    expect(component.declarations).toEqual(["export type Tone = 'calm' | 'rough'"])
  })

  it('no $props(): none; $props() without a type, a generic component, markup that does not parse: unknown', () => {
    expect(read('<p>no props</p>').props).toEqual({ kind: 'none' })
    expect(read('<script>let { a, b = 1 } = $props()</script>').props).toEqual({
      kind: 'unknown',
      reason: 'its $props() has no type',
    })
    expect(read('<script lang="ts" generics="T">let { item }: { item: T } = $props()</script>').props).toEqual({
      kind: 'unknown',
      reason: 'it is a generic component',
    })
    expect(read('<p>{</p>').props).toEqual({ kind: 'unknown', reason: 'it does not parse' })
  })
})

describe('svelteSidecar', () => {
  it("declares the component as Svelte's Component with its props, its local types exported", () => {
    const sidecar = svelteSidecar(
      {
        props: { kind: 'type', text: 'Props' },
        imports: ["import type { Theme } from './theme'"],
        declarations: ['interface Props { title: string; theme?: Theme }'],
      },
      'src/App.svelte',
    )
    expect(sidecar).toBe(
      [
        '// mariner-fe: src/App.svelte as svelte/compiler reads it (its props), for type generation only',
        "import type { Theme } from './theme'",
        'export interface Props { title: string; theme?: Theme }',
        "declare const __marinerComponent: import('svelte').Component<Props>",
        'export default __marinerComponent',
        '',
      ].join('\n'),
    )
  })

  it('none: no props; unknown: any props, with the reason', () => {
    expect(svelteSidecar({ props: { kind: 'none' }, imports: [], declarations: [] }, 'A.svelte')).toContain(
      "import('svelte').Component<Record<string, never>>",
    )
    const unknown = svelteSidecar(
      { props: { kind: 'unknown', reason: 'it is a generic component' }, imports: [], declarations: [] },
      'A.svelte',
    )
    expect(unknown).toContain(
      "// Props unknown: it is a generic component\ndeclare const __marinerComponent: import('svelte').Component<Record<string, any>>",
    )
  })
})
