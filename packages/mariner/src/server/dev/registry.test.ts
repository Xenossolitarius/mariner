import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  type DevServerNote,
  devRegistryDir,
  devServerFinder,
  noteDevServer,
  pickDevServer,
  runningDevServers,
} from './registry'

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-registry-'))
})
afterEach(() => {
  vi.useRealTimers()
  fs.rmSync(dir, { recursive: true, force: true })
})

/** A process that ran and is gone: its pid */
const deadPid = () =>
  spawnSync(process.execPath, ['-e', 'console.log(process.pid)'], { encoding: 'utf8' }).stdout.trim()

const note = (over: Partial<DevServerNote>): DevServerNote => ({
  v: 1,
  pid: process.pid,
  url: 'http://localhost:3000',
  rootBase: '',
  cwd: '/work',
  started: 1,
  ...over,
})

describe('the dev servers’ notes', () => {
  it('is the user’s own dir in the temp dir', () => {
    expect(devRegistryDir('/tmp')).toBe(`/tmp/mariner-dev-${process.getuid!()}`)
  })

  it('notes this process whole (only its owner reads it) and removes the note once', () => {
    const remove = noteDevServer({ url: 'http://localhost:3000', rootBase: 'mfe', cwd: '/work/mfe' }, dir)
    const file = path.join(dir, `${process.pid}.json`)
    expect(fs.statSync(file).mode & 0o777).toBe(0o600)
    expect(fs.readdirSync(dir)).toEqual([`${process.pid}.json`])
    expect(runningDevServers(dir)).toEqual([
      {
        v: 1,
        pid: process.pid,
        url: 'http://localhost:3000',
        rootBase: 'mfe',
        cwd: '/work/mfe',
        started: expect.any(Number),
      },
    ])
    remove()
    remove()
    expect(fs.readdirSync(dir)).toEqual([])
    expect(runningDevServers(dir)).toEqual([])
  })

  it('notes nothing where it cannot write (the server runs as it would)', () => {
    const file = path.join(dir, 'file')
    fs.writeFileSync(file, '')
    const remove = noteDevServer({ url: 'http://localhost:3000', rootBase: '', cwd: '/' }, path.join(file, 'below'))
    expect(() => remove()).not.toThrow()
  })

  it('reads the running ones: a note its process left behind removed, other files ignored', () => {
    const gone = deadPid()
    fs.writeFileSync(path.join(dir, `${gone}.json`), JSON.stringify(note({ pid: Number(gone) })))
    fs.writeFileSync(path.join(dir, `${process.pid}.json`), JSON.stringify(note({})))
    fs.writeFileSync(path.join(dir, '7.json'), '{ broken')
    fs.writeFileSync(path.join(dir, '8.json'), JSON.stringify({ v: 2 }))
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'other')
    expect(runningDevServers(dir)).toEqual([note({})])
    expect(fs.existsSync(path.join(dir, `${gone}.json`))).toBe(false)
    expect(runningDevServers(path.join(dir, 'none'))).toEqual([])
  })

  it('picks the one with the caller’s root base, then the nearest working directory, then the newest', () => {
    const near = note({ pid: 1, cwd: '/work/shop/mfe', started: 1 })
    const far = note({ pid: 2, cwd: '/elsewhere', started: 9 })
    const newer = note({ pid: 3, cwd: '/work/shop/other', started: 5 })
    const based = note({ pid: 4, cwd: '/elsewhere', rootBase: 'mfe', started: 0 })
    expect(pickDevServer([far, near], { cwd: '/work/shop/web' })).toBe(near)
    expect(pickDevServer([near, far, newer], { cwd: '/work/shop/web' })).toBe(newer)
    expect(pickDevServer([near, far, based], { cwd: '/work/shop/web', rootBase: '/mfe/' })).toBe(based)
    expect(pickDevServer([near, based], { cwd: '/work/shop/web', rootBase: 'other' })).toBe(near)
    expect(pickDevServer([], { cwd: '/' })).toBeUndefined()
  })

  it('finds again two seconds later: a sail dev started after the app is found', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const find = devServerFinder({ cwd: '/work', dir })
    expect(find()).toBeUndefined()
    const remove = noteDevServer({ url: 'http://localhost:3001', rootBase: '', cwd: '/work' }, dir)
    expect(find()).toBeUndefined()
    vi.advanceTimersByTime(2000)
    expect(find()?.url).toBe('http://localhost:3001')
    // Another root base asked: found at once
    remove()
    expect(find()?.url).toBe('http://localhost:3001')
    expect(find('mfe')).toBeUndefined()
  })
})
