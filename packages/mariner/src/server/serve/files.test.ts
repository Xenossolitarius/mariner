import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { bundledFiles, insideDist, readJson } from './files'
import { createMarinerHandler } from './mariner-handler'
import { nodeFiles } from './node-files'

describe('bundledFiles', () => {
  it('reads each file once, as the bundler inlined it (text, bytes or a module default)', async () => {
    let loads = 0
    const files = bundledFiles({
      'app1/navigator.js': { size: 4, etag: 'aaaa', load: async () => (loads++, 'text') },
      'app1/logo.png': { size: 2, etag: 'bbbb', load: async () => ({ default: new Uint8Array([1, 2]) }) },
      'app1/manifest.json': { size: 9, etag: 'cccc', load: async () => ({ default: '{"a": 1}' }) },
      '_releases/app1/v1/cargo.js': { size: 1, etag: 'dddd' },
    })
    expect(new TextDecoder().decode((await files.read('app1/navigator.js'))!)).toBe('text')
    await files.read('app1/navigator.js')
    expect(loads).toBe(1)
    expect(await files.read('app1/logo.png')).toEqual(new Uint8Array([1, 2]))
    expect(await readJson(files, 'app1/manifest.json')).toEqual({ a: 1 })
    // Known by its tag alone: there, never read
    expect(await files.stat('_releases/app1/v1/cargo.js')).toEqual({ size: 1, etag: 'dddd' })
    expect(await files.read('_releases/app1/v1/cargo.js')).toBeNull()
    expect(await files.stat('app1/navigator.js')).toEqual({ size: 4, etag: 'aaaa' })
    expect(await files.stat('app1')).toBeNull()
    expect(await files.read('nope.js')).toBeNull()
    expect(await files.read('constructor')).toBeNull()
  })

  it('lists the directories the paths make', async () => {
    const entry = { size: 0, etag: 'x', load: async () => '' }
    const files = bundledFiles({ 'a/b/c.js': entry, 'a/d.js': entry, 'e.js': entry })
    expect(await files.list('')).toEqual(['a', 'e.js'])
    expect(await files.list('a')).toEqual(['b', 'd.js'])
    expect(await files.list('a/b')).toEqual(['c.js'])
    expect(await files.list('x')).toEqual([])
  })
})

describe('insideDist', () => {
  it('normalizes a path inside the dir, and refuses one that leaves it or is the dir', () => {
    expect(insideDist('app1', '../chunks/a.js')).toBe('chunks/a.js')
    expect(insideDist('/app1/./navigator.js')).toBe('app1/navigator.js')
    expect(insideDist('app1', '../../secret')).toBeNull()
    expect(insideDist('..')).toBeNull()
    expect(insideDist('app1/..')).toBeNull()
    expect(insideDist('')).toBeNull()
  })
})

describe('nodeFiles', () => {
  it('reads a dir on disk, with a tag that follows the content, and nothing outside it', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-node-files-')))
    try {
      fs.mkdirSync(path.join(root, 'dist/app1'), { recursive: true })
      fs.writeFileSync(path.join(root, 'dist/app1/navigator.js'), 'one')
      fs.writeFileSync(path.join(root, 'secret.txt'), 'secret')
      const files = nodeFiles(path.join(root, 'dist'))
      const first = await files.stat('app1/navigator.js')
      expect(first).toEqual({ size: 3, etag: expect.stringMatching(/^[\w-]{8}$/) })
      expect(new TextDecoder().decode((await files.read('app1/navigator.js'))!)).toBe('one')
      fs.writeFileSync(path.join(root, 'dist/app1/navigator.js'), 'three')
      expect((await files.stat('app1/navigator.js'))!.etag).not.toBe(first!.etag)
      expect(await files.read('../secret.txt')).toBeNull()
      expect(await files.stat('app1')).toBeNull()
      expect(await files.list('')).toEqual(['app1'])
      expect(await files.list('nope')).toEqual([])
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('keeps the content-hashed files the handler names in memory, within maxBytes', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-node-files-')))
    try {
      const dist = path.join(root, 'dist')
      fs.mkdirSync(path.join(dist, 'app1'), { recursive: true })
      for (const name of ['a-1.js', 'b-2.js', 'navigator.js']) fs.writeFileSync(path.join(dist, 'app1', name), name)
      const files = nodeFiles(dist, { maxBytes: 12 })
      files.immutable!(new Set(['app1/a-1.js', 'app1/b-2.js']))
      const text = async (file: string) => new TextDecoder().decode((await files.read(file))!)
      const info = await files.stat('app1/a-1.js')
      expect(await text('app1/a-1.js')).toBe('a-1.js')
      // Read once: the disk is not asked again for a content-hashed file
      fs.writeFileSync(path.join(dist, 'app1/a-1.js'), 'changed')
      fs.writeFileSync(path.join(dist, 'app1/navigator.js'), 'changed')
      expect(await text('app1/a-1.js')).toBe('a-1.js')
      expect(await files.stat('app1/a-1.js')).toEqual(info)
      // Any other file is read again
      expect(await text('app1/navigator.js')).toBe('changed')
      // 6 + 6 bytes fit in 12: both kept
      expect(await text('app1/b-2.js')).toBe('b-2.js')
      fs.writeFileSync(path.join(dist, 'app1/b-2.js'), 'changed')
      expect(await text('app1/a-1.js')).toBe('a-1.js')
      expect(await text('app1/b-2.js')).toBe('b-2.js')
      // No longer named: read from the disk again
      files.immutable!(new Set(['app1/b-2.js']))
      expect(await text('app1/a-1.js')).toBe('changed')
      expect((await files.stat('app1/a-1.js'))!.etag).not.toBe(info!.etag)
      // Past maxBytes, the least recently read goes first
      const small = nodeFiles(dist, { maxBytes: 10 })
      small.immutable!(new Set(['app1/a-1.js', 'app1/navigator.js']))
      fs.writeFileSync(path.join(dist, 'app1/a-1.js'), 'a-1.js')
      expect(await small.read('app1/a-1.js')).not.toBeNull()
      expect(await small.read('app1/navigator.js')).not.toBeNull() // 6 + 7 bytes: a-1.js dropped
      fs.writeFileSync(path.join(dist, 'app1/a-1.js'), 'third')
      fs.writeFileSync(path.join(dist, 'app1/navigator.js'), 'third')
      expect(new TextDecoder().decode((await small.read('app1/navigator.js'))!)).toBe('changed')
      expect(new TextDecoder().decode((await small.read('app1/a-1.js'))!)).toBe('third')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('keeps the other files from one reading of the dir to the next, once the handler reads it again', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-node-files-')))
    try {
      const dist = path.join(root, 'dist')
      fs.mkdirSync(path.join(dist, 'app1'), { recursive: true })
      const navigator = path.join(dist, 'app1/navigator.js')
      fs.writeFileSync(navigator, 'one')
      const files = nodeFiles(dist)
      const text = async () => new TextDecoder().decode((await files.read('app1/navigator.js'))!)
      files.reading!()
      const first = await files.stat('app1/navigator.js')
      expect(await text()).toBe('one')
      // Changed on disk: the same stat and bytes until the next reading (one consistent answer: tag and bytes)
      fs.writeFileSync(navigator, 'two!')
      expect(await files.stat('app1/navigator.js')).toEqual(first)
      expect(await text()).toBe('one')
      files.reading!()
      expect(await text()).toBe('two!')
      expect(await files.stat('app1/navigator.js')).toEqual({ size: 4, etag: expect.not.stringMatching(first!.etag) })
      // Gone: not there after the next reading
      fs.rmSync(navigator)
      files.reading!()
      expect(await files.stat('app1/navigator.js')).toBeNull()
      expect(await files.read('app1/navigator.js')).toBeNull()
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('createMarinerHandler on disk', () => {
  it('reads {dist}/{rootBase}, as sail serve --dist --rootBase does', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-handler-dist-')))
    try {
      fs.mkdirSync(path.join(root, 'dist/cdn/app1'), { recursive: true })
      fs.writeFileSync(path.join(root, 'dist/cdn/app1/navigator.js'), 'export const navigator = {}\n')
      const handler = createMarinerHandler({ dist: path.join(root, 'dist'), rootBase: 'cdn' })
      const response = await handler(new Request('http://localhost/cdn/app1/navigator.js'))
      expect(response.status).toBe(200)
      expect(await response.text()).toBe('export const navigator = {}\n')
      expect((await handler(new Request('http://localhost/app1/navigator.js'))).status).toBe(404)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})
