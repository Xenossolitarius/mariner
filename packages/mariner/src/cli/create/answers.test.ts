import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ScannedApp } from '../../setup/names'
import {
  type CreateWorkspace,
  defaultDir,
  defaultParent,
  dirProblem,
  fleetNameProblem,
  nameProblem,
  relativeDir,
  sharedProblem,
} from './answers'

let cwd: string

beforeEach(() => {
  cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-create-answers-')))
})
afterEach(() => {
  fs.rmSync(cwd, { recursive: true, force: true })
})

const app = (name: string, folder: string): ScannedApp => ({
  name,
  folder,
  root: path.join(cwd, folder),
  configPath: path.join(cwd, folder, 'mariner.config.ts'),
  hasNavigator: true,
})

const workspace = (apps: ScannedApp[] = []): CreateWorkspace => ({
  cwd,
  apps,
  fleets: null,
  parent: defaultParent(cwd, apps),
})

describe('nameProblem', () => {
  it('takes lowercase letters, digits, - and _ (a package name, a folder and a URL at once)', () => {
    for (const name of ['app', 'my-app', 'app_2', '2fa', 'a']) expect(nameProblem(name, [])).toBeUndefined()
    for (const name of ['', 'My-App', '-app', '_app', 'my app', 'app.js', '@scope/app', 'app/x', 'node_modules']) {
      expect(nameProblem(name, [])).toMatch(/^An app name is lowercase letters/)
    }
    expect(nameProblem('a'.repeat(215), [])).toMatch(/^An app name/)
  })

  it("refuses a name an app has, naming that app's folder", () => {
    expect(nameProblem('app1', [app('app1', 'playground/app1')])).toBe(
      'There is an app named app1 already (playground/app1)',
    )
  })
})

describe('fleetNameProblem', () => {
  it('takes the same names as apps, unless fleet.config.json has the fleet', () => {
    expect(fleetNameProblem('web', null)).toBeUndefined()
    expect(fleetNameProblem('Web', null)).toMatch(/^A fleet name is/)
    expect(fleetNameProblem('web', { web: { apps: [], mode: 'shared' } })).toBe(
      'fleet.config.json has a fleet named web already: join it with --fleet web',
    )
  })
})

describe('sharedProblem', () => {
  it('names the first entry that is no package name', () => {
    expect(sharedProblem(['vue', 'pinia', '@vue/devtools-api', 'react-dom'])).toBeUndefined()
    expect(sharedProblem(['vue', 'Vue Router', 'x'])).toBe('"Vue Router" is no package name')
    expect(sharedProblem(['@scope'])).toBe('"@scope" is no package name')
  })
})

describe('defaultParent / defaultDir', () => {
  it('puts a new app next to most of the others, inside the working directory', () => {
    const apps = [app('a', 'playground/a'), app('b', 'playground/b'), app('c', 'apps/c')]
    expect(defaultParent(cwd, apps)).toBe(path.join(cwd, 'playground'))
    expect(defaultDir(workspace(apps), 'new')).toBe(path.join(cwd, 'playground', 'new'))
  })

  it('breaks a tie by name, ignores apps outside, and falls back to the working directory', () => {
    expect(defaultParent(cwd, [app('a', 'b/a'), app('c', 'a/c')])).toBe(path.join(cwd, 'a'))
    // An app in the working directory itself has its parent outside
    expect(defaultParent(cwd, [app('solo', '.')])).toBe(cwd)
    expect(defaultParent(cwd, [])).toBe(cwd)
    const outside: ScannedApp = { ...app('x', 'x'), root: path.join(path.dirname(cwd), 'elsewhere', 'x') }
    expect(defaultParent(cwd, [outside])).toBe(cwd)
  })
})

describe('dirProblem', () => {
  it('takes a new folder, or an empty one, inside the working directory', () => {
    expect(dirProblem(path.join(cwd, 'apps', 'new'), workspace())).toBeUndefined()
    fs.mkdirSync(path.join(cwd, 'empty'))
    expect(dirProblem(path.join(cwd, 'empty'), workspace())).toBeUndefined()
  })

  it('refuses a folder outside, in node_modules or dist, or inside an app', () => {
    expect(dirProblem(path.join(cwd, '..', 'elsewhere'), workspace())).toBe(
      `The app goes inside ${cwd}, where sail finds apps`,
    )
    expect(dirProblem(path.join(cwd, 'node_modules', 'x'), workspace())).toMatch(/^Not in node_modules or dist/)
    expect(dirProblem(path.join(cwd, 'dist', 'x'), workspace())).toMatch(/^Not in node_modules or dist/)
    // A folder named dist further down is fine: discovery skips only the top one
    expect(dirProblem(path.join(cwd, 'apps', 'dist'), workspace())).toBeUndefined()
    expect(
      dirProblem(path.join(cwd, 'playground', 'app1', 'nested'), workspace([app('app1', 'playground/app1')])),
    ).toBe('That is inside the app app1 (playground/app1): pick a folder next to it')
  })

  it('never takes a folder (or a file) that has something in it', () => {
    fs.mkdirSync(path.join(cwd, 'full'))
    fs.writeFileSync(path.join(cwd, 'full', 'index.html'), '')
    fs.writeFileSync(path.join(cwd, 'file'), '')
    expect(dirProblem(path.join(cwd, 'full'), workspace())).toBe(
      'full exists and is not empty: nothing is ever overwritten',
    )
    expect(dirProblem(path.join(cwd, 'file'), workspace())).toMatch(/^file exists/)
  })
})

describe('relativeDir', () => {
  it('is relative to the working directory, with /, and . for itself', () => {
    expect(relativeDir(cwd, path.join(cwd, 'playground', 'app'))).toBe('playground/app')
    expect(relativeDir(cwd, cwd)).toBe('.')
  })
})
