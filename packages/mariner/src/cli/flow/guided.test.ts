import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

vi.mock('@clack/prompts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@clack/prompts')>()),
  select: vi.fn(),
  autocompleteMultiselect: vi.fn(),
  confirm: vi.fn(),
  text: vi.fn(),
  cancel: vi.fn(),
}))

vi.mock('../ui', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ui')>()),
  ui: { intro: vi.fn(), outro: vi.fn(), info: vi.fn(), warn: vi.fn(), step: vi.fn() },
}))

vi.mock('../steps/start', () => ({ start: vi.fn() }))
vi.mock('../steps/setup', () => ({ setup: vi.fn() }))
vi.mock('../steps/port', () => ({ isPortFree: vi.fn(), findFreePort: vi.fn() }))
vi.mock('../prompt/choices', () => ({ readChoices: vi.fn(), saveChoices: vi.fn() }))

import * as clack from '@clack/prompts'
import { program } from 'commander'
import '../commands'
import type { SsrConfig } from '../../config/ssr'
import type { MarinerOptions, MarinerProject } from '../../setup'
import { readChoices, saveChoices, type Choices } from '../prompt/choices'
import { isPortFree, findFreePort } from '../steps/port'
import { setup } from '../steps/setup'
import { ui } from '../ui'
import { guidedFlow } from './guided'
import { fromGuidedFlow, resetHandOff } from './handoff'

const project = (name: string, isValid = true) =>
  ({ mariner: name, isValid, root: `${process.cwd()}/apps/${name}` }) as MarinerProject

const workspace: MarinerOptions = {
  projects: [project('app1'), project('app2'), project('shared')],
  global: { fleet: { vue: { apps: ['app1', 'shared'], mode: 'shared' } } },
}

const remember = (choices: Choices) => vi.mocked(readChoices).mockReturnValue(choices)

/** The answers clack gives, in order, per prompt kind */
const answers = ({
  select = [],
  apps = [],
  confirm = [],
  text = [],
}: {
  select?: unknown[]
  apps?: unknown[][]
  confirm?: unknown[]
  text?: unknown[]
}) => {
  for (const value of select) vi.mocked(clack.select).mockResolvedValueOnce(value)
  for (const value of apps) vi.mocked(clack.autocompleteMultiselect).mockResolvedValueOnce(value)
  for (const value of confirm) vi.mocked(clack.confirm).mockResolvedValueOnce(value as boolean)
  for (const value of text) vi.mocked(clack.text).mockResolvedValueOnce(value as string)
}

type Check = (value: string | undefined) => string | Error | undefined | Promise<string | Error | undefined>

/** The validation of the nth text prompt */
const validatorOf = (call: number) => vi.mocked(clack.text).mock.calls[call][0].validate as Check

beforeEach(() => {
  vi.clearAllMocks()
  resetHandOff()
  remember({ commands: {} })
  vi.mocked(setup).mockResolvedValue(workspace)
  vi.mocked(isPortFree).mockResolvedValue(true)
})

afterEach(() => {
  delete process.env.SAIL_PORT
  delete process.env.SAIL_FLEET
})

describe('guidedFlow', () => {
  it('asks what to do, which apps and the options, and returns the command line that does it', async () => {
    answers({ select: ['dev', ''], apps: [['app1', 'app2']], text: ['3001'], confirm: [true] })

    const argv = await guidedFlow(program)

    expect(argv).toEqual(['dev', '-n', 'app1,app2', '-p', '3001', '--https'])
    // One frame: the command continues it, and prints the command line once its own questions are over
    expect(fromGuidedFlow()).toBe(true)
    expect(ui.outro).not.toHaveBeenCalled()
    expect(ui.info).not.toHaveBeenCalled()
    expect(saveChoices).toHaveBeenCalledWith(
      'dev',
      { fleet: undefined, all: undefined, navigator: ['app1', 'app2'], port: 3001, https: true },
      { last: true },
    )
    expect(ui.intro).toHaveBeenCalledWith('sail', expect.stringContaining(process.cwd()))
    expect(vi.mocked(clack.select).mock.calls[0][0]).toMatchObject({
      message: 'What do you want to do?',
      initialValue: 'dev',
    })
  })

  it('a fleet, and every app, become their flags', async () => {
    answers({ select: ['build', 'vue', 'build'], apps: [['app1', 'shared']], confirm: [false], text: [''] })
    expect(await guidedFlow(program)).toEqual(['build', '-f', 'vue'])

    answers({ select: ['generate', ''], apps: [['app1', 'app2', 'shared']] })
    expect(await guidedFlow(program)).toEqual(['generate', '-a'])
  })

  it('build asks for the cargo mode, the import map and the public URL', async () => {
    answers({ select: ['build', '', 'inline'], apps: [['app2']], confirm: [true], text: [' https://cdn.example.com '] })

    expect(await guidedFlow(program)).toEqual([
      'build',
      '-n',
      'app2',
      '--cargo',
      'inline',
      '--import-map',
      '--public-url',
      'https://cdn.example.com',
    ])
    expect(vi.mocked(clack.select).mock.calls[2][0]).toMatchObject({
      message: expect.stringContaining('cargo'),
      initialValue: 'build',
    })
    expect(vi.mocked(clack.select).mock.calls[2][0].options.map((option) => option.value)).toEqual([
      'build',
      'runtime',
      'inline',
      'page',
    ])
    expect(vi.mocked(clack.confirm).mock.calls[0][0].message).toBe(
      'Write an import map (stable pointers instead of linked code)?',
    )
  })

  it('build asks about prerendering only when a selected app renders on the server, yes when one lists its renders', async () => {
    const withSsr = (name: string, ssr: SsrConfig): MarinerProject => ({
      ...project(name),
      configFile: { path: '', config: { mariner: name, ssr }, dependencies: [] },
    })
    const list = vi.fn(() => [])
    const question = { message: expect.stringContaining('--prerender') }
    const asked = () => vi.mocked(clack.confirm).mock.calls.map(([options]) => options)
    const run = async (apps: string[], ...confirm: boolean[]) => {
      vi.mocked(clack.confirm).mockReset()
      answers({ select: ['build', 'build'], apps: [apps], confirm: [false, ...confirm], text: [''] })
      return guidedFlow(program)
    }
    vi.mocked(setup).mockResolvedValue({
      projects: [
        project('plain'),
        withSsr('shown', true),
        withSsr('listed', { prerender: [{ name: 'one' }] }),
        withSsr('asked', { prerender: list }),
        withSsr('live', { prerender: false }),
      ],
      global: { fleet: null },
    })

    expect(await run(['plain', 'live'])).toEqual(['build', '-n', 'plain,live'])
    expect(asked()).toHaveLength(1)

    expect(await run(['plain', 'shown'], true)).toEqual(['build', '-n', 'plain,shown', '--prerender'])
    expect(asked()[1]).toMatchObject({ ...question, initialValue: false })
    await run(['listed'], false)
    expect(asked()[1]).toMatchObject({ ...question, initialValue: true })
    await run(['asked'], false)
    expect(asked()[1]).toMatchObject({ ...question, initialValue: true })
    expect(list).not.toHaveBeenCalled()

    // The last answer, over what the configs say
    remember({ commands: { build: { prerender: false } } })
    await run(['listed'], false)
    expect(asked()[1]).toMatchObject({ ...question, initialValue: false })
  })

  it('preselects the last choices: the command, the fleet, the apps and the options', async () => {
    remember({
      last: 'build',
      commands: {
        build: {
          fleet: 'vue',
          navigator: ['app1', 'gone'],
          cargo: 'runtime',
          importMap: true,
          publicUrl: 'https://cdn.test',
        },
      },
    })
    answers({ select: ['build', 'vue', 'runtime'], apps: [['app1']], confirm: [false], text: ['https://cdn.test'] })

    await guidedFlow(program)

    expect(vi.mocked(clack.select).mock.calls[0][0].initialValue).toBe('build')
    expect(vi.mocked(clack.select).mock.calls[1][0].initialValue).toBe('vue')
    // A remembered app that no longer exists is dropped
    expect(vi.mocked(clack.autocompleteMultiselect).mock.calls[0][0].initialValues).toEqual(['app1'])
    expect(vi.mocked(clack.select).mock.calls[2][0].initialValue).toBe('runtime')
    expect(vi.mocked(clack.confirm).mock.calls[0][0].initialValue).toBe(true)
    expect(vi.mocked(clack.text).mock.calls[0][0].initialValue).toBe('https://cdn.test')
  })

  it('offers the next free port when the last one is busy, and refuses a busy or invalid one', async () => {
    remember({ commands: { serve: { port: 4000 } } })
    vi.mocked(isPortFree).mockImplementation(async (port) => port !== 4000)
    vi.mocked(findFreePort).mockResolvedValue(4001)
    vi.spyOn(fs, 'existsSync').mockReturnValue(true)
    answers({ select: ['serve'], text: ['dist', '4001'] })

    expect(await guidedFlow(program)).toEqual(['serve', '-p', '4001'])

    expect(vi.mocked(clack.text).mock.calls[1][0]).toMatchObject({
      message: 'Port? (4000 is in use)',
      initialValue: '4001',
    })
    const validate = validatorOf(1)
    expect(await validate('4000')).toBe('Port 4000 is in use on localhost')
    expect(await validate('abc')).toContain('whole number')
    expect(await validate('4002')).toBeUndefined()
    // serve does not select apps
    expect(setup).not.toHaveBeenCalled()
  })

  it('serve asks about the preview pages, remembering the last answer', async () => {
    remember({ commands: { serve: { preview: true } } })
    vi.spyOn(fs, 'existsSync').mockReturnValue(true)
    answers({ select: ['serve'], text: ['dist', '3000'], confirm: [true] })

    expect(await guidedFlow(program)).toEqual(['serve', '--preview'])
    expect(vi.mocked(clack.confirm).mock.calls[0][0]).toMatchObject({
      message: 'Also serve preview pages of the apps (/_preview)?',
      initialValue: true,
    })
  })

  it('serve asks about the render endpoint only when the build has an app built with ssr: true', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-guided-'))
    try {
      fs.mkdirSync(path.join(dir, 'tides'))
      fs.writeFileSync(path.join(dir, 'tides', 'mariner-manifest.json'), JSON.stringify({ name: 'tides' }))
      // No ssr app: not asked, no flag
      answers({ select: ['serve'], text: [dir, '3000'], confirm: [false] })
      expect(await guidedFlow(program)).toEqual(['serve', '--dist', dir])
      expect(clack.confirm).toHaveBeenCalledTimes(1)

      vi.mocked(clack.confirm).mockClear()
      fs.writeFileSync(
        path.join(dir, 'tides', 'mariner-manifest.json'),
        JSON.stringify({ name: 'tides', ssr: { server: 'server-a.mjs', css: [] } }),
      )
      remember({ commands: { serve: { render: true } } })
      answers({ select: ['serve'], text: [dir, '3000'], confirm: [false, true] })
      expect(await guidedFlow(program)).toEqual(['serve', '--dist', dir, '--render'])
      expect(vi.mocked(clack.confirm).mock.calls[1][0]).toMatchObject({
        message: expect.stringContaining('POST /_mariner/render'),
        initialValue: true,
      })
      expect(saveChoices).toHaveBeenLastCalledWith('serve', expect.objectContaining({ render: true }), { last: true })
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('serve, link and map need an existing build directory', async () => {
    const exists = vi.spyOn(fs, 'existsSync').mockReturnValue(false)
    answers({ select: ['map'], text: ['out', ''] })

    expect(await guidedFlow(program)).toEqual(['map', '--dist', 'out'])

    const validate = validatorOf(0)
    expect(validate('nope')).toBe('No build in nope')
    exists.mockReturnValue(true)
    expect(validate('out')).toBeUndefined()

    answers({ select: ['link'], text: ['merged'] })
    expect(await guidedFlow(program)).toEqual(['link', '--dist', 'merged'])

    answers({ select: ['releases'], text: ['merged'] })
    expect(await guidedFlow(program)).toEqual(['releases', '--dist', 'merged'])

    answers({ select: ['check'], text: ['merged'] })
    expect(await guidedFlow(program)).toEqual(['check', '--dist', 'merged'])
    expect(setup).not.toHaveBeenCalled()
  })

  it('skips the questions an environment variable answers', async () => {
    process.env.SAIL_PORT = '4100'
    process.env.SAIL_FLEET = 'vue'
    answers({ select: ['dev'], confirm: [false] })

    expect(await guidedFlow(program)).toEqual(['dev'])
    expect(setup).not.toHaveBeenCalled()
    expect(clack.text).not.toHaveBeenCalled()
  })

  it('selects the only app without asking', async () => {
    vi.mocked(setup).mockResolvedValue({ projects: [project('app1')], global: { fleet: null } })
    answers({ select: ['generate'] })

    expect(await guidedFlow(program)).toEqual(['generate'])
    expect(clack.autocompleteMultiselect).not.toHaveBeenCalled()
  })

  it('offers create first and doctor last; both run as they are, and neither is preselected next time', async () => {
    remember({ last: 'create', commands: {} })
    answers({ select: ['create'] })

    expect(await guidedFlow(program)).toEqual(['create'])

    const offered = vi.mocked(clack.select).mock.calls[0][0]
    expect(offered.options.map((option) => option.value)).toEqual([
      'create',
      'dev',
      'build',
      'serve',
      'generate',
      'link',
      'map',
      'releases',
      'check',
      'doctor',
    ])
    expect(offered.initialValue).toBe('dev')
    // create asks its own questions; nothing to remember here
    expect(setup).not.toHaveBeenCalled()
    expect(saveChoices).not.toHaveBeenCalled()

    answers({ select: ['doctor'] })
    expect(await guidedFlow(program)).toEqual(['doctor'])
    expect(saveChoices).not.toHaveBeenCalled()
  })

  it('hands over only once every question is answered', async () => {
    vi.mocked(clack.select).mockResolvedValueOnce('dev')
    vi.mocked(clack.select).mockRejectedValueOnce(new Error('broken terminal'))

    await expect(guidedFlow(program)).rejects.toThrow('broken terminal')
    expect(fromGuidedFlow()).toBe(false)
  })

  it('a canceled prompt exits with 130, remembering nothing', async () => {
    vi.mocked(clack.select).mockResolvedValueOnce(clack.CANCEL_SYMBOL)
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => {
      throw new Error('exit')
    }) as never)

    await expect(guidedFlow(program)).rejects.toThrow('exit')

    expect(exit).toHaveBeenCalledWith(130)
    expect(clack.cancel).toHaveBeenCalledWith('Canceled')
    expect(saveChoices).not.toHaveBeenCalled()
    exit.mockRestore()
  })
})
