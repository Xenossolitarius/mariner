import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createWriter } from './writer'

let cwd: string

beforeEach(() => {
  cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-create-writer-')))
})
afterEach(() => {
  fs.rmSync(cwd, { recursive: true, force: true })
})

const at = (...parts: string[]) => path.join(cwd, ...parts)

describe('createWriter', () => {
  it('writes new files with their folders, and lists what it created', () => {
    const writer = createWriter()
    writer.create(at('app', 'src', 'App.vue'), '<template />')
    writer.create(at('app', 'package.json'), '{}')

    expect(fs.readFileSync(at('app', 'src', 'App.vue'), 'utf8')).toBe('<template />')
    expect(writer.created()).toEqual([
      at('app'),
      at('app', 'src'),
      at('app', 'src', 'App.vue'),
      at('app', 'package.json'),
    ])
  })

  it('never overwrites a file', () => {
    fs.writeFileSync(at('keep.txt'), 'mine')
    const writer = createWriter()
    expect(() => writer.create(at('keep.txt'), 'theirs')).toThrow(/EEXIST/)
    expect(fs.readFileSync(at('keep.txt'), 'utf8')).toBe('mine')
  })

  it('rolls back what it did: new files and folders removed, a replaced file restored', () => {
    fs.mkdirSync(at('apps'))
    fs.writeFileSync(at('fleet.config.json'), '{ "old": [] }')
    const writer = createWriter()
    writer.create(at('apps', 'new', 'src', 'app.ts'), 'x')
    writer.replace(at('fleet.config.json'), '{ "new": [] }')
    writer.replace(at('other.json'), '{}')
    expect(fs.readFileSync(at('fleet.config.json'), 'utf8')).toBe('{ "new": [] }')

    writer.rollback()

    expect(fs.readFileSync(at('fleet.config.json'), 'utf8')).toBe('{ "old": [] }')
    expect(fs.existsSync(at('other.json'))).toBe(false)
    expect(fs.existsSync(at('apps', 'new'))).toBe(false)
    // A folder that was there before stays
    expect(fs.existsSync(at('apps'))).toBe(true)
    expect(writer.created()).toEqual([])
  })

  it('leaves a folder that something else wrote into meanwhile', () => {
    const writer = createWriter()
    writer.create(at('app', 'a.txt'), 'a')
    fs.writeFileSync(at('app', 'b.txt'), 'b')
    writer.rollback()
    expect(fs.readdirSync(at('app'))).toEqual(['b.txt'])
  })
})
