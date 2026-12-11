/**
 * `.svelte` props for type generation: TypeScript 7 has no Svelte-aware declaration emit yet (`@golar/svelte` and
 * svelte2tsx drive TypeScript's JS API, which 7.0 does not have), so the app's own `svelte/compiler` parses each
 * component the navigator's declarations can come from, and a TypeScript sidecar (`App.svelte.ts`, in the
 * generator's temp dir, never next to the source) declares it as Svelte's `Component` with the props its
 * `$props()` declares. The sidecar copies the script blocks' imports and type declarations, so imported prop
 * types keep resolving through TypeScript
 */

/** A node of the compiler's script AST (ESTree with TypeScript's nodes), as much of it as this reads */
type AstNode = { type: string; start?: number; end?: number } & Record<string, unknown>

type ScriptBlock = { content: { body: unknown[] }; attributes: { name: string; value: unknown }[] }

/** What this needs of `svelte/compiler` (the app's own, loaded at run time) */
export type SvelteCompiler = {
  parse: (
    source: string,
    options: { modern: true; filename?: string },
  ) => { instance: ScriptBlock | null; module: ScriptBlock | null }
}

/**
 * A component's props: a type (`let { … }: Props = $props()`), none (no `$props()`), or unknown (any props: a
 * `$props()` without a type, a generic component, a component that does not parse)
 */
export type SvelteProps = { kind: 'type'; text: string } | { kind: 'none' } | { kind: 'unknown'; reason: string }

export type SvelteComponent = {
  props: SvelteProps
  /** The script blocks' import declarations, as written */
  imports: string[]
  /** Their top-level type declarations (type aliases, interfaces, enums, type re-exports), as written */
  declarations: string[]
}

const node = (value: unknown): AstNode | null =>
  value !== null && typeof value === 'object' && typeof (value as AstNode).type === 'string' ? (value as AstNode) : null

const nodes = (value: unknown): AstNode[] => (Array.isArray(value) ? value.map(node).filter((n) => n !== null) : [])

/** The compiler's offsets are the whole file's */
const textOf = (source: string, at: AstNode) => source.slice(at.start ?? 0, at.end ?? 0)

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

/** `$props()` itself (not `$props.id()`) */
const isPropsRune = (expression: AstNode | null) => {
  const callee = expression?.type === 'CallExpression' ? node(expression.callee) : null
  return callee?.type === 'Identifier' && callee.name === '$props'
}

/** The instance script's props: the declaration `$props()` initializes, and the type it is annotated with */
const instanceProps = (source: string, body: AstNode[]): SvelteProps => {
  for (const statement of body) {
    if (statement.type !== 'VariableDeclaration') continue
    for (const declarator of nodes(statement.declarations)) {
      if (!isPropsRune(node(declarator.init))) continue
      const annotation = node(node(node(declarator.id)?.typeAnnotation)?.typeAnnotation)
      return annotation
        ? { kind: 'type', text: textOf(source, annotation) }
        : { kind: 'unknown', reason: 'its $props() has no type' }
    }
  }
  return { kind: 'none' }
}

const hasAttribute = (block: ScriptBlock, name: string) => block.attributes.some((attribute) => attribute.name === name)

/** What a component declares: its props, and the imports and type declarations they may need */
export const readSvelteComponent = (compiler: SvelteCompiler, source: string, filename: string): SvelteComponent => {
  const unknown = (reason: string): SvelteComponent => ({
    props: { kind: 'unknown', reason },
    imports: [],
    declarations: [],
  })
  let parsed: ReturnType<SvelteCompiler['parse']>
  try {
    parsed = compiler.parse(source, { modern: true, filename })
  } catch {
    return unknown('it does not parse')
  }
  const imports: string[] = []
  const declarations: string[] = []
  let props: SvelteProps = { kind: 'none' }
  for (const block of [parsed.module, parsed.instance]) {
    if (!block) continue
    const body = nodes(block.content.body)
    for (const statement of body) {
      if (statement.type === 'ImportDeclaration') imports.push(textOf(source, statement))
      else if (isTypeDeclaration(statement)) declarations.push(textOf(source, statement))
    }
    if (block === parsed.instance) {
      // Its props may name the type parameters, which no sidecar can declare
      if (hasAttribute(block, 'generics')) return unknown('it is a generic component')
      props = instanceProps(source, body)
    }
  }
  return { props, imports, declarations }
}

/** A type declaration the sidecar exports: Svelte's `Component<Props>` keeps the name, which a declaration names */
const LOCAL_TYPE = /^(?:declare\s+)?(?:type|interface|enum|const\s+enum)\b/

/**
 * The sidecar of a component (`App.svelte.ts`): TypeScript that declares it as Svelte's `Component` with its
 * props, for type generation only. Its type declarations are exported (`Component<Props>` keeps the name `Props`,
 * so a navigator's declaration imports it from there). `relative` names the `.svelte` file in its header
 */
export const svelteSidecar = (component: SvelteComponent, relative: string) => {
  const { props } = component
  const lines = [
    `// mariner-fe: ${relative} as svelte/compiler reads it (its props), for type generation only`,
    ...component.imports,
    ...component.declarations.map((declaration) =>
      LOCAL_TYPE.test(declaration) ? `export ${declaration}` : declaration,
    ),
  ]
  // The props written in place (no alias of its own: the declaration names the component's type, or spells it out)
  let type: string
  switch (props.kind) {
    case 'type':
      type = props.text
      break
    case 'none':
      type = 'Record<string, never>'
      break
    case 'unknown':
      // Any props: what Svelte's `*.svelte` module declaration gives
      lines.push(`// Props unknown: ${props.reason}`)
      type = 'Record<string, any>'
      break
  }
  lines.push(
    `declare const __marinerComponent: import('svelte').Component<${type}>`,
    'export default __marinerComponent',
  )
  return `${lines.join('\n')}\n`
}
