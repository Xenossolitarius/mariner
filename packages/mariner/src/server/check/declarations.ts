import { NAVIGATOR_MODULE_PREFIX } from '../../constants'
import type { Parser } from '../link/specifiers'

// What an app's declarations say about other apps, read with Rolldown's parser: the `navigator:{app}` modules they name
// (`sail build --types` keeps those apps' declarations too, `sail check --types` resolves them), and what TypeScript
// compares by declaration and not by shape

/** A text between two offsets replaced by another */
type Edit = { start: number; end: number; text: string }

export type Declarations = {
  /** Each `navigator:{app}` named (`from`, `import(…)`, a bare import), as the offsets of the name between its quotes */
  references: { start: number; end: number; app: string }[]
  /**
   * What makes a class or a symbol comparable by its shape. TypeScript takes two declarations of a class with a private
   * or protected member, or of a `unique symbol`, for two types whatever they hold, and the check always has two: a
   * private member goes (no app can use it), a protected one counts as public, a `unique symbol` as a `symbol`
   */
  structural: Edit[]
}

type Node = { type: string; start: number; end: number; [key: string]: unknown }

const isNode = (value: unknown): value is Node =>
  !!value && typeof value === 'object' && typeof (value as { type?: unknown }).type === 'string'

/** The string a node names its module by: an import's or re-export's `source`, `import("…")`'s, `require("…")`'s */
const moduleOf = (node: Node) =>
  node.type === 'TSExternalModuleReference' ? node.expression : (node.source as unknown)

const classMemberEdit = (text: string, member: Node): Edit | null => {
  const key = member.key as Node | undefined
  // A constructor's accessibility is compared by what it is: kept
  if (member.kind === 'constructor') return null
  if (member.accessibility === 'private' || key?.type === 'PrivateIdentifier') {
    return { start: member.start, end: member.end, text: '' }
  }
  if (member.accessibility === 'protected' && key) {
    const modifiers = text.slice(member.start, key.start)
    return { start: member.start, end: key.start, text: modifiers.replace(/\bprotected\s+/, '') }
  }
  return null
}

/** Reads declarations: a module's (`navigator-[hash].d.ts`) or a `declare module` block. Nothing for a text that does not parse */
export const readDeclarations = (parser: Parser, text: string): Declarations => {
  const found: Declarations = { references: [], structural: [] }
  const { program, errors } = parser('navigator.d.ts', text)
  if (errors.length > 0) return found
  const stack: unknown[] = [program]
  while (stack.length > 0) {
    const node = stack.pop()
    if (Array.isArray(node)) {
      stack.push(...(node as unknown[]))
      continue
    }
    if (!isNode(node)) continue
    const source = moduleOf(node)
    if (isNode(source) && typeof source.value === 'string' && source.value.startsWith(NAVIGATOR_MODULE_PREFIX)) {
      const app = source.value.slice(NAVIGATOR_MODULE_PREFIX.length)
      found.references.push({ start: source.start + 1, end: source.end - 1, app })
    }
    if (node.type === 'ClassBody') {
      for (const member of node.body as Node[]) {
        const edit = classMemberEdit(text, member)
        if (edit) found.structural.push(edit)
      }
    } else if (node.type === 'TSTypeOperator' && node.operator === 'unique') {
      found.structural.push({ start: node.start, end: node.end, text: 'symbol' })
    }
    stack.push(...Object.values(node))
  }
  return found
}

/** The apps declarations name, sorted */
export const appsNamed = ({ references }: Declarations) => [...new Set(references.map(({ app }) => app))].sort()

/**
 * Declarations as the check compares them: classes and symbols by their shape, each `navigator:{app}` the module
 * `moduleFor` gives it (null: left as it is, which resolves to nothing: `any`)
 */
export const rewriteDeclarations = (
  text: string,
  { references, structural }: Declarations,
  moduleFor: (app: string) => string | null,
) => {
  const named = references.flatMap(({ start, end, app }): Edit[] => {
    const module = moduleFor(app)
    return module === null ? [] : [{ start, end, text: module }]
  })
  // A name inside a private member goes with it
  const edits = [...structural, ...named.filter((edit) => !structural.some((one) => holds(one, edit)))]
  let rewritten = text
  for (const edit of edits.sort((a, b) => b.start - a.start)) {
    rewritten = rewritten.slice(0, edit.start) + edit.text + rewritten.slice(edit.end)
  }
  return rewritten
}

const holds = (outer: Edit, inner: Edit) => outer.start <= inner.start && inner.end <= outer.end
