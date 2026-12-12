import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { type CompilerSfc, readVueComponent, vueSidecar } from './vue-props'

// The real compiler (vue is a devDependency): what an app's vue/compiler-sfc gives
const sfc = createRequire(import.meta.url)('vue/compiler-sfc') as CompilerSfc
const read = (source: string) => readVueComponent(sfc, source, '/app/src/Comp.vue')

describe('readVueComponent', () => {
  it('<script setup> with defineProps<T>(): the type as written', () => {
    const component = read(`<script setup lang="ts">
defineProps<{ title?: string; count: number }>()
</script>`)
    expect(component.props).toEqual({ kind: 'type', text: '{ title?: string; count: number }' })
  })

  it('a props variable, withDefaults, and a local interface it names (kept for the sidecar)', () => {
    const component = read(`<script setup lang="ts">
import { ref } from 'vue'
export interface Props { label: string; size?: 'sm' | 'lg' }
const props = withDefaults(defineProps<Props>(), { size: 'sm' })
const open = ref(false)
</script>`)
    expect(component.props).toEqual({ kind: 'type', text: 'Props' })
    expect(component.imports).toEqual(["import { ref } from 'vue'"])
    expect(component.declarations).toEqual(["export interface Props { label: string; size?: 'sm' | 'lg' }"])
  })

  it('imported prop types: the imports are copied, so TypeScript resolves them from the sidecar', () => {
    const component = read(`<script setup lang="ts">
import type { Theme } from '../theme'
import Child from './Child.vue'
type Local = { theme: Theme }
defineProps<Local & { child?: boolean }>()
</script>`)
    expect(component.props).toEqual({ kind: 'type', text: 'Local & { child?: boolean }' })
    expect(component.imports).toEqual(["import type { Theme } from '../theme'", "import Child from './Child.vue'"])
    expect(component.declarations).toEqual(['type Local = { theme: Theme }'])
  })

  it('runtime-declared props in <script setup>: an object or an array', () => {
    expect(
      read(
        `<script setup>\nconst props = defineProps({ title: String, count: { type: Number, required: true } })\n</script>`,
      ).props,
    ).toEqual({
      kind: 'runtime',
      text: '{ title: String, count: { type: Number, required: true } }',
    })
    expect(read(`<script setup>\ndefineProps(['a', 'b'])\n</script>`).props).toEqual({
      kind: 'runtime',
      text: "['a', 'b']",
    })
  })

  it('the Options API: props of export default { … } or defineComponent({ … })', () => {
    expect(read(`<script>\nexport default { name: 'X', props: { title: String } }\n</script>`).props).toEqual({
      kind: 'runtime',
      text: '{ title: String }',
    })
    const defined = read(`<script lang="ts">
import { defineComponent, type PropType } from 'vue'
import type { Theme } from './theme'
export default defineComponent({ props: { theme: String as PropType<Theme> } })
</script>`)
    expect(defined.props).toEqual({ kind: 'runtime', text: '{ theme: String as PropType<Theme> }' })
    expect(defined.imports).toHaveLength(2)
    expect(read(`<script>\nexport default { name: 'X' }\n</script>`).props).toEqual({ kind: 'none' })
  })

  it('a <script> next to <script setup>: its imports and types count, its default export does not', () => {
    const component = read(`<script lang="ts">
export type Size = 'sm' | 'lg'
export default { inheritAttrs: false }
</script>
<script setup lang="ts">
defineProps<{ size: Size }>()
</script>`)
    expect(component.props).toEqual({ kind: 'type', text: '{ size: Size }' })
    expect(component.declarations).toEqual(["export type Size = 'sm' | 'lg'"])
  })

  it('no props: none; what it cannot read: unknown (any props, as the shim gave)', () => {
    expect(read('<template><div /></template>').props).toEqual({ kind: 'none' })
    expect(read('<script setup lang="ts">\nconst x = 1\n</script>').props).toEqual({ kind: 'none' })
    expect(read('<script setup lang="ts" generic="T">\ndefineProps<{ items: T[] }>()\n</script>').props).toEqual({
      kind: 'unknown',
      reason: 'it is a generic component',
    })
    // The types it exports stay, for the components that import them
    expect(
      read(
        '<script lang="ts">\nexport interface Own { tone: string }\n</script>\n<script setup lang="ts" generic="T">\nimport type { A } from \'./a\'\ndefineProps<Own & A & { items: T[] }>()\n</script>',
      ),
    ).toEqual({
      props: { kind: 'unknown', reason: 'it is a generic component' },
      imports: ["import type { A } from './a'"],
      declarations: ['export interface Own { tone: string }'],
    })
    expect(read('<script>\nexport default make()\n</script>').props.kind).toBe('unknown')
    expect(read('<script setup lang="ts">\nconst = \n</script>').props).toEqual({
      kind: 'unknown',
      reason: 'its script does not parse',
    })
    expect(read('<template><div></template>').props.kind).toBe('unknown')
  })
})

describe('vueSidecar', () => {
  it('a typed component: DefineComponent of the props type, after the imports and declarations it needs', () => {
    const sidecar = vueSidecar(
      {
        props: { kind: 'type', text: 'Props' },
        imports: ["import type { Theme } from './theme'"],
        declarations: ['interface Props { theme: Theme }'],
      },
      'src/Comp.vue',
    )
    expect(sidecar).toBe(
      [
        '// mariner-fe: src/Comp.vue as @vue/compiler-sfc reads it (its props), for type generation only',
        "import type { Theme } from './theme'",
        'interface Props { theme: Theme }',
        'type __MarinerProps = Props',
        "declare const __marinerComponent: import('vue').DefineComponent<__MarinerProps>",
        'export default __marinerComponent',
        '',
      ].join('\n'),
    )
  })

  it('runtime props: defineComponent with them, so Vue infers their types', () => {
    const sidecar = vueSidecar(
      { props: { kind: 'runtime', text: '{ count: Number }' }, imports: [], declarations: [] },
      'X.vue',
    )
    expect(sidecar).toContain("import { defineComponent as __marinerDefineComponent } from 'vue'")
    expect(sidecar).toContain('export default __marinerDefineComponent({ props: { count: Number } })')
  })

  it('no props: an empty props object; unknown: any (with why)', () => {
    expect(vueSidecar({ props: { kind: 'none' }, imports: [], declarations: [] }, 'X.vue')).toContain(
      "import('vue').DefineComponent<{}>",
    )
    const unknown = vueSidecar(
      { props: { kind: 'unknown', reason: 'it is a generic component' }, imports: [], declarations: [] },
      'X.vue',
    )
    expect(unknown).toContain('// Props unknown: it is a generic component')
    expect(unknown).toContain('declare const __marinerComponent: any')
  })
})
