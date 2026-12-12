import { describe, it, expect } from 'vitest'
import { program, type CommanderError } from 'commander'
import type { BuildReport } from '../../server/build/events'
import { CliError } from '../errors'
import { SSR_RENAMED } from '../messages'
import { buildExitCode, checkPublicUrl, jsonReport } from './build'

const report = (ok: boolean): BuildReport => ({
  version: 1,
  ok,
  mode: 'production',
  cargo: 'build',
  rootBase: '',
  outDir: 'dist',
  threads: 1,
  ms: 500,
  apps: [],
  shared: { status: 'built', ms: 10, packages: [] },
  links: 'pinned',
  link: { status: 'linked', mode: 'pinned', pinned: 0, relinked: 0, apps: 0, packages: 0, ms: 1 },
  importMap: null,
  releases: null,
  types: null,
  prerender: null,
  warnings: [],
  totals: { apps: 0, built: 0, failed: 0, warnings: 0, errors: ok ? 0 : 1 },
})

describe('sail build --json', () => {
  it('prints the report as one JSON document, ending with a newline', () => {
    const text = jsonReport(report(true))
    expect(text.endsWith('}\n')).toBe(true)
    expect(JSON.parse(text)).toEqual(report(true))
  })

  it('exits 1 when anything failed', () => {
    expect(buildExitCode(report(true))).toBe(0)
    expect(buildExitCode(report(false))).toBe(1)
  })

  it('refuses a --public-url that is not an origin before building', () => {
    expect(() => checkPublicUrl('https://cdn.example.com')).not.toThrow()
    expect(() => checkPublicUrl('https://cdn.example.com/path')).toThrow()
  })
})

describe('sail build --cargo', () => {
  /** The build command with these arguments typed (commander's option parsing, without running it) */
  const parsed = (argv: string[]) => {
    const command = program.commands.find((candidate) => candidate.name() === 'build')!
    command.exitOverride().configureOutput({ writeErr: () => {} })
    command.setOptionValueWithSource('cargo', 'build', 'default')
    command.parseOptions(argv)
    return command.opts() as { cargo?: string }
  }

  it('takes build, runtime, inline or page; build by default, SAIL_CARGO as its env var', () => {
    expect(parsed([]).cargo).toBe('build')
    expect(parsed(['--cargo', 'inline']).cargo).toBe('inline')
    expect(parsed(['--cargo', 'runtime']).cargo).toBe('runtime')
    expect(parsed(['--cargo', 'page']).cargo).toBe('page')
    const option = program.commands
      .find((candidate) => candidate.name() === 'build')!
      .options.find((candidate) => candidate.long === '--cargo')!
    expect(option.argChoices).toEqual(['build', 'runtime', 'inline', 'page'])
    expect(option.envVar).toBe('SAIL_CARGO')
  })

  it('refuses another mode', () => {
    let error: CommanderError | undefined
    try {
      parsed(['--cargo', 'ssr'])
    } catch (thrown) {
      error = thrown as CommanderError
    }
    expect(error?.code).toBe('commander.invalidArgument')
    expect(error?.message).toContain('build, runtime, inline')
  })

  it('fails on --ssr, naming --cargo runtime (the name stays free for server rendering)', () => {
    let error: unknown
    try {
      parsed(['--ssr'])
    } catch (thrown) {
      error = thrown
    }
    expect(error).toBeInstanceOf(CliError)
    expect((error as CliError).message).toBe(SSR_RENAMED)
    expect((error as CliError).message).toContain('--cargo runtime')
    expect((error as CliError).hint).toContain('server rendering')
    // --ssr is not listed in the help
    const help = program.commands.find((candidate) => candidate.name() === 'build')!.helpInformation()
    expect(help).not.toContain('--ssr')
    expect(help).toContain('--cargo <mode>')
  })
})
