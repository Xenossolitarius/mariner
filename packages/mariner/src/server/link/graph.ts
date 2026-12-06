/**
 * The strongly connected components of a directed graph (Tarjan's algorithm, without recursion: a build
 * can have long import chains). An edge `a → b` means a depends on b; the components come out with every
 * component after the ones it depends on, so they can be processed in that order.
 */
export const stronglyConnected = <T>(nodes: Iterable<T>, edges: (node: T) => Iterable<T>): T[][] => {
  const index = new Map<T, number>()
  const low = new Map<T, number>()
  const onStack = new Set<T>()
  const stack: T[] = []
  const components: T[][] = []
  let counter = 0

  for (const root of nodes) {
    if (index.has(root)) continue
    const work: { node: T; children: Iterator<T> }[] = []
    const enter = (node: T) => {
      index.set(node, counter)
      low.set(node, counter)
      counter++
      stack.push(node)
      onStack.add(node)
      work.push({ node, children: edges(node)[Symbol.iterator]() })
    }
    enter(root)
    while (work.length > 0) {
      const frame = work[work.length - 1]
      const next = frame.children.next()
      if (!next.done) {
        const child = next.value
        if (!index.has(child)) enter(child)
        else if (onStack.has(child)) low.set(frame.node, Math.min(low.get(frame.node)!, index.get(child)!))
        continue
      }
      work.pop()
      if (work.length > 0) {
        const parent = work[work.length - 1].node
        low.set(parent, Math.min(low.get(parent)!, low.get(frame.node)!))
      }
      if (low.get(frame.node) === index.get(frame.node)) {
        const component: T[] = []
        let member: T
        do {
          member = stack.pop()!
          onStack.delete(member)
          component.push(member)
        } while (member !== frame.node)
        components.push(component)
      }
    }
  }
  return components
}
