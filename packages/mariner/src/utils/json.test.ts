import { describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import { getJSON, readJsonSync } from './json'

vi.mock('node:fs')
vi.mock('node:fs/promises')

describe('getJSON', () => {
  it('parses and returns valid JSON from a file', async () => {
    vi.mocked(fsp.readFile).mockResolvedValue('{"name": "test", "version": 1}')

    const result = await getJSON<{ name: string; version: number }>('/path/to/file.json')

    expect(result).toEqual({ name: 'test', version: 1 })
    expect(fsp.readFile).toHaveBeenCalledWith('/path/to/file.json', 'utf8')
  })

  it('returns null when the file does not exist', async () => {
    vi.mocked(fsp.readFile).mockRejectedValue(new Error('ENOENT'))

    await expect(getJSON('/nonexistent.json')).resolves.toBeNull()
  })

  it('returns null when file contains invalid JSON', async () => {
    vi.mocked(fsp.readFile).mockResolvedValue('not valid json{')

    await expect(getJSON('/bad.json')).resolves.toBeNull()
  })
})

describe('readJsonSync', () => {
  it('parses and returns valid JSON from a file', () => {
    vi.mocked(fs.readFileSync).mockReturnValue('{"items": [1,2,3]}')

    expect(readJsonSync<{ items: number[] }>('/data.json')).toEqual({ items: [1, 2, 3] })
    expect(fs.readFileSync).toHaveBeenCalledWith('/data.json', 'utf8')
  })

  it('returns null when the file does not exist', () => {
    vi.mocked(fs.readFileSync).mockImplementation(() => {
      throw new Error('ENOENT')
    })

    expect(readJsonSync('/nonexistent.json')).toBeNull()
  })

  it('returns null when file contains invalid JSON', () => {
    vi.mocked(fs.readFileSync).mockReturnValue('{invalid}')

    expect(readJsonSync('/bad.json')).toBeNull()
  })
})
