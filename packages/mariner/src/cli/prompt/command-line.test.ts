import { describe, it, expect, afterEach } from 'vitest'
import { Command } from 'commander'
import { commandLine, formatCommandLine, toArgv, typedValues } from './command-line'
import { hostnameOption, portOption, selectionOptions, yesOption } from '../commands/options'

const devLike = () => {
  const command = new Command('dev')
  selectionOptions(command)
  portOption(command, 3000)
  hostnameOption(command, 'localhost')
  command.option('--https').option('-d, --debug')
  yesOption(command)
  return command
}

afterEach(() => {
  delete process.env.SAIL_PORT
})

describe('toArgv', () => {
  it('uses short flags, in the order the command defines its options', () => {
    expect(toArgv(devLike(), { port: 3001, navigator: ['lazy'], fleet: 'shared-vue' })).toEqual([
      '-f',
      'shared-vue',
      '-n',
      'lazy',
      '-p',
      '3001',
    ])
  })

  it('joins lists with commas, and gives booleans and a bare --fleet as flags alone', () => {
    expect(toArgv(devLike(), { navigator: ['app1', 'app2'], https: true, all: true, fleet: true })).toEqual([
      '-f',
      '-a',
      '-n',
      'app1,app2',
      '--https',
    ])
  })

  it('leaves out empty values, false, --yes and defaults', () => {
    expect(
      toArgv(devLike(), { port: 3000, hostname: 'localhost', https: false, navigator: [], mode: '', yes: true }),
    ).toEqual([])
  })

  it('keeps a default value when an environment variable would override it', () => {
    process.env.SAIL_PORT = '4000'
    expect(toArgv(devLike(), { port: 3000 })).toEqual(['-p', '3000'])
  })

  it('round-trips: parsing the arguments gives the values back', async () => {
    const values = { fleet: 'shared-vue', navigator: ['app1', 'app2'], port: 3001, https: true }
    const command = devLike().action(() => {})
    await command.parseAsync(toArgv(devLike(), values), { from: 'user' })
    expect(command.opts()).toMatchObject(values)
  })
})

describe('formatCommandLine', () => {
  it('prefixes sail and quotes arguments a shell would split', () => {
    expect(formatCommandLine(['dev', '-n', 'app1,app2', '-p', '3001'])).toBe('sail dev -n app1,app2 -p 3001')
    expect(formatCommandLine(['build', '--public-url', 'https://cdn.example.com'])).toBe(
      'sail build --public-url https://cdn.example.com',
    )
    expect(formatCommandLine(['serve', '--dist', 'my build'])).toBe("sail serve --dist 'my build'")
    expect(formatCommandLine(['serve', '--dist', "it's"])).toBe("sail serve --dist 'it'\\''s'")
  })
})

describe('typedValues and commandLine', () => {
  it('keeps what was typed, not defaults or environment variables', async () => {
    process.env.SAIL_PORT = '4000'
    const command = devLike().action(() => {})
    await command.parseAsync(['--https', '-n', 'app1'], { from: 'user' })
    expect(typedValues(command)).toEqual({ https: true, navigator: ['app1'] })
    expect(commandLine(command, { ...typedValues(command), fleet: 'test' })).toBe('sail dev -f test -n app1 --https')
  })
})
