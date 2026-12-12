/**
 * `.vue` props without a Vue-aware declaration emitter (TypeScript 7 without content mappers or Golar,
 * TypeScript 5/6 without vue-tsc): the app's `vue/compiler-sfc` parses each component the navigator's
 * declarations can come from, and a TypeScript sidecar (`App.vue.ts`, in the generator's temp dir, never next
 * to the source) declares the component with the props it found. The sidecar copies the blocks' imports and
 * type declarations, so imported prop types keep resolving through TypeScript
 */

/** A Babel AST node, as much of it as this reads */
type AstNode = { type: string; start?: number | null; end?: number | null } & Record<string, unknown>

type SfcBlock = { content: string; lang?: string; attrs: Record<string, string | true> }

/** What this needs of `vue/compiler-sfc` (the app's own, loaded at run time) */
export type CompilerSfc = {
  parse: (
    source: string,
    options: { filename: string },
  ) => { descriptor: { script: SfcBlock | null; scriptSetup: SfcBlock | null }; errors: unknown[] }
  babelParse: (code: string, options: { sourceType: 'module'; plugins: string[] }) => { program: { body: unknown[] } }
}

/**
 * A component's props: a type (`defineProps<T>()`, `withDefaults(defineProps<T>(), …)`), runtime options
 * (`defineProps({ … })`, `defineProps([…])`, the Options API's `props`), none, or unknown (any props: a
 * generic component, a default export it cannot read, an SFC that does not parse)
 */
export type VueProps =
  | { kind: 'type'; text: string }
  | { kind: 'runtime'; text: string }
  | { kind: 'none' }
  | { kind: 'unknown'; reason: string }

export type VueComponent = {
  props: VueProps
  /** The blocks' import declarations, as written */
  imports: string[]
  /** Their top-level type declarations (type aliases, interfaces, enums, type re-exports), as written */
  declarations: string[]
}

const node = (value: unknown): AstNode | null =>
  value !== null && typeof value === 'object' && typeof (value as AstNode).type === 'string' ? (value as AstNode) : null

const nodes = (value: unknown): AstNode[] => (Array.isArray(value) ? value.map(node).filter((n) => n !== null) : [])

const textOf = (code: string, at: AstNode) => code.slice(at.start ?? 0, at.end ?? 0)

/** A call of `name(…)` (the node itself), or null */
const callOf = (at: AstNode | null, name: string) =>
  at?.type === 'CallExpression' && node(at.callee)?.type === 'Identifier' && node(at.callee)?.name === name ? at : null

/** `defineProps(…)` in an expression: itself, or inside `withDefaults(defineProps(…), …)` */
const definePropsIn = (expression: AstNode | null): AstNode | null => {
  const props = callOf(expression, 'defineProps')
  if (props) return props
  const defaults = callOf(expression, 'withDefaults')
  return defaults ? definePropsIn(nodes(defaults.arguments)[0] ?? null) : null
}

/** Declarations that only declare types: a sidecar keeps them, so the props type can name them */
const TYPE_DECLARATIONS = new Set([
  'TSTypeAliasDeclaration',
  'TSInterfaceDeclaration',
  'TSEnumDeclaration',
  'TSModuleDeclaration',
])

const isTypeDeclaration = (statement: AstNode) => {
  if (TYPE_DECLARATIONS.has(statement.type)) return true
  if (statement.type !== 'ExportNamedDeclaration') return false
  const declaration = node(statement.declaration)
  // `export interface Props`, `export type { Props } from './props'`
  return declaration ? TYPE_DECLARATIONS.has(declaration.type) : statement.exportKind === 'type'
}

/** A script setup's props: the `defineProps` call of a top-level statement */
const setupProps = (code: string, body: AstNode[]): VueProps => {
  for (const statement of body) {
    const expressions =
      statement.type === 'ExpressionStatement'
        ? [node(statement.expression)]
        : statement.type === 'VariableDeclaration'
          ? nodes(statement.declarations).map((declarator) => node(declarator.init))
          : []
    for (const expression of expressions) {
      const call = definePropsIn(expression)
      if (!call) continue
      // Babel 7 calls them typeParameters, Babel 8 typeArguments
      const typeArgument = nodes((node(call.typeParameters) ?? node(call.typeArguments))?.params)[0]
      if (typeArgument) return { kind: 'type', text: textOf(code, typeArgument) }
      const argument = nodes(call.arguments)[0]
      return argument ? { kind: 'runtime', text: textOf(code, argument) } : { kind: 'none' }
    }
  }
  return { kind: 'none' }
}

/** `{ props: … }`'s value in an object literal (null: it has none) */
const propsOption = (code: string, object: AstNode): VueProps => {
  for (const property of nodes(object.properties)) {
    if (property.type !== 'ObjectProperty' || property.computed) continue
    const key = node(property.key)
    const name = key?.type === 'Identifier' ? key.name : key?.type === 'StringLiteral' ? key.value : undefined
    if (name === 'props') return { kind: 'runtime', text: textOf(code, node(property.value)!) }
  }
  return { kind: 'none' }
}

/** The Options API's props: `export default { props }` or `export default defineComponent({ props })` */
const optionsProps = (code: string, body: AstNode[]): VueProps => {
  const exported = body.find((statement) => statement.type === 'ExportDefaultDeclaration')
  if (!exported) return { kind: 'none' }
  let declaration = node(exported.declaration)
  // `export default { … } satisfies Component`, `as Component`
  while (
    declaration &&
    ['TSAsExpression', 'TSSatisfiesExpression', 'ParenthesizedExpression'].includes(declaration.type)
  ) {
    declaration = node(declaration.expression)
  }
  if (declaration?.type === 'ObjectExpression') return propsOption(code, declaration)
  const defined = callOf(declaration, 'defineComponent')
  if (defined) {
    const options = nodes(defined.arguments)[0]
    if (options?.type === 'ObjectExpression') return propsOption(code, options)
  }
  return { kind: 'unknown', reason: 'its default export is not an options object' }
}

const parserPlugins = (block: SfcBlock) => {
  const lang = block.lang ?? 'js'
  return [
    ...(lang === 'ts' || lang === 'tsx' ? ['typescript'] : []),
    ...(lang === 'tsx' || lang === 'jsx' ? ['jsx'] : []),
  ]
}

/** What a component declares: its props, and the imports and type declarations they may need */
export const readVueComponent = (sfc: CompilerSfc, source: string, filename: string): VueComponent => {
  const unknown = (reason: string): VueComponent => ({
    props: { kind: 'unknown', reason },
    imports: [],
    declarations: [],
  })
  let descriptor: ReturnType<CompilerSfc['parse']>['descriptor']
  try {
    const parsed = sfc.parse(source, { filename })
    if (parsed.errors.length > 0) return unknown('it does not parse')
    descriptor = parsed.descriptor
  } catch {
    return unknown('it does not parse')
  }
  const imports: string[] = []
  const declarations: string[] = []
  let props: VueProps = { kind: 'none' }
  for (const block of [descriptor.script, descriptor.scriptSetup]) {
    if (!block) continue
    let body: AstNode[]
    try {
      body = nodes(sfc.babelParse(block.content, { sourceType: 'module', plugins: parserPlugins(block) }).program.body)
    } catch {
      return unknown('its script does not parse')
    }
    for (const statement of body) {
      if (statement.type === 'ImportDeclaration') imports.push(textOf(block.content, statement))
      else if (isTypeDeclaration(statement)) declarations.push(textOf(block.content, statement))
    }
    if (block === descriptor.scriptSetup) {
      // Its props may name the type parameters, which no sidecar can declare; the types it exports stay
      props = block.attrs.generic
        ? { kind: 'unknown', reason: 'it is a generic component' }
        : setupProps(block.content, body)
    } else if (!descriptor.scriptSetup) {
      props = optionsProps(block.content, body)
    }
  }
  return { props, imports, declarations }
}

/**
 * The sidecar of a component (`App.vue.ts`): TypeScript that declares it with its props, for type generation
 * only. `relative` names the `.vue` file in its header
 */
export const vueSidecar = (component: VueComponent, relative: string) => {
  const { props } = component
  const lines = [
    `// mariner-fe: ${relative} as @vue/compiler-sfc reads it (its props), for type generation only`,
    ...(props.kind === 'runtime' ? ["import { defineComponent as __marinerDefineComponent } from 'vue'"] : []),
    ...component.imports,
    ...component.declarations,
  ]
  switch (props.kind) {
    case 'type':
      lines.push(
        `type __MarinerProps = ${props.text}`,
        "declare const __marinerComponent: import('vue').DefineComponent<__MarinerProps>",
        'export default __marinerComponent',
      )
      break
    case 'runtime':
      lines.push(`export default __marinerDefineComponent({ props: ${props.text} })`)
      break
    case 'none':
      lines.push(
        "declare const __marinerComponent: import('vue').DefineComponent<{}>",
        'export default __marinerComponent',
      )
      break
    case 'unknown':
      // Any props (`createVueNavigator` makes it `AnyProps`): what the shim gave
      lines.push(
        `// Props unknown: ${props.reason}`,
        'declare const __marinerComponent: any',
        'export default __marinerComponent',
      )
      break
  }
  return `${lines.join('\n')}\n`
}
