import { describe, it, expect } from 'vitest'
import { stronglyConnected } from './graph'

const graph = (edges: Record<string, string[]>) => (node: string) => edges[node] ?? []

describe('stronglyConnected', () => {
  it('puts every node after the nodes it depends on', () => {
    const edges = { app: ['pinia', 'vue'], pinia: ['vue'], vue: [] }
    expect(stronglyConnected(['app', 'pinia', 'vue'], graph(edges))).toEqual([['vue'], ['pinia'], ['app']])
  })

  it('groups the nodes of a cycle, after what the cycle depends on', () => {
    const edges = { app: ['a'], a: ['b'], b: ['a', 'vue'], vue: [] }
    const components = stronglyConnected(['app', 'a', 'b', 'vue'], graph(edges))
    expect(components.map((component) => [...component].sort())).toEqual([['vue'], ['a', 'b'], ['app']])
  })

  it('gives a node that depends on itself a component of its own', () => {
    expect(stronglyConnected(['a'], graph({ a: ['a'] }))).toEqual([['a']])
  })

  it('handles long chains without recursion', () => {
    const nodes = Array.from({ length: 50_000 }, (_, i) => i)
    const components = stronglyConnected(nodes, (node) => (node + 1 < nodes.length ? [node + 1] : []))
    expect(components).toHaveLength(nodes.length)
    expect(components[0]).toEqual([nodes.length - 1])
    expect(components.at(-1)).toEqual([0])
  })
})
