import { describe, it, expect, vi, afterEach } from 'vitest'
import { Argument, Command, program } from 'commander'
import '../commands'
import { jsonOption, portOption, selectionOptions, threadsOption, yesOption } from '../commands/options'
import { complete, printScript, type CompletionSources } from './tab'

/** A program shaped like sail's: dev (the default), build, completion <shell>, and the hidden complete */
const sail = () => {
  const program = new Command('sail').version('3.0.0')
  const dev = program.command('dev', { isDefault: true }).description('Serve Micro Frontends')
  selectionOptions(dev)
  portOption(dev, 3000)
  yesOption(dev)
  const build = program.command('build').description('Build Micro Frontends')
  selectionOptions(build)
  threadsOption(build)
  jsonOption(build, 'Print the build report as JSON')
  program
    .command('completion')
    .description('Print the shell completion script')
    .addArgument(new Argument('<shell>', 'the shell').choices(['zsh', 'bash', 'fish', 'powershell']))
  program.command('complete', { hidden: true }).argument('[words...]')
  return program
}

const sources: CompletionSources = {
  apps: vi.fn(() => [
    { name: 'app1', folder: 'playground/app1' },
    { name: 'app2', folder: 'playground/app2' },
    { name: 'shared', folder: 'playground/shared' },
  ]),
  fleets: vi.fn(() => [{ name: 'shared-vue', mode: 'shared', apps: ['app1', 'shared'] }]),
  modes: vi.fn(() => ['development', 'production', 'staging']),
  releases: vi.fn((dist: string | undefined, rootBase: string | undefined): Record<string, string[]> =>
    dist === undefined && rootBase === undefined
      ? { app1: ['v2', 'v1'], envs: ['pr-1'] }
      : dist === 'build' && rootBase === 'mfe'
        ? { app2: ['r9'] }
        : {},
  ),
}

/** What `sail complete -- <words>` prints: `value\tdescription` lines, then `:directive` */
const completions = (...words: string[]) => {
  const lines: string[] = []
  const log = vi.spyOn(console, 'log').mockImplementation((line: string) => lines.push(line))
  const write = vi.spyOn(process.stdout, 'write')
  try {
    complete(sail(), words, sources)
  } finally {
    log.mockRestore()
  }
  // Nothing but the protocol: no banner, no stray line
  expect(write).not.toHaveBeenCalled()
  write.mockRestore()
  expect(lines.at(-1)).toMatch(/^:\d+$/)
  return lines.slice(0, -1).map((line) => line.split('\t'))
}

const values = (...words: string[]) => completions(...words).map(([value]) => value)

afterEach(() => vi.clearAllMocks())

describe('complete', () => {
  it('offers the commands (hidden ones left out) with their descriptions', () => {
    expect(completions('')).toEqual([
      ['dev', 'Serve Micro Frontends'],
      ['build', 'Build Micro Frontends'],
      ['completion', 'Print the shell completion script'],
      ['help', 'display help for command'],
    ])
    expect(values('bu')).toEqual(['build'])
  })

  it("offers a command's own options only, and the default command's at the top", () => {
    const build = values('build', '--')
    expect(build).toContain('--json')
    expect(build).toContain('--threads')
    expect(build).not.toContain('--port')
    expect(values('dev', '--p')).toEqual(['--port'])
    expect(values('--p')).toEqual(['--port'])
    expect(values('build', '-')).toContain('-n')
  })

  it('offers app names after -n/--navigator, one at a time in a comma-separated list', () => {
    expect(completions('dev', '-n', '')).toEqual([
      ['app1', 'playground/app1'],
      ['app2', 'playground/app2'],
      ['shared', 'playground/shared'],
    ])
    expect(values('build', '--navigator', 'app1,')).toEqual(['app1,app2', 'app1,shared'])
    expect(values('build', '--navigator', 'app1,sh')).toEqual(['app1,shared'])
    expect(values('build', '--navigator=app')).toEqual(['app1', 'app2'])
  })

  it('offers the fleets after -f/--fleet, with their mode and apps', () => {
    expect(completions('build', '-f', '')).toEqual([['shared-vue', 'shared: app1, shared']])
  })

  it('offers the modes after -m/--mode', () => {
    expect(values('dev', '--mode', '')).toEqual(['development', 'production', 'staging'])
  })

  it("offers an argument's choices, and the command names after help", () => {
    expect(values('completion', '')).toEqual(['zsh', 'bash', 'fish', 'powershell'])
    expect(values('help', '')).toEqual(['dev', 'build', 'completion', 'help'])
  })

  it('reads the workspace only for the options that need it', () => {
    values('build', '--')
    values('dev', '-p', '')
    expect(sources.apps).not.toHaveBeenCalled()
    expect(sources.fleets).not.toHaveBeenCalled()
    expect(sources.modes).not.toHaveBeenCalled()
    expect(sources.releases).not.toHaveBeenCalled()
  })
})

describe("complete, sail's own commands", () => {
  /** The values `sail complete -- <words>` offers with the real program */
  const sailValues = (...words: string[]) => {
    const lines: string[] = []
    const log = vi.spyOn(console, 'log').mockImplementation((line: string) => lines.push(line))
    try {
      complete(program, words, sources)
    } finally {
      log.mockRestore()
    }
    return lines.slice(0, -1).map((line) => line.split('\t')[0])
  }

  it('offers create and doctor, with their options', () => {
    const commands = sailValues('')
    expect(commands).toEqual(expect.arrayContaining(['create', 'doctor']))
    expect(commands).not.toContain('complete')
    const create = sailValues('create', '--')
    const options = ['--framework', '--language', '--ts', '--js', '--fleet', '--new-fleet', '--fleet-mode', '--shared']
    expect(create).toEqual(expect.arrayContaining([...options, '--cargo', '--dir', '--yes']))
    expect(create).not.toContain('--port')
    expect(sailValues('doctor', '--')).toEqual(expect.arrayContaining(['--port', '--hostname', '--dist', '--json']))
  })

  it('offers check, with its options', () => {
    expect(sailValues('')).toContain('check')
    expect(sailValues('check', '--')).toEqual(
      expect.arrayContaining(['--against', '--types', '--all-releases', '--dist', '--rootBase', '--json']),
    )
  })

  it("offers rollback's and promote's apps (built ones first) and the typed app's releases, from --dist/--rootBase", () => {
    expect(sailValues('rollback', '')).toEqual(['app1', 'envs', 'app2', 'shared'])
    expect(sailValues('rollback', 'app1', '')).toEqual(['v2', 'v1'])
    expect(sailValues('promote', 'envs', '')).toEqual(['pr-1'])
    expect(sailValues('promote', '--dist', 'build', '--rootBase', 'mfe', 'app2', '')).toEqual(['r9'])
    // releases: its subcommand, then the apps
    expect(sailValues('releases', '')).toEqual(['sign', 'app1', 'envs', 'app2', 'shared'])
    expect(sailValues('releases', 'sign', '')).toEqual(['app1', 'envs', 'app2', 'shared'])
    expect(sailValues('releases', 'sign', 'app1', '')).toEqual(['v2', 'v1'])
    expect(sailValues('releases', 'sign', '--')).toContain('--expires')
  })

  it("offers create's values: frameworks, languages, fleets, fleet modes, packages to share", () => {
    expect(sailValues('create', 'x', '--framework', '')).toEqual([
      'vue',
      'react',
      'preact',
      'svelte',
      'solid',
      'lit',
      'vanilla',
    ])
    expect(sailValues('create', '--language', '')).toEqual(['ts', 'js'])
    expect(sailValues('create', '--fleet', '')).toEqual(['shared-vue'])
    expect(sailValues('create', '--fleet-mode', '')).toEqual(['isolated', 'shared'])
    expect(sailValues('create', '--shared', '')).toEqual(['vue', 'pinia', 'react', 'react-dom', 'preact'])
    expect(sailValues('create', '--shared', 'vue,')).toEqual(['vue,pinia', 'vue,react', 'vue,react-dom', 'vue,preact'])
  })
})

describe('printScript', () => {
  it("prints each shell's script, which calls sail complete", () => {
    const scripts: Record<string, string> = {}
    for (const shell of ['zsh', 'bash', 'fish', 'powershell'] as const) {
      let text = ''
      const log = vi.spyOn(console, 'log').mockImplementation((line: string) => (text += `${line}\n`))
      try {
        printScript(shell)
      } finally {
        log.mockRestore()
      }
      scripts[shell] = text
      expect(text).toMatch(/sail complete '?--/)
    }
    expect(scripts.zsh.startsWith('#compdef sail')).toBe(true)
    expect(scripts.bash).toContain('complete -F')
    expect(scripts.fish).toContain('complete -c sail')
    expect(scripts.powershell).toContain('Register-ArgumentCompleter')
  })
})
