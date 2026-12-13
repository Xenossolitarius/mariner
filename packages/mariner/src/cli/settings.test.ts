// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { Command } from 'commander'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CliError } from './errors'
import { distOption, hostnameOption, parseReleaseId, portOption, selectionOptions } from './commands/options'
import { addOpposites, applySettings, configured, fromConfig, settingsFor, turnedOff } from './settings'

let cwd: string
const config = (content: unknown) =>
  fs.writeFileSync(path.join(cwd, 'fleet.config.json'), typeof content === 'string' ? content : JSON.stringify(content))

beforeEach(() => {
  cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-settings-')))
  vi.spyOn(process, 'cwd').mockReturnValue(cwd)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  fs.rmSync(cwd, { recursive: true, force: true })
})

/** A command shaped like sail's, run with these words: its options after the settings were applied */
const run = async (name: string, words: string[] = []) => {
  const command = new Command(name)
  selectionOptions(command)
  distOption(command)
  portOption(command, 3000)
  hostnameOption(command, 'localhost')
  command
    .option('--import-map', 'An import map')
    .option('--no-types', 'Leave the types alone')
    .option('--no-ssr', 'No server rendering')
    .option('--proxy <origin>', 'The site')
    .option('--release <id>', 'The id')
    .option('--no-release', 'None')
    .option('--json', 'JSON')
  addOpposites(command)
  await command
    .exitOverride()
    .action(() => applySettings(command))
    .parseAsync(words, { from: 'user' })
  return command
}

describe('applySettings', () => {
  it("gives a command the file's values, the workspace's and its own", async () => {
    config({ rootBase: '/mfe/', dist: 'build', dev: { port: 3100, importMap: undefined }, build: { mode: 'staging' } })

    const command = await run('dev')
    expect(command.opts()).toMatchObject({ rootBase: 'mfe', dist: 'build', port: 3100, hostname: 'localhost' })
    expect(command.opts().mode).toBeUndefined()
    expect(fromConfig(command, 'port')).toBe(true)
    expect(fromConfig(command, 'hostname')).toBe(false)
    expect(configured(command)).toEqual({ rootBase: 'mfe', dist: 'build', port: 3100 })

    expect((await run('build')).opts()).toMatchObject({ mode: 'staging', port: 3000 })
  })

  it('a flag wins, then its variable, then the file', async () => {
    config({ dev: { port: 3100, hostname: 'shop.test', ssr: false } })
    expect((await run('dev', ['--port', '4000'])).opts().port).toBe(4000)

    vi.stubEnv('SAIL_PORT', '5000')
    expect((await run('dev')).opts()).toMatchObject({ port: 5000, hostname: 'shop.test', ssr: false })
    expect((await run('dev', ['--port', '4000'])).opts().port).toBe(4000)

    // `--no-ssr` is a flag alone: its variable is read by sail dev
    vi.stubEnv('SAIL_SSR', '1')
    expect((await run('dev')).opts().ssr).not.toBe(false)
  })

  it("a selection typed or in a variable replaces the file's whole", async () => {
    config({ dev: { fleet: 'web', all: true } })
    expect((await run('dev')).opts()).toMatchObject({ fleet: 'web', all: true })

    const named = (await run('dev', ['-n', 'app1'])).opts()
    expect(named.navigator).toEqual(['app1'])
    expect(named.fleet).toBeUndefined()
    expect(named.all).toBeUndefined()

    vi.stubEnv('SAIL_FLEET', 'docs')
    expect((await run('dev')).opts()).toMatchObject({ fleet: 'docs' })
    expect((await run('dev')).opts().all).toBeUndefined()
  })

  it('turns flags off and on against the file, for one run', async () => {
    config({
      build: { importMap: true, types: false, proxy: undefined, release: false },
      dev: { proxy: 'http://site' },
    })
    expect((await run('build')).opts()).toMatchObject({ importMap: true, types: false, release: false })
    expect((await run('build', ['--no-import-map', '--types', '--release', 'v1'])).opts()).toMatchObject({
      importMap: false,
      types: true,
      release: 'v1',
    })

    expect((await run('dev')).opts().proxy).toBe('http://site')
    const off = await run('dev', ['--no-proxy'])
    expect(off.opts().proxy).toBeUndefined()
    expect(turnedOff(off)).toEqual(['proxy'])
  })

  it('does nothing without a file, or with fleets alone', async () => {
    expect((await run('dev')).opts()).toMatchObject({ port: 3000, dist: 'dist' })
    config({ web: ['app1'] })
    expect((await run('dev')).opts()).toMatchObject({ port: 3000, dist: 'dist' })
  })

  it('stops with a problem of the file, not sail doctor', async () => {
    config({ dev: { prot: 1 } })
    await expect(run('dev')).rejects.toThrow('fleet.config.json: "dev.prot" is no setting, did you mean port?')
    await expect(run('dev')).rejects.toBeInstanceOf(CliError)
    expect((await run('doctor')).opts().port).toBe(3000)
  })

  it("checks a value as its flag's, and names its key", async () => {
    config({ build: { release: 'a b' } })
    const build = new Command('build').option('--release <id>', 'The id', parseReleaseId)
    await expect(applySettings(build)).rejects.toThrow(/^fleet\.config\.json: "build\.release": /)
  })
})

describe('settingsFor', () => {
  it("gives each command the keys at the top, and its own over them; sail doctor sail dev's address", () => {
    const workspace = { rootBase: 'mfe', threads: 2, dev: { rootBase: '', port: 3100, https: true } }
    expect(settingsFor('dev', workspace)).toEqual({ rootBase: '', threads: 2, port: 3100, https: true })
    expect(settingsFor('link', workspace)).toEqual({ rootBase: 'mfe', threads: 2 })
    expect(settingsFor('doctor', workspace)).toEqual({ rootBase: 'mfe', threads: 2, port: 3100 })
  })
})

describe('addOpposites', () => {
  it('adds the opposite of on/off flags and of a few with a value, hidden, once', () => {
    const command = new Command('build')
      .option('--import-map', '')
      .option('--no-types', '')
      .option('--proxy <origin>', '')
      .option('--port <port>', '')
      .option('--json', '')
      .option('--release <id>', '')
      .option('--no-release', '')
    addOpposites(command)
    addOpposites(command)
    const added = command.options.filter((option) => option.hidden).map((option) => option.long)
    expect(added).toEqual(['--no-import-map', '--types', '--no-proxy'])
    expect(command.helpInformation()).not.toContain('--no-import-map')
  })
})
