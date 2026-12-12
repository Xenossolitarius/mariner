import { describe, it, expect, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import { entriesIn } from './read-dir'

afterEach(() => vi.restoreAllMocks())

describe('entriesIn', () => {
  it("gives a dir's entries by name, whatever order the runtime reads them in", () => {
    const entry = (name: string) => ({ name }) as fs.Dirent
    const read = vi.spyOn(fs, 'readdirSync') as unknown as { mockReturnValue: (entries: fs.Dirent[]) => void }
    read.mockReturnValue([entry('shop'), entry('_shared'), entry('cart'), entry('Zed')])
    expect(entriesIn('/dist').map(({ name }) => name)).toEqual(['Zed', '_shared', 'cart', 'shop'])
  })
})
