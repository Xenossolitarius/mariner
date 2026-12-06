import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CHOICES_FILE, readChoices, saveChoices } from './choices'

let cwd: string

beforeEach(() => {
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'sail-choices-'))
})

afterEach(() => {
  fs.rmSync(cwd, { recursive: true, force: true })
})

describe('choices', () => {
  it('are none before anything was saved', () => {
    expect(readChoices(cwd)).toEqual({ commands: {} })
  })

  it('are saved per command under node_modules/.mariner, with the last command of the guided flow', () => {
    saveChoices('dev', { fleet: 'shared-vue', port: 3001 }, { cwd, last: true })
    saveChoices('build', { navigator: ['app1'] }, { cwd })

    expect(CHOICES_FILE).toBe(path.join('node_modules', '.mariner', 'sail-choices.json'))
    expect(fs.existsSync(path.join(cwd, CHOICES_FILE))).toBe(true)
    expect(readChoices(cwd)).toEqual({
      last: 'dev',
      commands: { dev: { fleet: 'shared-vue', port: 3001 }, build: { navigator: ['app1'] } },
    })
  })

  it('merge into the ones before; undefined forgets one', () => {
    saveChoices('dev', { fleet: 'shared-vue', port: 3001 }, { cwd })
    saveChoices('dev', { fleet: undefined, navigator: ['app1'] }, { cwd })
    expect(readChoices(cwd).commands.dev).toEqual({ port: 3001, navigator: ['app1'] })
  })

  it('ignore a file that is not valid', () => {
    fs.mkdirSync(path.join(cwd, 'node_modules', '.mariner'), { recursive: true })
    fs.writeFileSync(path.join(cwd, CHOICES_FILE), '{ nope')
    expect(readChoices(cwd)).toEqual({ commands: {} })

    fs.writeFileSync(path.join(cwd, CHOICES_FILE), JSON.stringify({ last: 3, commands: { dev: 'x', build: {} } }))
    expect(readChoices(cwd)).toEqual({ last: undefined, commands: { build: {} } })
  })
})
